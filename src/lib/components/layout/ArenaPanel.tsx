import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaOpen } from '$lib/services/bots/bots';
import { useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';
import { loadLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/chat-provider-adapters';
import { arenaState, loadArena, startArenaRun, type ArenaAgentSelection } from '$lib/stores/agentArena';
import './ArenaPanel.css';

function describe(agent: ArenaAgentSelection) {
  return agent.name + ' / ' + (agent.model || 'CLI default');
}

export default function ArenaPanel({ projectId, rootPath }: { projectId?: string; rootPath?: string }) {
  const catalog = useStructuredAgentCatalog();
  const arena = useStore(arenaState);
  const [agents, setAgents] = useState<ArenaAgentSelection[]>([]);
  const [command, setCommand] = useState('');
  const [models, setModels] = useState<AgentProviderModel[] | null>(null);
  const [model, setModel] = useState('');
  const [task, setTask] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const selected = catalog.find(entry => entry.command === command);
  const duplicate = agents.some(a => a.command === command && (a.model || '') === model);

  useEffect(() => {
    if (projectId) void loadArena(projectId, rootPath);
  }, [projectId, rootPath]);

  useEffect(() => {
    if (!command) return;
    let current = true;
    loadLiveAgentProviderModels(command)
      .then(list => { if (current) setModels(list); })
      .catch(() => { if (current) setModels([]); });
    return () => { current = false; };
  }, [command]);

  async function launch() {
    if (!projectId) return;
    setError('');
    setConfirmed(false);
    const result = await startArenaRun(projectId, rootPath ?? null, { agents, task, confirmed });
    setError(result.error ?? '');
  }

  return <section className="arena-panel">
    <div>
      <header><h2>Agent Arena</h2><button onClick={() => arenaOpen.set(false)}>Back to workspace</button></header>
      {!projectId ? <p>Open a project to compare agents.</p> : <>
        <p>{rootPath}</p>
        <fieldset disabled={arena.launching} onChange={() => setConfirmed(false)}>
          <label>Shared task<textarea rows={4} value={task} placeholder="What should every competitor do?" onChange={e => setTask(e.target.value)} /></label>
          <h3>Competitors ({agents.length})</h3>
          {agents.map((a, i) => <header key={describe(a)}>
            <strong>{i + 1}. {describe(a)}</strong>
            <button onClick={() => { setAgents(agents.filter(item => item !== a)); setConfirmed(false); }}>Remove</button>
          </header>)}
          <div className="arena-picker">
            <select aria-label="Agent" value={command} onChange={e => {
              setCommand(e.target.value);
              setModels(null);
              setModel('');
            }}>
              <option value="">Choose agent</option>
              {catalog.map(a => <option key={a.command} value={a.command} disabled={!a.installed}>
                {a.name}{!a.installed && ' (not installed)'}
              </option>)}
            </select>
            <select aria-label="Model" disabled={!models?.length} value={model} onChange={e => setModel(e.target.value)}>
              <option value="">{command && !models ? 'Loading models…' : 'CLI default'}</option>
              {models?.map(m => <option key={m.id} value={m.id} disabled={m.supported === false}>{m.label}</option>)}
            </select>
            <button disabled={!selected || duplicate || !models} onClick={() => {
              if (selected) setAgents([...agents, { command, name: selected.name, model }]);
              setConfirmed(false);
            }}>{duplicate ? 'Already added' : '+ Add competitor'}</button>
          </div>
          {models?.length === 0 && <p>No models reported. Only the CLI default is available.</p>}
          <p>Add at least two competitors. You can choose the same agent with different models.</p>
        </fieldset>
        <label><input type="checkbox" checked={confirmed} disabled={arena.launching} onChange={e => setConfirmed(e.target.checked)} /> Run each competitor in a separate git worktree. Model usage may incur charges.</label>
        <button className="arena-start" disabled={!confirmed || agents.length < 2 || !task.trim() || arena.launching} onClick={launch}>
          {arena.launching ? 'Starting…' : 'Start arena'}
        </button>
        {(error || arena.error) && <p role="alert">{error || arena.error}</p>}
        <h3>Run history</h3>
        {arena.projectId === projectId && arena.runs.map(run => <article key={run.id}>
          <small>{new Date(run.createdAt).toLocaleString()}</small>
          <h4>{run.task}</h4>
          {run.competitors.map((a,i) => <p key={i}><strong>{describe(a)}</strong> · {a.error || a.branch || a.worktreePath}</p>)}
        </article>)}
      </>}
    </div>
  </section>;
}
