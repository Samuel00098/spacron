import { describe, expect, it, vi } from 'vitest';

vi.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
vi.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useEffect: vi.fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
}));

const listeners = new Map<string, (event?: unknown) => void>();
vi.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    requestPermissionsAsync: async () => ({ granted: true }),
    isRecognitionAvailable: () => true,
    addListener(name: string, listener: (event?: unknown) => void) {
      listeners.set(name, listener);
      return { remove: () => listeners.delete(name) };
    },
    start: () => listeners.get('start')?.(),
    stop: vi.fn(),
  },
}));

import { joinDictation, useVoiceDictation } from './voiceInput';

describe('joinDictation', () => {
  it('joins non-empty segments with single spaces', () => {
    expect(joinDictation('Check the tests', 'and deploy if green')).toBe('Check the tests and deploy if green');
  });

  it('ignores blank, null, and undefined segments', () => {
    expect(joinDictation('', '  ', null, undefined, 'hello world')).toBe('hello world');
  });

  it('trims surrounding whitespace on each segment', () => {
    expect(joinDictation('  first  ', '  second  ', '  third ')).toBe('first second third');
  });
});

it('keeps the final transcript after Done until the recognizer ends', async () => {
  const setDraft = vi.fn();
  const voice = useVoiceDictation({ getDraft: () => 'Existing', setDraft, onError: vi.fn() });
  voice.toggle();
  await vi.waitFor(() => expect(listeners.has('result')).toBe(true));
  voice.stop();
  listeners.get('result')?.({ isFinal: true, results: [{ transcript: 'words' }] });
  listeners.get('end')?.();
  expect(setDraft).toHaveBeenCalledWith('Existing words');
  expect(listeners.size).toBe(0);
});
