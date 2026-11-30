import { useEffect, useId, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { aiProvider, aiProviders, type AiProviderId } from '$lib/stores/settings';
import { translatePreviewTexts } from '$lib/services/preview-translation';

const languages = ['English', 'Arabic', 'Chinese (Simplified)', 'French', 'German', 'Hindi', 'Italian', 'Japanese', 'Korean', 'Portuguese', 'Spanish', 'Yoruba'];

type FrameTarget = { frame: Window; origin: string };

function requestFrame({ frame, origin }: FrameTarget, action: object, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    const receive = (event: MessageEvent) => {
      if (event.source !== frame || event.origin !== origin) return;
      const data = event.data;
      if (data?.type !== 'forge-preview:translation-result' || data.requestId !== requestId) return;
      cleanup();
      if (typeof data.error === 'string') reject(new Error(data.error));
      else resolve(data);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('This page did not respond to translation. Try reloading it.'));
    }, 4000);
    window.addEventListener('message', receive);
    signal.addEventListener('abort', abort, { once: true });
    frame.postMessage({ ...action, type: 'forge-preview:translation', requestId }, origin);
  });
}

export default function PreviewTranslation({ getTarget, onClose }: {
  getTarget: () => FrameTarget | null;
  onClose: () => void;
}) {
  const preferredProvider = useStore(aiProvider);
  const [provider, setProvider] = useState<AiProviderId | ''>(preferredProvider === 'chatgpt' ? '' : preferredProvider);
  const [language, setLanguage] = useState('English');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const languageList = useId();
  useEffect(() => () => request.current?.abort(), []);

  const run = async (restore: boolean) => {
    if (request.current) return;
    const target = getTarget();
    if (!target) { setError('Open a page in Preview first.'); return; }
    if (!restore && !provider) { setError('Choose an API provider or local model for translation.'); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setStatus(restore ? 'Restoring original text…' : 'Reading page text…');
    try {
      if (restore) {
        await requestFrame(target, { action: 'restore' }, controller.signal);
        setStatus('Showing original text.');
        return;
      }
      const { texts, token, truncated } = await requestFrame(target, { action: 'collect' }, controller.signal);
      if (!Array.isArray(texts) || !texts.length || typeof token !== 'string') {
        setStatus('No page text found to translate.');
        return;
      }
      setStatus('Translating…');
      const translations = await translatePreviewTexts(texts, language.trim(), provider as AiProviderId, controller.signal);
      const result = await requestFrame(target, { action: 'apply', token, translations }, controller.signal);
      if (!result.applied) throw new Error('The page changed. Try translating again.');
      setStatus(truncated || result.applied !== texts.length
        ? 'Translated part of the page. Some text was too long or changed during translation.'
        : `Showing ${language.trim()}.`);
    } catch (e) {
      if (!controller.signal.aborted) {
        setStatus('');
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <section className="preview-translation" aria-label="Translate page">
      <form onSubmit={(event) => { event.preventDefault(); void run(false); }}>
        <label>Language <input list={languageList} value={language} maxLength={60} required disabled={busy}
          onChange={(event) => setLanguage(event.target.value)} /></label>
        <datalist id={languageList}>{languages.map((item) => <option key={item} value={item} />)}</datalist>
        <label>Provider <select value={provider} required disabled={busy} onChange={(event) => setProvider(event.target.value as AiProviderId | '')}>
          <option value="">Choose provider</option>
          {aiProviders.filter((item) => item.id !== 'chatgpt').map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <button type="submit" className="settings-primary" disabled={busy || !provider}>Translate</button>
        <button type="button" className="settings-secondary" disabled={busy} onClick={() => void run(true)}>Show original</button>
        <button type="button" className="settings-secondary" onClick={onClose}>{busy ? 'Cancel' : 'Close'}</button>
      </form>
      {error ? <small role="alert">{error}</small> :
        <small role="status">{status || 'Page text is sent to the provider you choose.'}</small>}
    </section>
  );
}
