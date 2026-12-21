import { useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { aiProvider, currentAiModel, getProviderDef } from '$lib/stores/settings';
import { arenaSending, type ArenaRun } from '$lib/stores/agentArena';
import { structuredSessions } from '$lib/services/structured-chat/session-store';

import { AgentBrandMark } from '../shared/useAgentBrand';
import { useStructuredAgentCatalog, loadStructuredAgentModels } from '$lib/services/structured-chat/agent-catalog';
import type { AgentProviderModel } from '$lib/services/chat-provider-adapters';
import { judgeEvidence, requestVerdict, requestAgentVerdict, supportsJudge } from '$lib/services/arena-judge';
export { judgeEvidence } from '$lib/services/arena-judge';

export default function ArenaJudge({ run }: { run: ArenaRun }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const provider = useStore(aiProvider);
  const model = useStore(currentAiModel);
  const agents = useStructuredAgentCatalog().filter(a => a.installed && supportsJudge(a.command));
  const [command, setCommand] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [models, setModels] = useState<AgentProviderModel[] | null>(null);
  const [filter, setFilter] = useState('');
  const [judgeName, setJudgeName] = useState('');
  const agent = agents.find(a => a.command === command);
  const id = agent?.agent;
  useEffect(() => {
    if (!id) return;
    let active = true;
    loadStructuredAgentModels(id).then(list => {
      if (active) setModels(list.filter(m => m.supported !== false));
    }).catch(() => { if (active) setModels([]); });
    return () => { active = false; };
  }, [id]);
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
    if (pending || busy || !evidence || (command && !agent)) return;
    try {
      if (judgeEvidence(run) !== evidence) {
        setError('Submissions changed. Refresh them before judging.');
        return;
      }
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return; }
    setPending(true);
    setError('');
    try {
      setJudgeName(agent ? agent.name + ' / ' + (selectedModel || 'Agent default') : getProviderDef(provider).label + ' / ' + model);
      const answer = agent ? await requestAgentVerdict(agent.command, selectedModel, evidence)
        : await requestVerdict(provider, model, evidence);
      if (!answer.trim()) throw new Error('The judge returned an empty response.');
      setVerdict(answer.trim());
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setPending(false); }
  }

  function choose(next: string) {
    if (command === next) return;
    setCommand(next);
    setModels(null);
    setSelectedModel('');
    setFilter('');
    if (evidence) setError('');
  }

  const choices = (models ?? []).filter(m => (m.label + ' ' + m.id).toLowerCase().includes(filter.trim().toLowerCase()));
  const review = evidence ? JSON.parse(evidence) as {
    task: string; submissions: { competitor: number; reply: string; changes: string[] }[];
  } : null;
  return <>
    <button type="button" onClick={() => {
      if (!pending && !verdict) refresh();
      dialog.current?.showModal();
    }}>{pending ? 'Judging...' : verdict ? 'View verdict' : 'AI judge'}</button>
    <dialog className="arena-judge" ref={dialog} aria-label="AI judge">
      <header>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v17M6 21h12M3 6l9-2 9 2M5 6l-4 8a5 5 0 0 0 8 0L5 6m14 0-4 8a5 5 0 0 0 8 0l-4-8M1 14h8m6 0h8"/>
        </svg>
        <div><strong>{verdict ? 'Judge verdict' : 'AI judge'}</strong>
          <small>{run.matchName || 'Agent Arena'} &middot; {run.competitors.length} competitors</small></div>
        <button type="button" aria-label="Close" onClick={() => dialog.current?.close()}>&times;</button>
      </header>
      {verdict ? <>
        <section><strong>{judgeName}</strong><div className="judge-prose judge-result">{verdict}</div>
          <small>Suggested placements only. Your rankings are unchanged.</small></section>
        <footer><button onClick={() => { setVerdict(''); refresh(); }}>Prepare another review</button></footer>
      </> : <>
        <section>
          <strong>Choose a judge</strong>
          <div className="judge-options">
            <button disabled={pending} aria-pressed={!command} onClick={() => choose('')}>
              <span>Default</span><small>{getProviderDef(provider).label}</small></button>
            {agents.map(a => <button key={a.command} disabled={pending} aria-pressed={command === a.command}
              onClick={() => choose(a.command)}>
              <AgentBrandMark command={a.command} name={a.name} className="bots-agent-mark" />{a.name}
            </button>)}
          </div>
          <strong>Model</strong>
          {!command ? <div className="judge-default">{model}<small>From AI settings</small></div> :
            !agent ? <small>Agent unavailable. Choose another judge.</small> :
            !models ? <small role="status">Loading models...</small> :
            <div className="judge-models">
              {models.length > 6 && <input type="search" placeholder="Search models" aria-label="Search models" value={filter} onChange={e => setFilter(e.target.value)} />}
              <div role="group" aria-label="Judge model">
                {[{ id: '', label: 'Agent default' }, ...choices].map(m =>
                  <button disabled={pending} key={m.id} title={m.id} aria-pressed={selectedModel === m.id}
                    onClick={() => setSelectedModel(m.id)}>{m.label || m.id}</button>)}
              </div>
              {!models.length && <>
                <small>No models reported. Enter an ID supported by the agent or leave it blank for its default.</small>
                <input aria-label="Model ID" placeholder="Model ID (optional)" maxLength={256} disabled={pending}
                  value={selectedModel} onChange={e => setSelectedModel(e.target.value.trim())} />
              </>}
              {filter && !choices.length && <small>No matching models.</small>}
            </div>}
          {busy && <p role="status">Wait for all competitors to finish, then refresh submissions.</p>}
          {review && <details className="judge-review"><summary>Review submissions &middot; {review.submissions.length} entries</summary>
            <b>Task</b><div className="judge-prose">{review.task}</div>
            {review.submissions.map(item => <details key={item.competitor}>
              <summary>Competitor {item.competitor} &middot; {item.changes.length} code excerpts</summary>
              {item.reply && <div className="judge-prose">{item.reply}</div>}{item.changes.map((change, i) => <pre key={i}>{change}</pre>)}
            </details>)}
          </details>}
          <small>The judge compares replies and recorded code changes. Live previews and test runs are excluded. Usage may incur charges.</small>
          {error && <p role="alert">{error}</p>}
        </section>
        <footer>
          <button type="button" disabled={pending || busy} onClick={refresh}>Refresh submissions</button>
          <button type="button" className="judge-submit" disabled={pending || busy || !evidence || Boolean(command && (!agent || !models))} onClick={judge}>
            {pending ? 'Judging...' : 'Judge this match'}
          </button>
        </footer>
      </>}
    </dialog>
  </>;
}
