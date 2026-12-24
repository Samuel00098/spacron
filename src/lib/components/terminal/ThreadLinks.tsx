import Dropdown from '$lib/components/shared/Dropdown';
import { useState } from 'react';
import { useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';
import { getStructuredChat, sendStructuredChat } from '$lib/services/structured-chat/registry';
import { findPaneForRecord, linkThreads, recordItemsSnapshot, type StructuredSessionRecord as Thread } from '$lib/services/structured-chat/session-store';
import { linked } from '$lib/services/structured-chat/thread-links';
import './ThreadLinks.css';

export default function ThreadLinks({ source, threads, attach, fork, busy }: {
  source: Thread; threads: Thread[]; attach: (id: string) => void;
  fork: (target?: { agent: Thread['provider']; command: string }) => void; busy: boolean;
}) {
  const agents = useStructuredAgentCatalog();
  const [provider, setProvider] = useState('');
  const [query, setQuery] = useState('');
  const [askId, setAskId] = useState('');
  const [question, setQuestion] = useState('');
  const [sent, setSent] = useState<{ id: string; prompt: string; after: number }>();
  const [error, setError] = useState('');
  const target = threads.find(row => row.id === askId);
  const history = sent && threads.some(row => row.id === sent.id) ? recordItemsSnapshot(sent.id) : [];
  const start = history.findIndex((item, i) => i >= (sent?.after ?? 0) && item.kind === 'user' && item.text?.includes(sent!.prompt));
  const answers = start < 0 ? [] : history.slice(start + 1);
  const nextQuestion = answers.findIndex(item => item.kind === 'user');
  const reply = answers.slice(0, nextQuestion < 0 ? undefined : nextQuestion)
    .filter(item => item.kind === 'assistant' && item.text).map(item => item.text).join('\n\n');
  async function ask(row: Thread) {
    const pane = findPaneForRecord(row.id);
    if (pane == null || getStructuredChat(row.provider, pane)?.status !== 'ready') {
      setError('Open the target chat and wait until its agent is ready.');
      return;
    }
    const original = question;
    const prompt = 'Question from another thread. Reply here with advice only.\n' + question.trim();
    setSent({ id: row.id, prompt, after: recordItemsSnapshot(row.id).length });
    setError('');
    try {
      linkThreads(source.id, [row.id]);
      await sendStructuredChat(row.provider, pane, prompt);
      setQuestion(previous => previous === original ? '' : previous);
    } catch (err) {
      setSent(undefined);
      setError(String(err));
    }
  }
  const matches = threads.filter(row => (row.title + ' ' + row.provider).toLowerCase().includes(query.toLowerCase()));
  return <div className="thread-links">
    <div className="thread-toolbar">
      <input type="search" aria-label="Search threads" placeholder="Search threads" value={query} onChange={e => setQuery(e.target.value)} />
      <Dropdown
        ariaLabel="Continue with agent"
        value={provider}
        onChange={setProvider}
        options={[
          { value: '', label: agents.find(a => a.agent === source.provider)?.name ?? source.provider },
          ...agents.filter(a => a.installed && a.agent !== source.provider)
            .map(a => ({ value: a.agent, label: a.name })),
        ]}
      />
      <button disabled={busy} onClick={() => fork(agents.find(a => a.agent === provider))}>Continue in new thread</button>
    </div>
    <small>Choose a thread to attach recent messages when you send. Ask sends only your question.</small>
    <div className="thread-results">
      <div role="status" aria-live="polite">
        {!matches.length && <p>{query ? 'No matching threads' : 'No other threads yet'}</p>}
      </div>
      {[true, false].map(group => {
        const rows = matches.filter(row => Boolean(linked(source, row)) === group);
        if (!rows.length) return null;
        return <section key={String(group)}>
          <strong>{group ? 'Linked threads' : 'Other threads'} <span>{rows.length}</span></strong>
          {rows.map(row => {
            const name = row.title || 'Untitled';
            return <div className="thread-row" key={row.id}>
              <button className="thread-attach" draggable onDragStart={e => {
                e.dataTransfer.setData('text/plain', 'spacron-thread://' + row.id);
                e.dataTransfer.setData('application/x-spacron-thread', row.id);
              }}
                title={'Attach ' + row.title + ' / ' + new Date(row.updatedAt).toLocaleString()}
                onClick={() => attach(row.id)}>
                <span>@ {name}</span><small>{row.provider}</small>
              </button>
              <button aria-label={'Copy link to ' + name} onClick={() => void navigator.clipboard.writeText('spacron-thread://' + row.id).catch(() => setError('Could not copy link.'))}>Copy link</button>
              {findPaneForRecord(row.id) != null && <button aria-label={'Ask ' + name} onClick={() => { setAskId(row.id); setError(''); }}>Ask</button>}
            </div>;
          })}
        </section>;
      })}
    </div>
    {target && <div className="thread-question">
      <input key={target.id} autoFocus aria-label="Question" placeholder={'Ask ' + target.title} value={question} onKeyDown={e => e.stopPropagation()} onChange={e => setQuestion(e.target.value)} />
      <button disabled={!question.trim() || Boolean(sent && !reply)} onClick={() => void ask(target)}>Send question</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {sent && <section aria-live="polite">
      <p>{reply || (nextQuestion >= 0 ? 'No answer recorded.' : 'Waiting for a reply...')}</p>
      {reply && <button onClick={() => attach(sent.id)}>Attach updated thread</button>}
      <button onClick={() => setSent(undefined)}>Dismiss</button>
    </section>}
  </div>;
}
