import { describe, expect, it } from 'vitest';
import { BOT_SPEECH_ENGINES, READ_ALOUD_ENGINES, READ_ALOUD_MODELS, localSpeechUrl, readAloudModelFor, readAloudVoiceFor } from './readAloud';

it('uses the selected Gateway speech model and its own optional voice ID', () => {
  const model = 'google/gemini-3.8-flash-tts';
  const settings = {
    engine: 'vercel' as const,
    models: { vercel: model },
    voices: {},
    vercelVoices: { [model]: 'Kore' },
  };
  expect(readAloudModelFor(settings)).toBe(model);
  expect(readAloudVoiceFor(settings)).toBe('Kore');
  expect(readAloudVoiceFor({ ...settings, models: { vercel: 'openai/tts-1' } })).toBe('');
});

describe('cloud speech defaults', () => {
  it.each([
    ['groq', 'canopylabs/orpheus-v1-english', 'troy'],
    ['google', 'gemini-3.8-flash-tts', 'Kore'],
  ] as const)('provides a usable default model and voice for %s', (engine, model, voice) => {
    expect(READ_ALOUD_ENGINES.some((entry) => entry.id === engine)).toBe(true);
    const settings = { engine, voices: {} };
    expect(readAloudModelFor(settings)).toBe(model);
    expect(readAloudVoiceFor(settings)).toBe(voice);
  });
});

describe('free Edge TTS and local Kokoro engines', () => {
  it('registers Edge and Kokoro for Read aloud and bot voice-overs', () => {
    expect(READ_ALOUD_ENGINES.some((entry) => entry.id === 'edge')).toBe(true);
    expect(READ_ALOUD_ENGINES.some((entry) => entry.id === 'kokoro')).toBe(true);
    expect(BOT_SPEECH_ENGINES.map((entry) => entry.id)).toEqual(expect.arrayContaining(['edge', 'kokoro']));
    expect(readAloudVoiceFor({ engine: 'edge', voices: {} })).toBe('en-US-EmmaMultilingualNeural');
    expect(readAloudVoiceFor({ engine: 'kokoro', voices: {} })).toBe('af_heart');
    expect(readAloudVoiceFor({ engine: 'edge', voices: { edge: 'en-GB-SoniaNeural' } })).toBe('en-GB-SoniaNeural');
    expect(readAloudVoiceFor({ engine: 'kokoro', voices: { kokoro: 'bf_emma' } })).toBe('bf_emma');
  });
});

it('offers local speech engines in both pickers and keeps server settings per engine', () => {
  expect(BOT_SPEECH_ENGINES.map(({ id }) => id)).toEqual(expect.arrayContaining(['ollama', 'lmstudio', 'local']));
  const settings = { engine: 'ollama' as const, voices: {}, speechUrls: { local: 'http://localhost:9001/v1' } };
  expect(readAloudModelFor(settings)).toBe('phonon');
  expect(localSpeechUrl(settings, 'ollama')).toBe('http://127.0.0.1:11434/v1');
  expect(localSpeechUrl(settings, 'local')).toBe('http://localhost:9001/v1');
});

describe('Fish Audio voices follow the speech model', () => {
  it('offers S3 Pro without changing the default model', () => {
    expect(READ_ALOUD_MODELS.fish.map((m) => m.id)).toEqual(expect.arrayContaining(['s3-pro', 's3-pro-free']));
    expect(readAloudModelFor({ engine: 'fish', voices: {} })).toBe('s2.1-pro');
  });
  it('keeps a voice per model and falls back to the default voice', () => {
    const settings = { engine: 'fish' as const, voices: {}, models: { fish: 'drama-3' }, fishVoices: { 'drama-3': 'abc123', 's1': 'def456' } };
    expect(readAloudModelFor(settings)).toBe('drama-3');
    expect(readAloudVoiceFor(settings)).toBe('abc123');
    expect(readAloudVoiceFor({ ...settings, models: { fish: 's1' } })).toBe('def456');
    expect(readAloudVoiceFor({ ...settings, models: { fish: 's2-pro' } })).toBe('default');
  });
});
