import { writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

/** Speech for chat replies and agent completion announcements. */
export const READ_ALOUD_ENGINES = [
  { id: 'system', label: 'System voice (free)' },
  { id: 'edge', label: 'Microsoft Edge (free, online)' },
  { id: 'kokoro', label: 'Kokoro (free, local)' },
  { id: 'ollama', label: 'Ollama (local)' },
  { id: 'lmstudio', label: 'LM Studio speech bridge' },
  { id: 'local', label: 'Local speech server' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'elevenlabs', label: 'ElevenLabs' },
  { id: 'minimax', label: 'MiniMax' },
  { id: 'fish', label: 'Fish Audio' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'vercel', label: 'Vercel AI Gateway' },
  { id: 'groq', label: 'Groq' },
  { id: 'google', label: 'Gemini' },
  { id: 'xai', label: 'Grok (xAI)' },
] as const;

export type ReadAloudEngine = typeof READ_ALOUD_ENGINES[number]['id'];
export type BackendReadAloudEngine = Exclude<ReadAloudEngine, 'system'>;
export type LocalSpeechEngine = 'ollama' | 'lmstudio' | 'local';
export type CloudReadAloudEngine = Exclude<BackendReadAloudEngine, 'edge' | 'kokoro' | LocalSpeechEngine>;

export function isLocalSpeechEngine(engine: ReadAloudEngine): engine is LocalSpeechEngine {
  return engine === 'ollama' || engine === 'lmstudio' || engine === 'local';
}

export const BOT_SPEECH_ENGINES = READ_ALOUD_ENGINES.filter(
  (engine): engine is Extract<typeof READ_ALOUD_ENGINES[number], { id: Exclude<BackendReadAloudEngine, 'vercel'> }> => engine.id !== 'system' && engine.id !== 'vercel',
);

const KEY = 'spacron_read_aloud_v1';

export interface ReadAloudSettings {
  engine: ReadAloudEngine;
  /** Voice id per engine, so switching engines keeps each one's pick. */
  voices: Partial<Record<ReadAloudEngine, string>>;
  models?: Partial<Record<CloudReadAloudEngine | LocalSpeechEngine, string>>;
  speechUrls?: Partial<Record<LocalSpeechEngine, string>>;
  openRouterVoices?: Record<string, string>;
  /** Fish Audio voice per speech model, so each model keeps its own pick. */
  fishVoices?: Record<string, string>;
  vercelVoices?: Record<string, string>;
}

/** OpenAI's gpt-4o-mini-tts voices; Marin and Cedar are its most natural. */
export const OPENAI_READ_ALOUD_VOICES = [
  { id: 'marin', label: 'Marin' }, { id: 'cedar', label: 'Cedar' }, { id: 'coral', label: 'Coral' },
  { id: 'sage', label: 'Sage' }, { id: 'ash', label: 'Ash' }, { id: 'ballad', label: 'Ballad' },
  { id: 'alloy', label: 'Alloy' }, { id: 'echo', label: 'Echo' }, { id: 'fable', label: 'Fable' },
  { id: 'nova', label: 'Nova' }, { id: 'onyx', label: 'Onyx' }, { id: 'shimmer', label: 'Shimmer' },
  { id: 'verse', label: 'Verse' },
];

/** ElevenLabs' long-standing default voice, used until the live list loads. */
export const ELEVENLABS_DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';

export const GROQ_READ_ALOUD_VOICES = ['troy', 'hannah', 'austin'].map((id) => ({ id, label: id }));
export const GEMINI_READ_ALOUD_VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede'].map((id) => ({ id, label: id }));

/** Fish Audio speaks with its own default voice when no voice model is chosen. */
export const FISH_DEFAULT_VOICE = 'default';

export const READ_ALOUD_MODELS = {
  // Fish Audio selects the engine with a `model` header; it has no catalogue
  // endpoint, so the backend checks the key and returns this documented list.
  fish: [
    { id: 's2.1-pro', label: 'S2.1 Pro' },
    { id: 's3-pro', label: 'S3 Pro' },
    { id: 's2-pro', label: 'S2 Pro' },
    { id: 'drama-3', label: 'Drama 3 (expressive)' },
    { id: 's1', label: 'S1' },
    { id: 's3-pro-free', label: 'S3 Pro (free tier)' },
    { id: 's2.1-pro-free', label: 'S2.1 Pro (free tier)' },
  ],
  openai: [{ id: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }],
  groq: [{ id: 'canopylabs/orpheus-v1-english', label: 'Orpheus English' }],
  google: [{ id: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS' }],
  elevenlabs: [
    { id: 'eleven_multilingual_v2', label: 'Eleven Multilingual v2' },
    { id: 'eleven_flash_v2_5', label: 'Eleven Flash v2.5' },
    { id: 'eleven_turbo_v2_5', label: 'Eleven Turbo v2.5' },
  ],
  minimax: [
    { id: 'speech-2.8-turbo', label: 'Speech 2.8 Turbo' },
    { id: 'speech-2.8-hd', label: 'Speech 2.8 HD' },
    { id: 'speech-2.6-turbo', label: 'Speech 2.6 Turbo' },
    { id: 'speech-2.6-hd', label: 'Speech 2.6 HD' },
  ],
};

export const EDGE_READ_ALOUD_VOICES = [
  { id: 'en-US-EmmaMultilingualNeural', label: 'Emma Multilingual (en-US)' },
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew Multilingual (en-US)' },
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava Multilingual (en-US)' },
  { id: 'en-US-BrianMultilingualNeural', label: 'Brian Multilingual (en-US)' },
  { id: 'en-US-AriaNeural', label: 'Aria (en-US)' },
  { id: 'en-US-GuyNeural', label: 'Guy (en-US)' },
  { id: 'en-US-JennyNeural', label: 'Jenny (en-US)' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia (en-GB)' },
  { id: 'en-GB-RyanNeural', label: 'Ryan (en-GB)' },
  { id: 'en-GB-LibbyNeural', label: 'Libby (en-GB)' },
];

export const KOKORO_READ_ALOUD_VOICES = [
  { id: 'af_heart', label: 'Heart (US, Female)' },
  { id: 'af_bella', label: 'Bella (US, Female)' },
  { id: 'af_nicole', label: 'Nicole (US, Female)' },
  { id: 'af_sarah', label: 'Sarah (US, Female)' },
  { id: 'af_sky', label: 'Sky (US, Female)' },
  { id: 'am_michael', label: 'Michael (US, Male)' },
  { id: 'am_fenrir', label: 'Fenrir (US, Male)' },
  { id: 'am_puck', label: 'Puck (US, Male)' },
  { id: 'bf_emma', label: 'Emma (UK, Female)' },
  { id: 'bm_george', label: 'George (UK, Male)' },
  { id: 'af_alloy', label: 'Alloy (US, Female)' },
  { id: 'af_aoede', label: 'Aoede (US, Female)' },
  { id: 'af_jessica', label: 'Jessica (US, Female)' },
  { id: 'af_kore', label: 'Kore (US, Female)' },
  { id: 'af_nova', label: 'Nova (US, Female)' },
  { id: 'af_river', label: 'River (US, Female)' },
  { id: 'am_adam', label: 'Adam (US, Male)' },
  { id: 'am_echo', label: 'Echo (US, Male)' },
  { id: 'am_eric', label: 'Eric (US, Male)' },
  { id: 'am_liam', label: 'Liam (US, Male)' },
  { id: 'am_onyx', label: 'Onyx (US, Male)' },
  { id: 'am_santa', label: 'Santa (US, Male)' },
  { id: 'bf_alice', label: 'Alice (UK, Female)' },
  { id: 'bf_isabella', label: 'Isabella (UK, Female)' },
  { id: 'bf_lily', label: 'Lily (UK, Female)' },
  { id: 'bm_daniel', label: 'Daniel (UK, Male)' },
  { id: 'bm_fable', label: 'Fable (UK, Male)' },
  { id: 'bm_lewis', label: 'Lewis (UK, Male)' },
];

export const OPENROUTER_DEFAULT_MODEL = 'x-ai/grok-voice-tts-1.0';
export const XAI_READ_ALOUD_VOICES = ['Eve', 'Ara', 'Rex', 'Sal', 'Leo']
  .map((label) => ({ id: label.toLowerCase(), label }));

const DEFAULT_VOICES: Record<ReadAloudEngine, string> = {
  system: '',
  edge: 'en-US-EmmaMultilingualNeural',
  kokoro: 'af_heart',
  ollama: '',
  lmstudio: '',
  local: '',
  openai: 'marin',
  elevenlabs: ELEVENLABS_DEFAULT_VOICE,
  minimax: 'English_expressive_narrator',
  fish: FISH_DEFAULT_VOICE,
  openrouter: 'eve',
  vercel: '',
  xai: 'eve',
  groq: 'troy',
  google: 'Kore',
};

function load(): ReadAloudSettings {
  const raw = loadJson<Partial<ReadAloudSettings>>(KEY, {});
  const engine = READ_ALOUD_ENGINES.find(({ id }) => id === raw.engine)?.id ?? 'system';
  return {
    engine,
    voices: typeof raw.voices === 'object' && raw.voices ? raw.voices : {},
    models: raw.models,
    speechUrls: raw.speechUrls,
    openRouterVoices: raw.openRouterVoices,
    vercelVoices: raw.vercelVoices,
    fishVoices: typeof raw.fishVoices === 'object' && raw.fishVoices ? raw.fishVoices : undefined,
  };
}

export const readAloudSettings = writable<ReadAloudSettings>(load());
readAloudSettings.subscribe((value) => {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* Settings still apply this session. */ }
});

export function localSpeechUrl(settings: ReadAloudSettings, engine: LocalSpeechEngine): string {
  return settings.speechUrls?.[engine]?.trim() || {
    ollama: 'http://127.0.0.1:11434/v1',
    lmstudio: 'http://127.0.0.1:8880/v1',
    local: '',
  }[engine];
}

export function readAloudVoiceFor(settings: ReadAloudSettings, engine = settings.engine): string {
  if (engine === 'openrouter') {
    const model = readAloudModelFor(settings, engine);
    return settings.openRouterVoices?.[model] ?? (model === OPENROUTER_DEFAULT_MODEL ? DEFAULT_VOICES.openrouter : '');
  }
  if (engine === 'fish') {
    return settings.fishVoices?.[readAloudModelFor(settings, engine)] ?? settings.voices.fish ?? DEFAULT_VOICES.fish;
  }
  if (engine === 'vercel') return settings.vercelVoices?.[readAloudModelFor(settings, engine)]?.trim() ?? '';
  return settings.voices[engine] ?? DEFAULT_VOICES[engine];
}

export function readAloudModelFor(settings: ReadAloudSettings, engine: ReadAloudEngine = settings.engine): string {
  if (isLocalSpeechEngine(engine)) return settings.models?.[engine]?.trim() || (engine === 'ollama' ? 'phonon' : 'tts-1');
  if (engine === 'openai' || engine === 'elevenlabs' || engine === 'minimax' || engine === 'groq' || engine === 'google' || engine === 'fish') {
    return settings.models?.[engine] ?? READ_ALOUD_MODELS[engine][0].id;
  }
  if (engine === 'vercel') return settings.models?.vercel ?? '';
  return engine === 'openrouter' ? settings.models?.openrouter ?? OPENROUTER_DEFAULT_MODEL : '';
}
