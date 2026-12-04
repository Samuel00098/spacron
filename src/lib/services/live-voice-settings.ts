import type { AiProviderId } from '$lib/stores/settings';
import { XAI_READ_ALOUD_VOICES } from '$lib/stores/readAloud';

export interface LiveVoiceSettings {
  provider: AiProviderId;
  model: string;
  voice: string;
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
  const defaults: LiveVoiceSettings = { provider: 'openai', model: '', voice: 'alloy' };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(storageKey) ?? '{}') };
  } catch {
    return defaults;
  }
}

export function saveLiveVoiceSettings(settings: LiveVoiceSettings): void {
  localStorage.setItem(storageKey, JSON.stringify(settings));
}
