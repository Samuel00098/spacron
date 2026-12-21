import { useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { aiProvider, currentAiModel, getProviderDef } from '$lib/stores/settings';
import { arenaSending, type ArenaRun } from '$lib/stores/agentArena';
import { structuredSessions } from '$lib/services/structured-chat/session-store';

import { judgeEvidence, requestVerdict } from '$lib/services/arena-judge';
export { judgeEvidence } from '$lib/services/arena-judge';

export default function ArenaJudge({ run }: { run: ArenaRun }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const provider = useStore(aiProvider);
  const model = useStore(currentAiModel);
  const sessions = useStore(structuredSessions);
  const sending = useStore(arenaSending);
  const [evidence, setEvidence] = useState('');
  const [verdict, setVerdict] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = run.competitors.some(({ chatId }) => chatId && (sending.has(chatId) ||
    ['working', 'starting'].includes(sessions[chatId]?.lifecycle ?? '')));

  function refresh() {
    setError('');
    setEvidence('');
    if (busy) return;
    try {
      const text = judgeEvidence(run);
      if (text.length > 128000) throw new Error('This match exceeds the judge input limit.');
      setEvidence(text);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  async function judge() {
    if (pending || busy || !evidence) return;
    try {
      if (judgeEvidence(run) !== evidence) {
        setError('Submissions changed. Refresh them before judging.');
        return;
      }
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return; }
    setPending(true);
    setError('');
    try {
      const answer = await requestVerdict(provider, model, evidence);
      if (!answer.trim()) throw new Error('The judge returned an empty response.');
      setVerdict(answer.trim());
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setPending(false); }
  }

  return <>
    <button type="button" onClick={() => {
      if (!pending && !verdict) refresh();
      dialog.current?.showModal();
    }}>{pending ? 'Judging?' : verdict ? 'View verdict' : 'AI judge'}</button>
    <dialog className="arena-judge" ref={dialog} aria-label="AI judge">
      <div className="arena-row">
        <strong>AI judge</strong>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {verdict ? <>
        <p>Suggested placements for the reviewed snapshot. Your rankings are unchanged.</p>
        <pre>{verdict}</pre>
        <button type="button" onClick={() => { setVerdict(''); refresh(); }}>Prepare another review</button>
      </> : <>
        <p>{getProviderDef(provider).label} ? {model}</p>
        <p>Send the task, latest replies and recorded code changes for a suggested ranking. The judge cannot run code or see live previews. Model usage may incur charges.</p>
        {busy && <p role="status">Waiting for competitors to finish. Refresh the submissions when ready.</p>}
        {evidence && <details><summary>Review what will be sent</summary><pre>{evidence}</pre></details>}
        {error && <p role="alert">{error}</p>}
        <div className="arena-row">
          <button type="button" disabled={pending || busy} onClick={refresh}>Refresh submissions</button>
          <button type="button" disabled={pending || busy || !evidence} onClick={judge}>
            {pending ? 'Judging?' : 'Judge this match'}
          </button>
        </div>
      </>}
    </dialog>
  </>;
}
