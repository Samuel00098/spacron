import type { AiProviderId } from '$lib/stores/settings';

export interface LiveVoiceSettings {
  provider: AiProviderId;
  model: string;
  voice: string;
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
