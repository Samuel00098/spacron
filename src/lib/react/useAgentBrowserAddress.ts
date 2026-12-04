import { useEffect, useState } from 'react';
import { getElectronBridge } from '$lib/platform/bridge';

export function useAgentBrowserAddress(tabId: string | null): string | null {
  const [draft, setDraft] = useState<{ tabId: string; text: string } | null>(null);

  useEffect(() => {
    setDraft(null);
    const bridge = getElectronBridge();
    if (!tabId || !bridge) return;

    let interval: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
    const clearDraft = () => {
      stop();
      setDraft(null);
    };
    const unlistenAddress = bridge.listen('browser:agent-address', (raw) => {
      const event = raw as { tabId: string; text: string; duration: number } | null;
      if (event?.tabId !== tabId || typeof event.text !== 'string' || !(event.duration > 0)) return;

      stop();
      const characters = Array.from(event.text);
      const start = performance.now();
      setDraft({ tabId, text: '' });
      interval = setInterval(() => {
        const progress = Math.min(1, (performance.now() - start) / event.duration);
        setDraft({ tabId, text: characters.slice(0, Math.floor(characters.length * progress)).join('') });
        if (progress === 1) clearInterval(interval);
      }, 25);
      timer = setTimeout(clearDraft, event.duration + 420);
    });
    const unlistenControl = bridge.listen('browser:agent-control', (raw) => {
      const event = raw as { tabId: string; ownerAgent: unknown } | null;
      if (event?.tabId === tabId && !event.ownerAgent) clearDraft();
    });

    return () => {
      unlistenAddress();
      unlistenControl();
      stop();
    };
  }, [tabId]);

  return draft && draft.tabId === tabId ? draft.text : null;
}
