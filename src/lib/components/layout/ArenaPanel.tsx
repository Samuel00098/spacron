import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaOpen } from '$lib/services/bots/bots';
import { useStructuredAgentCatalog, loadStructuredAgentModels, resolveStructuredAgentModels } from '$lib/services/structured-chat/agent-catalog';
import type { AgentProviderModel } from '$lib/services/chat-provider-adapters';
import { toggleTerminalTranscription } from '$lib/services/transcription-hotkey';
import { arenaHistory, selectedArenaRun, arenaState, loadArena, startArenaRun, type ArenaAgentSelection, type ArenaPlacement } from '$lib/stores/agentArena';
import Dropdown from '../shared/Dropdown';
import { DictationIcon, DictationWaveformBar, useComposerDictation } from '../shared/DictationControls';
import { PanelSnow } from '../shared/HolidaySnow';
import { AgentBrandMark } from '../shared/useAgentBrand';
import '../bots/Bots.css';
import './ArenaPanel.css';

const ArenaChats = lazy(() => import('./ArenaChats'));

type Slot = ArenaAgentSelection & { id: number };
const emptySlot = (id: number): Slot => ({ id, command: '', name: '' });
const defaultModelFor = (list: AgentProviderModel[]) =>
  list.find(m => m.isDefault && m.supported !== false) ?? list.find(m => m.supported !== false);

function Competitor({ slot, number, catalog, change, remove }: {
  slot: Slot;
  number: number;
  catalog: ReturnType<typeof useStructuredAgentCatalog>;
  change: (slot: Slot) => void;
  remove?: () => void;
}) {
  const { command, model, id } = slot;
  const provider = catalog.find(entry => entry.command === command)?.agent;
  const [models, setModels] = useState<AgentProviderModel[] | null>(() => {
    if (!provider) return null;
    const cached = resolveStructuredAgentModels(provider);
    return cached.length ? cached : null;
  });
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const changeRef = useRef(change);
  changeRef.current = change;
  const pickedModelRef = useRef(Boolean(model));

  useEffect(() => {
    if (!provider) return;
    let current = true;
    loadStructuredAgentModels(provider)
      .then(list => {
        if (!current) return;
        setModels(list);
        const latest = slotRef.current;
        const pick = defaultModelFor(list);
        if (pick && (!latest.model || (!pickedModelRef.current && !list.some(m => m.id === latest.model)))) {
          changeRef.current({ ...latest, model: pick.id, effort: undefined });
        }
      })
      .catch(() => { if (current) setModels(prev => prev ?? []); });
    return () => { current = false; };
  }, [provider]);

  const selected = models?.find(m => model ? m.id === model : m.isDefault);
  const levels = selected?.reasoningEfforts?.filter(level => level !== 'default') ?? [];
  return <div className="arena-slot">
    {number > 1 && <span className="arena-vs" aria-hidden="true">VS</span>}
    <div className="arena-slot-head">
      <span className={`arena-slot-logo${command ? '' : ' is-empty'}`} aria-hidden="true">
        {command ? <AgentBrandMark command={command} name={slot.name} className="bots-agent-mark" /> : '?'}
      </span>
      <strong>Competitor {number}</strong>
      {remove && <button className="bots-subtle" aria-label={`Remove competitor ${number}`} onClick={remove}>Remove</button>}
    </div>
    <Dropdown ariaLabel={`Agent ${number}`} value={command} placeholder="Choose agent"
      options={catalog.map(a => ({
        value: a.command, label: a.name, disabled: !a.installed,
        sublabel: a.installed ? undefined : 'Not installed',
        icon: <AgentBrandMark command={a.command} name={a.name} className="bots-agent-mark" />,
      }))}
      onChange={value => {
        const agent = catalog.find(a => a.command === value);
        if (!agent || value === command) return;
        const cached = resolveStructuredAgentModels(agent.agent);
        const pick = defaultModelFor(cached);
        pickedModelRef.current = false;
        setModels(cached.length ? cached : null);
        change({ id, command: value, name: agent.name, ...(pick ? { model: pick.id } : {}) });
      }} />
    <Dropdown ariaLabel={`Model ${number}`} value={model ?? ''} disabled={!models?.length}
      placeholder={!command ? 'Choose model' : models?.length === 0 ? 'No models reported' : 'Loading models…'}
      options={models ? models.map(m => ({ value: m.id, label: m.label, disabled: m.supported === false, tooltip: m.supportReason || m.id })) : []}
      onChange={value => {
        pickedModelRef.current = true;
        change({ ...slot, model: value, effort: undefined });
      }} />
    <Dropdown ariaLabel={'Reasoning ' + number} value={slot.effort ?? ''} disabled={!levels.length}
      options={[
        { value: '', label: levels.length ? 'Reasoning: Default' : selected ? 'Reasoning: Automatic' : 'Pick a model first' },
        ...levels.map(value => ({ value, label: 'Reasoning: ' + value })),
      ]}
      onChange={value => change({ ...slot, effort: value || undefined })} />
    {models?.length === 0 && <p>No models reported. Using the agent default.</p>}
  </div>;
}

export default function ArenaPanel({ projectId, rootPath }: { projectId?: string; rootPath?: string }) {
  const catalog = useStructuredAgentCatalog();
  const arena = useStore(arenaState);
  const [slots, setSlots] = useState(() => [emptySlot(1), emptySlot(2)]);
  const nextId = useRef(3);
  const remote = projectId?.startsWith('remote:');
  const [placement, setPlacement] = useState<ArenaPlacement>('empty');
  const [task, setTask] = useState('');
  const taskRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useComposerDictation(taskRef);
  const dictating = dictation !== 'idle';
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [matchName, setMatchName] = useState('');
  const agents = slots.filter(a => a.command);
  const duplicate = new Set(agents.map(a => JSON.stringify([a.command, a.model || '', a.effort || '']))).size < agents.length;
  const selectedId = useStore(selectedArenaRun);
  const runs = useStore(arenaHistory);
  const previousProject = useRef(projectId);
  useEffect(() => {
    if (previousProject.current === projectId) return;
    previousProject.current = projectId;
    // Never carry permission to launch against a different source folder.
    setConfirmed(false);
    setPlacement('empty');
  }, [projectId]);

  const current = runs.find(run => run.id === selectedId);
  useEffect(() => {
    if (projectId && !arena.launching) void loadArena(projectId, rootPath);
  }, [projectId, rootPath, arena.launching]);

  function update(next: Slot[] | ((prev: Slot[]) => Slot[])) {
    setSlots(next);
    setConfirmed(false);
    setError('');
  }

  async function launch() {
    setError('');
    setConfirmed(false);
    const result = await startArenaRun(projectId ?? '', rootPath ?? null, { agents, task, confirmed, placement, matchName });
    if (result.run) {
      setSlots([emptySlot(1), emptySlot(2)]);
      setMatchName('');
    }
    setError(result.error ?? '');
  }

  if (arena.launching) return <section className="arena-match"><p role="status">Starting competitors...</p><PanelSnow /></section>;
  if (current) return <section className="arena-match" aria-label="Agent Arena">
    <div className="arena-match-heading">
      <button onClick={() => selectedArenaRun.set(null)}>← Arena setup</button>
      <strong title={current.task}>{current.matchName ?? current.task}</strong>
      <button onClick={() => arenaOpen.set(false)}>Back to workspace</button>
    </div>
    <Suspense fallback={<p>Opening chats…</p>}><ArenaChats key={current.id} run={current} /></Suspense>
  </section>;

  return <section className="bots-panel arena-panel">
    <header className="bots-header">
      <span className="bots-header-icon">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M7 3h10v6a5 5 0 0 1-10 0zM7 5H3q0 7 5 7m9-7h4q0 7-5 7m-4 2v6m-5 0h10"/>
        </svg>
      </span>
      <div>
        <h2>Agent Arena</h2>
        {(() => {
          const projectName = rootPath?.split(/[\\/]/).filter(Boolean).pop();
          const showProject = placement !== 'empty' && Boolean(projectName);
          return <p title={showProject ? rootPath : undefined}>{showProject ? projectName : 'Compare agents and models'}</p>;
        })()}
      </div>
      <button className="bots-subtle" onClick={() => arenaOpen.set(false)}>← Back to workspace</button>
    </header>
    <div className="bots-body">

        <div className="bots-editor-content">
            <div className="bots-editor-card">
              <fieldset disabled={arena.launching}>
                <div className="bots-subsection">
                <div className="arena-row">
                  <h3>Competitors</h3>
                  <button onClick={() => update([...slots, emptySlot(nextId.current++)])}>+ Add competitor</button>
                </div>
                <p>Everyone gets the same task. Their names stay hidden in the match until you reveal them.</p>
                <div className="arena-field">
                <div className="arena-slots" data-count={slots.length}>
                  {slots.map((slot, i) => <Competitor key={slot.id} slot={slot} number={i + 1} catalog={catalog}
                    change={next => update(prev => prev.map(s => s.id === next.id ? next : s))}
                    remove={slots.length > 2 ? () => update(slots.filter(s => s.id !== slot.id)) : undefined} />)}
                </div>
                </div>
                {duplicate && <p role="alert">Choose a different agent, model or reasoning level for each competitor.</p>}
                </div>
                <div className="bots-subsection">
                <label htmlFor="arena-name"><strong>Match name</strong> (optional)</label>
                <input id="arena-name" maxLength={48} value={matchName} placeholder="Auto-name from the shared task"
                  onChange={e => setMatchName(e.target.value)} />
                <label htmlFor="arena-task"><strong>Shared task</strong></label>
                <div className="arena-prompt">
                  <textarea ref={taskRef} id="arena-task" rows={5} value={task} placeholder="What should every competitor do?"
                    className={dictating ? 'dictation-textarea-live' : undefined}
                    onChange={e => { setTask(e.target.value); setConfirmed(false); }} />
                  <DictationWaveformBar phase={dictation} />
                  <div className="arena-prompt-bar">
                    <button type="button" className={`arena-mic${dictating ? ' recording' : ''}`}
                      title={dictating ? 'Stop dictation' : 'Dictate the task'}
                      aria-label={dictating ? 'Stop dictation' : 'Dictate the task'}
                      aria-pressed={dictating}
                      onClick={() => { taskRef.current?.focus(); toggleTerminalTranscription(); }}>
                      <DictationIcon phase={dictation} />
                    </button>
                  </div>
                </div>
                </div>
                <div className="bots-subsection">
                  <div className="bots-label-row"><strong>Workspace</strong></div>
                  <Dropdown ariaLabel="Workspace" value={placement} disabled={arena.launching}
                    options={[
                      { value: 'empty', label: 'Spacron Arena · Empty folders' },
                      ...(projectId && !rootPath?.match(/[\\/](?:Spacron Arena|\.spacron[\\/]scratch[\\/]arena)$/i)
                        ? [{ value: 'copy', label: 'Spacron Arena · Copy current project' }] : []),
                      ...(projectId ? [{ value: 'git', label: 'Current project · Git worktrees' }] : []),
                    ]}
                    onChange={value => { setPlacement(value as ArenaPlacement); setConfirmed(false); }} />
                  <p className="bots-helper">{placement === 'empty'
                    ? `Start fresh in ${remote ? "the server's" : 'your'} Spacron scratch folder (${remote ? '' : '~/'}.spacron/scratch/arena). No Git required.`
                    : placement === 'copy' ? 'Copy project files without Git, Spacron state, .env files or common dependency folders.'
                    : 'Start each competitor from the current Git commit.'}</p>
                </div>
              </fieldset>
              <div className="arena-row arena-footer">
                <label><input type="checkbox" checked={confirmed} disabled={arena.launching} onChange={e => setConfirmed(e.target.checked)} />
                  <span>Run each competitor in a separate {placement === 'git' ? 'Git worktree' : 'Arena folder'}.<br/>Model usage may incur charges.</span>
                </label>
                <button className="bots-primary" disabled={!confirmed || duplicate || agents.length !== slots.length || !task.trim() || dictating || arena.launching} onClick={launch}>
                  {arena.launching ? 'Starting…' : 'Start arena'}
                </button>
              </div>
              {(error || arena.error) && <p role="alert">{error || arena.error}</p>}
            </div>
        </div>
    </div>
    <PanelSnow />
  </section>;
}
