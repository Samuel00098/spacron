import type { AiProviderId } from '$lib/stores/settings';
import { XAI_READ_ALOUD_VOICES } from '$lib/stores/readAloud';
import { listProviderModels, providerApiKeyExists } from '$lib/services/ai-keychain';

export interface LiveVoiceSettings {
  provider: AiProviderId;
  model: string;
  voice: string;
  /** Optional audioinput deviceId; empty string uses the system default microphone. */
  deviceId?: string;
  /** When true, the mic stays muted during a live call until Space is held. */
  pushToTalk?: boolean;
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

function pickBestRealtimeModel(provider: AiProviderId, ids: string[]): string | null {
  const usable = ids.filter((id) =>
    provider !== 'openai' || (/realtime/i.test(id) && !/transcri|whisper/i.test(id)),
  );
  if (!usable.length) return null;
  if (provider === 'openai') {
    return usable.find((id) => /^gpt-realtime$/i.test(id))
      ?? usable.find((id) => /^gpt-realtime/i.test(id))
      ?? usable[0];
  }
  return usable[0];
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
