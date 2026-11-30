import { useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import Dropdown from '$lib/components/shared/Dropdown.tsx';
import { loadStructuredAgentModels, useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';
import { commandForStructuredAgent, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
import { translatePreviewTexts, TRANSLATION_AGENTS } from '$lib/services/preview-translation';
import { loadJson } from '$lib/utils/storage';

const CHOICE_KEY = 'spacron_translate_choice';
type Choice = { agent: StructuredChatAgent | null; model: string | null; language: string };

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
  const [choice, setChoice] = useState<Choice>(() => loadJson<Choice>(CHOICE_KEY, { agent: null, model: null, language: 'English' }));
  const catalog = useStructuredAgentCatalog();
  const usable = catalog.filter((entry) => entry.installed && (TRANSLATION_AGENTS as readonly string[]).includes(entry.agent));
  const agent = usable.find((entry) => entry.agent === choice.agent)?.agent ?? usable[0]?.agent ?? null;
  const model = agent === choice.agent ? choice.model : null;
  const language = choice.language;
  const choose = (patch: Partial<Choice>) => setChoice((current) => {
    const next = { ...current, ...patch };
    try { localStorage.setItem(CHOICE_KEY, JSON.stringify(next)); } catch { /* kept for this visit */ }
    return next;
  });
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    setModels([]);
    if (agent) void loadStructuredAgentModels(agent, false).then((list) => { if (live) setModels(list); }).catch(() => {});
    return () => { live = false; };
  }, [agent]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const run = async (restore: boolean) => {
    if (request.current) return;
    const target = getTarget();
    if (!target) { setError('Open a page in Preview first.'); return; }
    if (!restore && !agent) { setError('Install Claude, Codex, Antigravity, OpenCode, Cursor or Pi to translate.'); return; }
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
      const translations = await translatePreviewTexts(texts, language, { command: commandForStructuredAgent(agent!), model }, controller.signal);
      const result = await requestFrame(target, { action: 'apply', token, translations }, controller.signal);
      if (!result.applied) throw new Error('The page changed. Try translating again.');
      setStatus(truncated || result.applied !== texts.length
        ? 'Translated part of the page. Some text was too long or changed during translation.'
        : `Showing ${language}.`);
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
        <Dropdown
          ariaLabel="Translate into"
          value={language}
          disabled={busy}
          options={languages.map((item) => ({ value: item, label: item }))}
          onChange={(value) => choose({ language: value })}
        />
        {agent && (
          <>
            <Dropdown
              ariaLabel="Agent"
              value={agent}
              disabled={busy}
              options={usable.map((entry) => ({ value: entry.agent, label: entry.name }))}
              onChange={(value) => choose({ agent: value as StructuredChatAgent, model: null })}
            />
            <Dropdown
              ariaLabel="Model"
              value={model ?? ''}
              disabled={busy}
              options={[{ value: '', label: 'Default model' }, ...models.filter((m) => m.id && m.id !== 'default').map((m) => ({ value: m.id, label: m.label }))]}
              onChange={(value) => choose({ agent, model: value || null })}
            />
          </>
        )}
        <button type="submit" className="settings-primary" disabled={busy || !agent}>Translate</button>
        <button type="button" className="settings-secondary" disabled={busy} onClick={() => void run(true)}>Show original</button>
        <button type="button" className="settings-secondary" onClick={onClose}>{busy ? 'Cancel' : 'Close'}</button>
      </form>
      {error ? <small role="alert">{error}</small> :
        <small role="status">{status || 'Page text is sent to the agent you choose, with its tools switched off.'}</small>}
    </section>
  );
}
