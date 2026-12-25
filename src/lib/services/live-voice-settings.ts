import { invoke } from '@tauri-apps/api/core';
import type { AiProviderId } from '$lib/stores/settings';
import { XAI_READ_ALOUD_VOICES } from '$lib/stores/readAloud';
import { listProviderModels, providerApiKeyExists } from '$lib/services/ai-keychain';
import { capsFor, loadModelCaps } from '$lib/services/model-capabilities';

export type ScreenVoiceControlMode = 'delegate' | 'direct';

export interface LiveVoiceSettings {
  provider: AiProviderId;
  model: string;
  voice: string;
  /** Optional audioinput deviceId; empty string uses the system default microphone. */
  deviceId?: string;
  /** When true, the mic stays muted during a live call until Space is held. */
  pushToTalk?: boolean;
  /** Whether the call may use desktop_ tools on windows the user allows. */
  desktopControl?: boolean;
  /** Whether this voice model accepts screen pictures (learned from live model capabilities). */
  voiceVision?: boolean;
  /** Whether the screen voice model acts directly on screen or delegates tasks to the computer agent. */
  voiceControlMode?: ScreenVoiceControlMode;
}

export function liveVoiceRequiresVoice(provider: AiProviderId): boolean {
  return provider !== 'vercel' && provider !== 'google';
}

export function liveVoicePresets(provider: AiProviderId, model: string) {
  if (!model) return [];
  const vendor = provider === 'vercel' ? model.split('/')[0] : provider;
  const voices = vendor === 'openai' && /realtime/i.test(model)
    ? ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar']
    : vendor === 'google' ? ['Aoede', 'Charon', 'Fenrir', 'Kore', 'Leda', 'Orus', 'Puck', 'Zephyr']
    : vendor === 'xai' || vendor === 'spacexai' ? XAI_READ_ALOUD_VOICES.map(({ id }) => id) : [];
  return voices.map((id) => ({ id, label: id }));
}

const storageKey = 'spacron_live_voice_settings';

export function getLiveVoiceSettings(): LiveVoiceSettings {
  const defaults: LiveVoiceSettings = { provider: 'openai', model: '', voice: 'alloy', deviceId: '', pushToTalk: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(storageKey) ?? '{}') };
  } catch {
    return defaults;
  }
}

export function saveLiveVoiceSettings(settings: LiveVoiceSettings): void {
  localStorage.setItem(storageKey, JSON.stringify(settings));
}

function defaultVoiceFor(provider: AiProviderId, model: string): string {
  if (provider === 'xai') return 'ara';
  if (provider === 'google') return 'Kore';
  if (provider === 'vercel') return '';
  return liveVoicePresets(provider, model)[0]?.id ?? 'alloy';
}

/** Live models that cannot call tools over the connection Spacron uses. */
const GEMINI_WITHOUT_TOOLS = /duplex|translate/i;

function canHandOver(provider: AiProviderId, id: string): boolean {
  if (provider === 'openai') return /realtime/i.test(id) && !/transcri|whisper/i.test(id);
  return provider !== 'google' || !GEMINI_WITHOUT_TOOLS.test(id);
}

function pickBestRealtimeModel(provider: AiProviderId, ids: string[]): string | null {
  const usable = ids.filter((id) => canHandOver(provider, id));
  if (!usable.length) return null;
  if (provider === 'openai') {
    return usable.find((id) => /^gpt-realtime$/i.test(id))
      ?? usable.find((id) => /^gpt-realtime/i.test(id))
      ?? usable[0];
  }
  if (provider === 'google') {
    return usable.find((id) => /live/i.test(id) && !/2\.5|preview|thinking/i.test(id))
      ?? usable.find((id) => !/2\.5/.test(id))
      ?? usable[0];
  }
  return usable[0];
}

const LIVE_VOICE_NAMES: Record<string, string> = { google: 'Gemini Live', openai: 'OpenAI', xai: 'xAI', vercel: 'Vercel AI Gateway' };

/** The built-in providers with live voice; any other id is one the user added. */
export const liveVoiceProviders = Object.entries(LIVE_VOICE_NAMES).map(([id, label]) => ({ id: id as AiProviderId, label }));

export function liveVoiceName(provider: AiProviderId): string {
  return LIVE_VOICE_NAMES[provider] ?? 'Voice agent';
}

const screenVoiceKey = 'spacron_computer_agent_voice';

/** What the pill's voice agent uses. Empty means Spacron picks: the first provider with a key, its best model, its usual voice. */
export interface ScreenVoiceChoice {
  provider: AiProviderId | '';
  model: string;
  voice: string;
  /** 'direct': voice acts directly on screen; 'delegate' (default): voice hands tasks to the computer agent. */
  controlMode?: ScreenVoiceControlMode;
}

export function getScreenVoiceControlMode(choice: ScreenVoiceChoice = getScreenVoiceChoice()): ScreenVoiceControlMode {
  return choice.controlMode === 'direct' ? 'direct' : 'delegate';
}

export function getScreenVoiceChoice(): ScreenVoiceChoice {
  const automatic: ScreenVoiceChoice = { provider: '', model: '', voice: '' };
  try {
    return { ...automatic, ...JSON.parse(localStorage.getItem(screenVoiceKey) ?? '{}') };
  } catch {
    return automatic;
  }
}

export function saveScreenVoiceChoice(choice: ScreenVoiceChoice): void {
  try { localStorage.setItem(screenVoiceKey, JSON.stringify(choice)); } catch { /* restricted storage */ }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === screenVoiceKey || event.key === storageKey) forgetScreenVoiceModels();
  });
}

/** The models the pill's voice agent can use; it must be able to hand over work, so call tools. */
export async function listScreenVoiceModels(provider: AiProviderId): Promise<{ id: string; label: string }[]> {
  if (LIVE_VOICE_NAMES[provider] && !(await providerApiKeyExists(provider))) {
    throw new Error(`Save a ${liveVoiceName(provider)} key in Settings → AI Providers first.`);
  }
  const catalog = await listProviderModels(provider, 'realtime');
  return catalog.filter(({ id, supported }) => supported !== false && canHandOver(provider, id))
    .map(({ id, label }) => ({ id, label: label || id }));
}

/** The voices to offer. With no model picked, those of the provider's usual one. */
export async function listScreenVoices(provider: AiProviderId, model: string): Promise<{ id: string; label: string }[]> {
  const catalog = provider === 'xai' ? 'xai'
    : provider === 'google' && /^gemini-4(?:[.-].*)?-live(?:-|$)/.test(model) ? 'google-live' : null;
  if (catalog) {
    try {
      const voices = await invoke<{ id: string; name: string }[]>('read_aloud_voices', { provider: catalog });
      if (voices.length) return voices.map(({ id, name }) => ({ id, label: name }));
    } catch { /* the presets still work */ }
  }
  return liveVoicePresets(provider, model || (provider === 'vercel' ? '' : 'gpt-realtime'));
}

const MODEL_MEMORY_MS = 10 * 60_000;
/** The model found for a provider lately, so the next call starts without asking for its catalog. */
const foundModels = new Map<AiProviderId, { model: string; at: number }>();

/** After a failed call: look the models up again next time. */
export function forgetScreenVoiceModels(): void {
  foundModels.clear();
}

/**
 * Ask the live capability catalogue whether this realtime model accepts images.
 * Gemini Live always streams video; OpenAI realtime models accept input_image
 * unless the live catalogue says otherwise; xAI, Vercel, and custom providers
 * automatically gain screenshot vision as soon as their live model list reports it.
 */
async function resolveVoiceVision(provider: AiProviderId, model: string): Promise<boolean> {
  if (provider === 'google') return true;
  if (model) {
    try {
      await loadModelCaps(provider, [model]);
      const caps = capsFor(provider, model);
      if (caps) return caps.vision;
    } catch { /* fall back to provider default */ }
  }
  return provider === 'openai';
}

/**
 * Settings for the computer agent's call. What the user picked for it wins, then
 * the Live Voice model and voice when they are for the same provider; those are
 * never changed. Capabilities (such as vision) are resolved dynamically from the
 * live model catalogues so newly released models gain features automatically.
 */
export async function resolveScreenVoiceSettings(current: LiveVoiceSettings, picked = getScreenVoiceChoice()): Promise<LiveVoiceSettings> {
  const complete = Boolean(current.model) && (!liveVoiceRequiresVoice(current.provider) || Boolean(current.voice.trim()));
  // Gemini first, because it can stream live video at 1 fps.
  const candidates = picked.provider ? [picked.provider]
    : [...new Set<AiProviderId>(['google', ...(complete ? [current.provider] : []), 'openai', 'xai', 'vercel'])];
  let problem = picked.provider ? `Save a ${liveVoiceName(picked.provider)} key to talk.` : 'Save a Gemini, OpenAI, xAI or Vercel AI Gateway key to talk.';
  for (const provider of candidates) {
    // Push to talk only hears Space while Spacron is in front, and here it rarely is.
    const base = { ...current, provider, pushToTalk: false, desktopControl: true, voiceControlMode: getScreenVoiceControlMode(picked) };
    const finish = async (model: string, voice: string): Promise<LiveVoiceSettings> => ({
      ...base, model, voice, voiceVision: await resolveVoiceVision(provider, model),
    });
    const pickedVoice = picked.provider ? picked.voice.trim() : '';
    const builtIn = Boolean(LIVE_VOICE_NAMES[provider]);
    if (picked.provider && picked.model && (builtIn || pickedVoice)) {
      if (builtIn && !(await providerApiKeyExists(provider))) continue;
      return finish(picked.model, pickedVoice || defaultVoiceFor(provider, picked.model));
    }
    if (!picked.model && complete && current.provider === provider && (provider !== 'google' || canHandOver(provider, current.model))) {
      return finish(current.model, pickedVoice || current.voice);
    }
    if (!builtIn) {
      // Its catalog does not say which models can talk.
      problem = 'Choose a model and a voice for this provider in Settings → Computer agent.';
      continue;
    }
    try {
      if (!(await providerApiKeyExists(provider))) continue;
      const found = foundModels.get(provider);
      let model = found && Date.now() - found.at < MODEL_MEMORY_MS ? found.model : null;
      if (!model) {
        const catalog = await listProviderModels(provider, 'realtime');
        model = pickBestRealtimeModel(provider, catalog.filter(({ supported }) => supported !== false).map(({ id }) => id));
        if (model) foundModels.set(provider, { model, at: Date.now() });
      }
      if (model) return finish(model, pickedVoice || defaultVoiceFor(provider, model));
      problem = `No ${liveVoiceName(provider)} live voice model is available for your key.`;
    } catch (failure) {
      problem = failure instanceof Error ? failure.message : String(failure);
    }
  }
  throw new Error(problem);
}

/**
 * If Live Voice has no model chosen yet, pick the first available realtime model
 * from any provider that already has an API key saved, so voice works with zero setup.
 */
export async function resolveDefaultLiveVoiceSettings(current: LiveVoiceSettings): Promise<LiveVoiceSettings | null> {
  if (current.model && (!liveVoiceRequiresVoice(current.provider) || current.voice.trim())) {
    return current;
  }
  const candidates: AiProviderId[] = [
    current.provider,
    ...(['openai', 'google', 'xai', 'vercel'] as AiProviderId[]).filter((p) => p !== current.provider),
  ];
  for (const provider of candidates) {
    try {
      if (!(await providerApiKeyExists(provider))) continue;
      const catalog = await listProviderModels(provider, 'realtime');
      const model = pickBestRealtimeModel(
        provider,
        catalog.filter(({ supported }) => supported !== false).map(({ id }) => id),
      );
      if (!model) continue;
      const voice = current.provider === provider && current.voice.trim()
        ? current.voice.trim()
        : defaultVoiceFor(provider, model);
      const resolved: LiveVoiceSettings = { ...current, provider, model, voice };
      try { saveLiveVoiceSettings(resolved); } catch { /* ignore restricted storage */ }
      return resolved;
    } catch {
      // Try next configured provider.
    }
  }
  return null;
}
