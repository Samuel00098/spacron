import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async (..._args: any[]): Promise<any> => undefined));
const isProviderApiKeyConfiguredLocal = vi.hoisted(() =>
  vi.fn((_provider: string): boolean => false)
);

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/services/ai-keychain', () => ({ isProviderApiKeyConfiguredLocal }));

import {
  buildVoiceProviderOrder,
  refineVoicePrompt,
  refinementKeptTheContent,
} from './voice-refinement';
import {
  dictationVocabulary,
  voiceAiModelByProvider,
  voiceAiProvider,
  voiceInputProvider,
  voiceRefinementEnabled,
} from '$lib/stores/settings';

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (_command: string, args: { provider: string; model: string }) => {
    if (args.provider === 'openrouter') {
      return '  Write the thing clearly.  ';
    }
    throw new Error(`missing ${args.provider}/${args.model}`);
  });

  // Only OpenRouter has a key configured.
  isProviderApiKeyConfiguredLocal.mockImplementation((provider: string) => provider === 'openrouter');

  voiceRefinementEnabled.set(true);
  dictationVocabulary.set('');
  voiceInputProvider.set('webspeech');
  voiceAiProvider.set('groq');
  voiceAiModelByProvider.set({});
});

afterEach(() => {
  voiceRefinementEnabled.set(true);
  dictationVocabulary.set('');
  voiceInputProvider.set('webspeech');
  voiceAiProvider.set('groq');
  voiceAiModelByProvider.set({});
});

describe('voice refinement provider chain', () => {
  it('prefers Groq, fast cloud APIs, then local providers, then OpenRouter', () => {
    expect(buildVoiceProviderOrder('groq')).toEqual([
      'groq', 'openai', 'google', 'anthropic', 'vercel', 'ollama', 'lmstudio', 'openrouter',
    ]);
    expect(buildVoiceProviderOrder('openrouter')).toEqual([
      'openrouter', 'groq', 'openai', 'google', 'anthropic', 'vercel', 'ollama', 'lmstudio',
    ]);
    expect(buildVoiceProviderOrder('lmstudio')).toEqual([
      'lmstudio', 'groq', 'openai', 'google', 'anthropic', 'vercel', 'ollama', 'openrouter',
    ]);
    expect(buildVoiceProviderOrder('groq', 'google')).toEqual([
      'groq', 'google', 'openai', 'anthropic', 'vercel', 'ollama', 'lmstudio', 'openrouter',
    ]);
  });

  it('falls back to OpenRouter when Groq is unavailable', async () => {
    const result = await refineVoicePrompt('um please clean this up');

    expect(result).toEqual({ text: 'Write the thing clearly.', aiRefined: true });
    expect(invoke.mock.calls.some(([, args]) => (args as { provider: string }).provider === 'openrouter')).toBe(true);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ provider: 'ollama' });
  });

  it('can skip AI refinement and keep only the local cleanup', async () => {
    const result = await refineVoicePrompt('um please clean this up', { aiRefinement: false });

    // The mechanical pass now strips hesitation fillers too — that is part of
    // "local cleanup", not the AI stage.
    expect(result).toEqual({ text: 'please clean this up', aiRefined: false });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('skips AI refinement when Google voice input is active', async () => {
    voiceInputProvider.set('google');

    const result = await refineVoicePrompt('please transcribe this exactly');

    expect(result).toEqual({ text: 'please transcribe this exactly', aiRefined: false });
    expect(invoke).not.toHaveBeenCalled();
  });

  /**
   * The dictation path polishes prose regardless of which STT engine produced
   * it; only it may bypass the model-provider gate.
   */
  it('lets the dictation path polish even when model transcription is active', async () => {
    voiceInputProvider.set('google');

    const result = await refineVoicePrompt('please transcribe this exactly', {
      allowForModelProviders: true,
    });

    expect(result).toEqual({ text: 'Write the thing clearly.', aiRefined: true });
    expect(invoke).toHaveBeenCalled();
  });

  /** WhisperFlow's hotword trick: the user's own terms ride along to the model. */
  it('passes the custom vocabulary list to the polish call', async () => {
    dictationVocabulary.set('Spacron, Parakeet');

    await refineVoicePrompt('clean this up');

    const refineCall = invoke.mock.calls.at(-1)!;
    expect((refineCall[1] as Record<string, unknown>).vocabulary).toBe('Spacron, Parakeet');
  });

  it('sends no vocabulary instruction when the list is empty', async () => {
    await refineVoicePrompt('clean this up');

    const refineCall = invoke.mock.calls.at(-1)!;
    expect((refineCall[1] as Record<string, unknown>).vocabulary).toBeUndefined();
  });
});

/**
 * Rule 11 of the rewrite prompt is "nothing is lost", and models break it two
 * ways that look identical from the outside: they summarize a long dictation,
 * or they hit the token ceiling and stop mid-thought. Either way the user never
 * finds out — the text that arrives reads perfectly well.
 */
describe('the content-loss guard', () => {
  it('accepts a rewrite that merely tightened the wording', () => {
    const spoken =
      'um so I think we should probably go ahead and like retry the request a few times ' +
      'before we actually give up on it entirely you know';
    const refined = 'We should retry the request a few times before giving up on it entirely.';
    expect(refinementKeptTheContent(spoken, refined)).toBe(true);
  });

  it('rejects a rewrite that summarized the dictation away', () => {
    const spoken =
      'first pull the branch and install the dependencies then run the migration against ' +
      'the staging database after that restart the worker pool and watch the queue depth ' +
      'for about ten minutes to make sure nothing backs up before you touch production';
    expect(refinementKeptTheContent(spoken, 'Deploy the change to staging.')).toBe(false);
  });

  it('rejects an empty rewrite outright', () => {
    expect(refinementKeptTheContent('some words that were definitely spoken out loud', '')).toBe(false);
  });

  it('exempts short input, where the ratio means nothing', () => {
    // "um, yeah, do that" legitimately compresses hard.
    expect(refinementKeptTheContent('um yeah do that one', 'Do that one.')).toBe(true);
  });
});

describe('a refinement that loses content is not delivered', () => {
  it('keeps the mechanical cleanup instead', async () => {
    invoke.mockImplementation(async () => 'Fix it.');

    const spoken =
      'the retry helper needs a backoff because right now it hammers the endpoint ' +
      'three times in a row and the rate limiter starts rejecting everything else too';
    const result = await refineVoicePrompt(spoken);

    expect(result.aiRefined).toBe(false);
    expect(result.text).toContain('rate limiter');
  });
});

describe('a provider that never answers', () => {
  it('falls back to the mechanical cleanup rather than hanging the dictation', async () => {
    vi.useFakeTimers();
    try {
      invoke.mockImplementation(() => new Promise(() => {}));

      const pending = refineVoicePrompt('write this down for me please');
      // Every attempt in the chain times out; the budget ends the whole thing.
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await pending;

      expect(result.aiRefined).toBe(false);
      expect(result.text).toBe('write this down for me please');
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);
});
it('rejects short rewrites that change a version, port or command flag', () => {
  expect(refinementKeptTheContent('Use 2.4.1', 'Use 2.4.2')).toBe(false);
  expect(refinementKeptTheContent('Port 8080', 'Port 8000')).toBe(false);
  expect(refinementKeptTheContent('Run with --dry-run', 'Run it')).toBe(false);
});

it('rejects a reply that answers the dictation instead of cleaning it', () => {
  expect(refinementKeptTheContent('what is a mutex', `A mutex is ${'a lock '.repeat(20)}`)).toBe(false);
});

describe('refinement speed', () => {
  const only = (...providers: string[]) =>
    isProviderApiKeyConfiguredLocal.mockImplementation((provider) => providers.includes(provider));
  const triedModels = () => invoke.mock.calls.map(([, args]) => args.model);

  it('uses the quick model unless the user picked one', async () => {
    only('groq');
    invoke.mockImplementation(async () => 'Clean this up.');
    await refineVoicePrompt('clean this up');
    voiceAiModelByProvider.set({ groq: 'my-model' });
    await refineVoicePrompt('clean this up');
    expect(triedModels()).toEqual(['openai/gpt-oss-20b', 'my-model']);
  });

  it('starts the next model beside a slow one and takes the first answer', async () => {
    vi.useFakeTimers();
    try {
      only('google');
      voiceAiProvider.set('google');
      invoke.mockImplementation((_c, args) =>
        args.model === 'gemini-2.5-flash-lite' ? new Promise(() => {}) : Promise.resolve('Clean this up.'));
      const pending = refineVoicePrompt('clean this up');
      await vi.advanceTimersByTimeAsync(1_300);
      expect(await pending).toEqual({ text: 'Clean this up.', aiRefined: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never races a cloud model against a chosen local one', async () => {
    vi.useFakeTimers();
    try {
      only('groq');
      voiceAiProvider.set('ollama');
      invoke.mockImplementation((_c, args) => args.provider === 'ollama'
        ? new Promise((resolve) => setTimeout(() => resolve('Clean this up.'), 4_000))
        : Promise.resolve('From the cloud.'));
      const pending = refineVoicePrompt('clean this up');
      await vi.advanceTimersByTimeAsync(4_100);
      expect((await pending).text).toBe('Clean this up.');
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries a model that just failed last the next time', async () => {
    only('openai');
    voiceAiProvider.set('openai');
    invoke.mockImplementation(async (_c, args) => {
      if (args.model === 'gpt-4.1-mini') throw new Error('no access');
      return 'Clean this up.';
    });
    await refineVoicePrompt('clean this up');
    await refineVoicePrompt('clean this up');
    expect(triedModels()).toEqual(['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-4o-mini']);
  });
});
