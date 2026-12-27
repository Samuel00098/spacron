import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import { arenaSending, type ArenaRun } from '$lib/stores/agentArena';
import { structuredSessions } from '$lib/services/structured-chat/session-store';

import Dropdown from '../shared/Dropdown';
import { AgentBrandMark } from '../shared/useAgentBrand';
import { useStructuredAgentCatalog, loadStructuredAgentModels, resolveStructuredAgentModels } from '$lib/services/structured-chat/agent-catalog';
import type { AgentProviderModel } from '$lib/services/chat-provider-adapters';
import { judgeEvidence, requestAgentVerdict, supportsJudge } from '$lib/services/arena-judge';
export { judgeEvidence } from '$lib/services/arena-judge';

// Arena unmounts during project navigation. Keep the reviewed snapshot and any
// in-flight answer together in memory, never in persistent project settings.
function createReview() {
  let state = { open: false, command: '', selectedModel: '', judgeName: '',
    evidence: '', verdict: '', error: '', pending: false };
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      listeners.forEach(fn => fn());
    },
  };
}
const reviews = new Map<string, ReturnType<typeof createReview>>();

function reviewFor(run: ArenaRun) {
  const key = JSON.stringify([run.id, run.createdAt, run.competitors.map(c => c.chatId)]);
  const entry = reviews.get(key) ?? createReview();
  reviews.delete(key);
  reviews.set(key, entry);
  for (const [id, old] of reviews) {
    if (reviews.size <= 32) break;
    if (!old.read().pending) reviews.delete(id);
  }
  return entry;
}

export default function ArenaJudge({ run }: { run: ArenaRun }) {
  const [session] = useState(() => reviewFor(run));
  const { open, command, selectedModel, judgeName, evidence, verdict, error, pending } =
    useSyncExternalStore(session.subscribe, session.read);
  const { update } = session;
  const trigger = useRef<HTMLButtonElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const button = trigger.current;
    setHost(button?.closest<HTMLElement>('.arena-match') ?? button?.parentElement ?? null);
  }, []);
  function close() {
    update({ open: false });
    trigger.current?.focus();
  }
  const agents = useStructuredAgentCatalog().filter(a => a.installed && supportsJudge(a.command));
  const agent = agents.find(a => a.command === command);
  const id = agent?.agent;
  const [models, setModels] = useState<AgentProviderModel[] | null>(() => {
    if (!id) return null;
    const cached = resolveStructuredAgentModels(id).filter(m => m.supported !== false);
    return cached.length ? cached : null;
  });
  useEffect(() => {
    if (!id) return;
    let active = true;
    loadStructuredAgentModels(id).then(list => {
      if (active) setModels(list.filter(m => m.supported !== false));
    }).catch(() => { if (active) setModels(prev => prev ?? []); });
    return () => { active = false; };
  }, [id]);
  const sessions = useStore(structuredSessions);
  const sending = useStore(arenaSending);
  const busy = run.competitors.some(({ chatId }) => chatId && (sending.has(chatId) ||
    ['working', 'starting'].includes(sessions[chatId]?.lifecycle ?? '')));

  function refresh() {
    update({ error: '' });
    update({ evidence: '' });
    if (busy) return;
    try {
      const text = judgeEvidence(run);
      if (text.length > 128000) throw new Error('This match exceeds the judge input limit.');
      update({ evidence: text });
    } catch (err) { update({ error: err instanceof Error ? err.message : String(err) }); }
  }

  async function judge() {
    if (pending || busy || !evidence || !agent) return;
    try {
      if (judgeEvidence(run) !== evidence) {
        update({ error: 'Submissions changed. Refresh them before judging.' });
        return;
      }
    } catch (err) { update({ error: err instanceof Error ? err.message : String(err) }); return; }
    update({ pending: true });
    update({ error: '' });
    try {
      update({ judgeName: agent.name + ' / ' + (selectedModel || 'Agent default') });
      const answer = await requestAgentVerdict(agent.command, selectedModel, evidence);
      if (!answer.trim()) throw new Error('The judge returned an empty response.');
      update({ verdict: answer.trim() });
    } catch (err) { update({ error: err instanceof Error ? err.message : String(err) }); }
    finally { update({ pending: false }); }
  }

  function choose(next: string) {
    if (command === next) return;
    const nextId = agents.find(a => a.command === next)?.agent;
    const cached = nextId ? resolveStructuredAgentModels(nextId).filter(m => m.supported !== false) : [];
    update({ command: next, selectedModel: '', error: evidence ? '' : error });
    setModels(cached.length ? cached : null);
  }

  const review = evidence ? JSON.parse(evidence) as {
    task: string; submissions: { competitor: number; reply: string; changes: string[] }[];
  } : null;
  return <>
    <button ref={trigger} type="button" aria-expanded={open} onClick={() => {
      if (!pending && !verdict) refresh();
      update({ open: true });
    }}>{pending ? 'Judging...' : verdict ? 'View verdict' : 'AI judge'}</button>
    {open && host && createPortal(<div className="arena-judge-layer">
    <div role="dialog" className="arena-judge" aria-label="AI judge"
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <header>
        <div><strong>{verdict ? 'Judge verdict' : 'AI judge'}</strong>
          <small>{run.matchName || 'Agent Arena'} &middot; {run.competitors.length} competitors</small></div>
        <button type="button" aria-label="Close" autoFocus onClick={close}>&times;</button>
      </header>
      {verdict ? <>
        <section><strong>{judgeName}</strong><div className="judge-prose judge-result">{verdict}</div>
          <small>Suggested placements only. Your rankings are unchanged.</small></section>
        <footer><button onClick={() => { update({ verdict: '' }); refresh(); }}>Prepare another review</button></footer>
      </> : <>
        <section>
          <div className="judge-fields">
            <div className="judge-field">
              <strong>Judge</strong>
              <Dropdown ariaLabel="Judge" value={command} disabled={pending || !agents.length}
                placeholder={agents.length ? 'Choose an agent' : 'No supported agents installed'}
                options={agents.map(a => ({
                  value: a.command, label: a.name,
                  icon: <AgentBrandMark command={a.command} name={a.name} className="bots-agent-mark" />,
                }))} onChange={choose} />
            </div>
            <div className="judge-field">
              <strong>Model</strong>
              {agent && models?.length === 0 ? (
                <input aria-label="Model ID" placeholder="Model ID (optional)" maxLength={256} disabled={pending}
                  value={selectedModel} onChange={e => update({ selectedModel: e.target.value.trim() })} />
              ) : (
                <Dropdown ariaLabel="Model" value={selectedModel} disabled={pending || !agent || !models}
                  placeholder={agent && !models ? 'Loading models…' : 'Choose a model (optional)'}
                  searchPlaceholder={models && models.length > 6 ? 'Search models' : undefined}
                  options={(models ?? []).map(m => ({ value: m.id, label: m.label || m.id, tooltip: m.id }))}
                  onChange={selectedModel => update({ selectedModel })} />
              )}
            </div>
          </div>
          {command && !agent && <small>Agent unavailable. Choose another judge.</small>}
          {busy && <p className="judge-waiting" role="status">
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="10" cy="10" r="8" /><path d="M10 5v5l3 2" />
            </svg>
            Wait for all competitors to finish, then refresh submissions.
          </p>}
          {review && <details className="judge-review"><summary>Review submissions ({review.submissions.length})</summary>
            <b>Task</b><div className="judge-prose">{review.task}</div>
            {review.submissions.map(item => <details key={item.competitor}>
              <summary>Competitor {item.competitor} &middot; {item.changes.length} code excerpts</summary>
              {item.reply && <div className="judge-prose">{item.reply}</div>}{item.changes.map((change, i) => <pre key={i}>{change}</pre>)}
            </details>)}
          </details>}
          <small className="judge-note">Only replies and code changes are reviewed. Usage charges may apply.</small>
          {error && <p role="alert">{error}</p>}
        </section>
        <footer>
          <button type="button" disabled={pending || busy} onClick={refresh}>Refresh submissions</button>
          <button type="button" className="judge-submit" disabled={pending || busy || !evidence || !agent || !models} onClick={judge}>
            {pending ? 'Judging...' : 'Judge this match'}
          </button>
        </footer>
      </>}
    </div>
    </div>, host)}
  </>;
}
