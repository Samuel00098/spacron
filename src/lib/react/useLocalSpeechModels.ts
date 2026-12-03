import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { LocalSpeechEngine } from '$lib/stores/readAloud';

interface SpeechModel {
  id: string;
  name: string;
}

export function useLocalSpeechModels(engine: LocalSpeechEngine, baseUrl: string) {
  const [models, setModels] = useState<SpeechModel[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setModels([]);
    if (!baseUrl) {
      setStatus('unavailable');
      return;
    }

    let current = true;
    setStatus('loading');
    const timer = setTimeout(() => {
      void invoke<SpeechModel[]>('read_aloud_provider_models', { provider: engine, baseUrl }).then(
        (result) => {
          if (!current) return;
          setModels(result);
          setStatus('ready');
        },
        () => { if (current) setStatus('unavailable'); },
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [engine, baseUrl, revision]);

  return { models, status, refresh: () => setRevision((previous) => previous + 1) };
}
