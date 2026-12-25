import { invoke } from '@tauri-apps/api/core';
import {
  voiceRefinementEnabled,
  dictationVocabulary,
  voiceInputProvider,
  voiceInputUsesModelTranscription,
  voiceAiProvider,
  voiceAiModelByProvider,
  fastVoiceAiModels,
  getProviderDef,
  isLocalProvider,
  getProviderBaseUrl,
  type AiProviderId,
} from '$lib/stores/settings';
import { refineVoiceTranscript } from '$lib/services/voice-input';
import { get } from '$lib/stores/storeCompat';
import { isProviderApiKeyConfiguredLocal } from '$lib/services/ai-keychain';

const VOICE_FALLBACK_PROVIDERS: AiProviderId[] = [
  'groq',
  'openai',
  'google',
  'anthropic',
  'vercel',
  'ollama',
  'lmstudio',
  'openrouter',
];

const LLM_CAPABLE_STT_PROVIDERS = new Set<string>([
  'groq',
  'openai',
  'google',
  'openrouter',
  'vercel',
  'ollama',
  'lmstudio',
]);

export function buildVoiceProviderOrder(
  preferredProvider: AiProviderId,
  activeInputProvider?: string,
): AiProviderId[] {
  const active = activeInputProvider && LLM_CAPABLE_STT_PROVIDERS.has(activeInputProvider)
    ? [activeInputProvider as AiProviderId]
    : [];
  return [preferredProvider, ...active, ...VOICE_FALLBACK_PROVIDERS].filter(
    (provider, index, all) => all.indexOf(provider) === index
  );
}

/** Models to try per provider. More than this only delays the next provider. */
const MAX_MODELS_PER_PROVIDER = 3;

function getCandidateModels(provider: AiProviderId, rememberedModels: Record<string, string>) {
  const def = getProviderDef(provider);
  return [...new Set([
    rememberedModels[provider]?.trim(),
    ...fastVoiceAiModels(provider),
    def.defaultModel,
    ...def.models.map((m) => m.id),
  ])].filter((id): id is string => Boolean(id)).slice(0, MAX_MODELS_PER_PROVIDER);
}

function normalizeModelOutput(text: string, preserveNewLines: boolean) {
  const trimmed = text.trim();
  if (!trimmed) return '';

  const fenced = trimmed.match(/^```(?:text|markdown)?\s*([\s\S]*?)\s*```$/i);
  const unwrapped = fenced?.[1]?.trim() ?? trimmed;

  const locallyCleaned = refineVoiceTranscript(unwrapped, { allowNewLines: preserveNewLines });
  return locallyCleaned || unwrapped;
}

function getPreserveNewLines(rawText: string) {
  return rawText.includes('\n');
}

async function requestRefinement(provider: string, model: string, baseUrl: string, cleanedText: string) {
  return invoke<string>('ai_refine_prompt', {
    text: cleanedText,
    provider,
    model,
    apiKey: '',
    baseUrl: baseUrl || undefined,
    // The developer's own terms (project names, libraries, coworkers) — the
    // backend appends them to the system prompt so they are spelled exactly.
    // Empty list simply means no extra instruction.
    vocabulary: get(dictationVocabulary).trim() || undefined,
  });
}

/**
 * Ceiling on one provider/model attempt. The rewrite is the last thing between
 * the speaker and their words, so a provider that is merely slow must not hold
 * the transcript hostage — past this we move on and, if nothing answers in
 * time, the mechanical cleanup is delivered instead.
 */
const REFINE_ATTEMPT_TIMEOUT_MS = 5_000;

/**
 * Ceiling on the whole fallback chain. Without it, several providers x several
 * models each, all timing out, add up to minutes of a pill saying
 * "Transcribing…" over text that was ready the entire time.
 */
const REFINE_TOTAL_BUDGET_MS = 9_000;

/**
 * How long a cloud model may stay silent before the next candidate is started
 * alongside it. The first usable answer wins. Grows with the text, because a
 * long rewrite is slow without being stuck.
 */
const REFINE_HEDGE_MS = 1_200;
const REFINE_HEDGE_MS_PER_WORD = 5;
const MAX_PARALLEL_ATTEMPTS = 2;

/**
 * Candidates that recently failed go to the back of the line, so a model the
 * key cannot use does not cost a round trip on every dictation. They are never
 * dropped: after an offline spell every candidate has failed.
 */
const FAILURE_MEMORY_MS = 10 * 60_000;
const recentFailures = new Map<string, number>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Refinement timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Words in a string, for the content-loss check below. */
function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * Reject a "rewrite" that threw away what the speaker said.
 *
 * Rule 11 of the system prompt is "nothing is lost", and models break it in
 * two ways that look identical from here: they summarize a long dictation, or
 * they run into the token ceiling and stop mid-thought. Either way the user
 * loses words they said out loud and has no way to know it happened — the text
 * that arrives reads perfectly well.
 *
 * The threshold is a compromise, and it is set where it is deliberately.
 * Genuine copy-editing of spoken English cuts a LOT — "um so I think we should
 * probably go ahead and like retry it you know" is half padding — so a strict
 * bar would throw away good rewrites and leave the user with the mechanical
 * cleanup for no reason. Halving the word count is about the floor of honest
 * tightening; summarization and truncation land far below it. Below half we
 * assume damage, because the failure modes are not symmetric: a rejected
 * rewrite costs polish, an accepted truncation costs the user their words.
 *
 * Short inputs are exempt: "um, yeah, do that" legitimately compresses hard,
 * and a ratio over a handful of words means nothing.
 */
export function refinementKeptTheContent(original: string, refined: string): boolean {
  // Even a very short rewrite can silently change a version, port or flag.
  const protectedTokens = (s: string) => new Set(s.match(/--[a-zA-Z][\w-]*|\b\d+(?:\.\d+)+\b|\b\d{3,}\b/g));
  const output = protectedTokens(refined);
  for (const token of protectedTokens(original)) if (!output.has(token)) return false;
  const before = wordCount(original);
  const after = wordCount(refined);
  if (after === 0) return false;
  // Far longer than what was said means the model answered it instead.
  if (after > before * 2 + 8) return false;
  if (before < 12) return true;
  return after >= before * 0.5;
}

export type RefinementResult = { text: string; aiRefined: boolean };
export type RefineVoicePromptOptions = {
  aiRefinement?: boolean;
  /**
   * The default gate refuses AI refinement whenever voice INPUT runs through a
   * model provider (the old assumption: model STT output is already clean, and
   * the conversational loop must stay fast). Dictation quality work wants
   * polish regardless of which STT engine produced the text, so the F9 path
   * passes this flag; nothing else changes for existing callers.
   */
  allowForModelProviders?: boolean;
};

export async function refineVoicePrompt(
  rawText: string,
  options: RefineVoicePromptOptions = {}
): Promise<RefinementResult> {
  const { aiRefinement = true, allowForModelProviders = false } = options;
  const preserveNewLines = getPreserveNewLines(rawText);
  const locallyCleaned = refineVoiceTranscript(rawText, { allowNewLines: preserveNewLines });

  if (!locallyCleaned) return { text: '', aiRefined: false };
  if (!allowForModelProviders && voiceInputUsesModelTranscription(get(voiceInputProvider))) {
    return { text: locallyCleaned, aiRefined: false };
  }
  if (!aiRefinement || !get(voiceRefinementEnabled)) {
    return { text: locallyCleaned, aiRefined: false };
  }

  const preferredProvider = get(voiceAiProvider);
  const activeInputProvider = get(voiceInputProvider);
  const rememberedVoiceModels = get(voiceAiModelByProvider);

  const candidates: Candidate[] = [];
  for (const provider of buildVoiceProviderOrder(preferredProvider, activeInputProvider)) {
    const local = isLocalProvider(provider);
    const baseUrl = local ? getProviderBaseUrl(provider) : '';
    if (local ? !baseUrl : !isProviderApiKeyConfiguredLocal(provider)) continue;
    for (const model of getCandidateModels(provider, rememberedVoiceModels)) {
      candidates.push({
        provider,
        model,
        baseUrl,
        // Someone who chose a local model must not have a cloud one raced
        // against it merely because their machine is slow.
        hedge: !(local && provider === preferredProvider),
      });
    }
  }
  const now = Date.now();
  // A chosen local model keeps its place, or its text would start going out.
  const failed = (c: Candidate) => c.hedge && (recentFailures.get(candidateKey(c)) ?? 0) > now;
  const ordered = [...candidates.filter((c) => !failed(c)), ...candidates.filter(failed)];

  const refined = await firstUsableRefinement(ordered, locallyCleaned, preserveNewLines);
  return refined
    ? { text: refined, aiRefined: true }
    : { text: locallyCleaned, aiRefined: false };
}

type Candidate = { provider: AiProviderId; model: string; baseUrl: string; hedge: boolean };

function candidateKey({ provider, model }: Candidate) {
  return `${provider}\n${model}`;
}

/** Try candidates in order, overlapping a slow one with the next. */
function firstUsableRefinement(
  candidates: Candidate[],
  text: string,
  preserveNewLines: boolean,
): Promise<string | null> {
  return new Promise((resolve) => {
    const deadline = Date.now() + REFINE_TOTAL_BUDGET_MS;
    const hedgeMs = REFINE_HEDGE_MS + wordCount(text) * REFINE_HEDGE_MS_PER_WORD;
    let next = 0;
    let running = 0;
    let settled = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      resolve(result);
    };

    const startNext = () => {
      if (settled || running >= MAX_PARALLEL_ATTEMPTS) return;
      const remaining = deadline - Date.now();
      if (next >= candidates.length || remaining <= 0) {
        if (running === 0) finish(null);
        return;
      }
      const candidate = candidates[next];
      next += 1;
      running += 1;
      clearTimeout(hedgeTimer);
      if (candidate.hedge) hedgeTimer = setTimeout(startNext, hedgeMs);

      void withTimeout(
        requestRefinement(candidate.provider, candidate.model, candidate.baseUrl, text),
        Math.min(REFINE_ATTEMPT_TIMEOUT_MS, remaining),
      ).then(
        (remoteText) => {
          recentFailures.delete(candidateKey(candidate));
          const normalized = normalizeModelOutput(remoteText, preserveNewLines);
          // Try the next candidate rather than handing over a rewrite that
          // quietly lost, or invented, part of what was said.
          if (normalized && refinementKeptTheContent(text, normalized)) finish(normalized);
          else if (normalized) console.warn('Discarded a transcript refinement that changed the content.');
        },
        () => {
          recentFailures.set(candidateKey(candidate), Date.now() + FAILURE_MEMORY_MS);
        },
      ).finally(() => {
        running -= 1;
        startNext();
      });
    };

    startNext();
  });
}
