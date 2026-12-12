import { useCallback, useEffect, useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';

/** Join existing composer text, committed speech segments, and live interim words cleanly. */
export function joinDictation(...parts: Array<string | undefined | null>): string {
  return parts
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

type SpeechModule = typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;
type Sub = { remove: () => void };

export function useVoiceDictation({
  getDraft,
  setDraft,
  onError,
}: {
  getDraft: () => string;
  setDraft: (value: string) => void;
  onError: (message: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const [starting, setStarting] = useState(false);
  const moduleRef = useRef<SpeechModule | null>(null);
  const subsRef = useRef<Sub[]>([]);
  const generation = useRef(0);
  const [finishing, setFinishing] = useState(false);
  const activeRef = useRef(false);
  const baseTextRef = useRef('');
  const committedRef = useRef('');

  const clearSubs = useCallback(() => {
    for (const sub of subsRef.current) {
      try { sub.remove(); } catch { /* ignore */ }
    }
    subsRef.current = [];
  }, []);

  const cancel = useCallback(() => {
    generation.current++;
    setFinishing(false);
    activeRef.current = false;
    setListening(false);
    setStarting(false);
    try { moduleRef.current?.abort(); } catch { /* ignore */ }
    clearSubs();
  }, [clearSubs]);

  // stop() requests a final result. Keep listeners until the recognizer ends.
  const stop = useCallback(() => {
    if (!activeRef.current) return cancel();
    setFinishing(true);
    try { moduleRef.current?.stop(); } catch { cancel(); onError('Could not finish voice input.'); }
  }, [cancel, onError]);

  useEffect(() => {
    if (!finishing) return;
    const timer = setTimeout(() => {
      cancel();
      onError('Voice input timed out. Check the draft and try again.');
    }, 8000);
    return () => clearTimeout(timer);
  }, [finishing, cancel, onError]);

  useEffect(() => () => {
    generation.current++;
    activeRef.current = false;
    try { moduleRef.current?.abort(); } catch { /* ignore */ }
    clearSubs();
  }, [clearSubs]);

  const start = useCallback(async () => {
    if (activeRef.current || starting) return;
    if (!requireOptionalNativeModule('ExpoSpeechRecognition')) {
      onError('Update and rebuild the Spacron mobile app to use voice input.');
      return;
    }
    const session = ++generation.current;
    let heard = false;
    setStarting(true);
    onError('');
    try {
      const { ExpoSpeechRecognitionModule } = await import('expo-speech-recognition');
      if (session !== generation.current) return;
      moduleRef.current = ExpoSpeechRecognitionModule;
      const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (session !== generation.current) return;
      if (!perm.granted) {
        onError('Allow microphone and speech recognition permissions to use voice input.');
        setStarting(false);
        return;
      }
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        onError('Speech recognition is unavailable on this device.');
        setStarting(false);
        return;
      }
      clearSubs();
      baseTextRef.current = getDraft().trim();
      committedRef.current = '';
      activeRef.current = true;

      subsRef.current = [
        ExpoSpeechRecognitionModule.addListener('start', () => {
          if (!activeRef.current) return;
          setStarting(false);
          setListening(true);
        }),
        ExpoSpeechRecognitionModule.addListener('result', (event) => {
          if (!activeRef.current) return;
          const transcript = event.results?.[0]?.transcript?.trim() ?? '';
          if (!transcript) return;
          heard = true;
          if (event.isFinal) {
            const prev = committedRef.current;
            // Some engines return the cumulative transcript while others emit per-utterance segments.
            committedRef.current = prev && transcript.toLowerCase().startsWith(prev.toLowerCase())
              ? transcript
              : joinDictation(prev, transcript);
            setDraft(joinDictation(baseTextRef.current, committedRef.current));
          } else {
            const prev = committedRef.current;
            const live = prev && transcript.toLowerCase().startsWith(prev.toLowerCase())
              ? transcript
              : joinDictation(prev, transcript);
            setDraft(joinDictation(baseTextRef.current, live));
          }
        }),
        ExpoSpeechRecognitionModule.addListener('error', (event) => {
          if (!activeRef.current) return;
          if (event.error !== 'aborted') {
            onError(event.message || 'Voice input failed. Try again.');
          }
          setFinishing(false);
          activeRef.current = false;
          setListening(false);
          setStarting(false);
          clearSubs();
        }),
        ExpoSpeechRecognitionModule.addListener('end', () => {
          if (!heard) onError('No speech detected. Try again.');
          setFinishing(false);
          activeRef.current = false;
          setListening(false);
          setStarting(false);
          clearSubs();
        }),
      ];

      ExpoSpeechRecognitionModule.start({
        interimResults: true,
        continuous: true,
        addsPunctuation: true,
      });
    } catch (e) {
      if (session !== generation.current) return;
      activeRef.current = false;
      setListening(false);
      setStarting(false);
      clearSubs();
      onError(e instanceof Error ? e.message : 'Could not start voice input.');
    }
  }, [clearSubs, getDraft, onError, setDraft, starting]);

  const toggle = useCallback(() => {
    if (listening || starting) stop();
    else void start();
  }, [listening, starting, start, stop]);

  return { listening, starting, finishing, toggle, stop, cancel };
}
