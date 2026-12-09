import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import { useModalFocus } from '$lib/react/useModalFocus';
import { activeProject } from '$lib/stores/workspace';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { setActiveSession } from '$lib/stores/terminal';
import { requestRoomControl } from '$lib/stores/layoutControl';
import { showToast } from '$lib/stores/notification';
import { usageState, haveAgentDetection } from '$lib/stores/usage';
import { customAgents, removedPresetAgents } from '$lib/stores/customAgents';
import { getAgentRoster } from '$lib/stores/runs';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import Dropdown from '$lib/components/shared/Dropdown';
import AgentLaunchConfigFields from '$lib/components/shared/AgentLaunchConfigFields';
import { freshLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import type { ChatReasoningEffort } from '$lib/types/chat';
import { automationSnapshot, subscribeAutomations, startAutomationScheduler, saveAutomation, toggleAutomation, removeAutomation, runAutomation, fetchBoxRuns, type Automation, type BoxRun } from '$lib/services/automations/automations';
import { backendInvoke } from '$lib/services/backend';
import { nextOccurrence, type Schedule } from '$lib/services/automations/schedule';
import './Automations.css';

function Clock({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>;
}
function ChevronDown({ size = 15 }: { size?: number }) {
  return <svg className="automation-chevron" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>;
}
function BackArrow({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>;
}
function CloseIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>;
}
function SparklesIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>;
}
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const schedules = [{ value: 'hourly', label: 'Every hour' }, { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'weekly', label: 'Every week' }];
type Template = { id: string; name: string; blurb: string; prompt: string; schedule: Schedule; time: string; day: number };
const templates: Template[] = [
  { id: 'review', name: 'Morning code review', blurb: 'Every day at 09:00', schedule: 'daily', time: '09:00', day: 1,
    prompt: 'Review the commits made in this repository over the last 24 hours. For each one, flag likely bugs, missing tests and risky changes, with file and line references. Do not edit any files. End with a short prioritised list of what to look at first.' },
  { id: 'standup', name: 'Daily standup summary', blurb: 'Weekdays at 08:30', schedule: 'weekdays', time: '08:30', day: 1,
    prompt: 'Summarise what changed in this project since the previous working day: commits, branches touched and any uncommitted work. Write it as a short standup update with three headings: Done, In progress, and Blocked or risky. Do not edit any files.' },
  { id: 'tests', name: 'Test health check', blurb: 'Every day at 18:00', schedule: 'daily', time: '18:00', day: 1,
    prompt: 'Run the project’s test suite and type checks. Report how many passed and failed, and for each failure give the likely cause and the file involved. Do not change any code; only report.' },
  { id: 'deps', name: 'Dependency and security check', blurb: 'Mondays at 10:00', schedule: 'weekly', time: '10:00', day: 1,
    prompt: 'Check this project’s dependencies for known security advisories and outdated packages using the project’s own package manager (for example npm audit or cargo audit). List each issue with its severity and the safest upgrade. Do not install or upgrade anything.' },
  { id: 'debt', name: 'Weekly TODO sweep', blurb: 'Fridays at 16:00', schedule: 'weekly', time: '16:00', day: 5,
    prompt: 'Search the codebase for TODO, FIXME and HACK comments and for obviously dead code. Group what you find by area, note which items look stale or risky, and suggest the three most worthwhile to tackle next week. Do not edit any files.' },
];

export function scheduleLabel(a: Pick<Automation, 'schedule' | 'time' | 'day'>) {
  return a.schedule === 'hourly' ? `Every hour at :${a.time.slice(3)}` : `${a.schedule === 'weekly' ? weekdays[a.day] : a.schedule === 'weekdays' ? 'Mon–Fri' : 'Every day'} at ${a.time}`;
}

export default function Automations() {
  const [open, setOpen] = useState(false);
  useEffect(() => startAutomationScheduler(message => showToast(message, 'error'), (message, tone) => showToast(message, tone, 8000)), []);
  return <><button className="icon-btn" aria-label="Automations" title="Automations" onClick={() => setOpen(true)}><Clock size={16}/></button>
    {open && createPortal(<AutomationDialog close={() => setOpen(false)} />, document.body)}</>;
}

export function AutomationDialog({ close }: { close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, close);
  const { automations, runs, settings } = useSyncExternalStore(subscribeAutomations, automationSnapshot);
  const project = useStore(activeProject);
  const remote = useStore(remoteTarget);
  const usage = useStore(usageState);
  useStore(customAgents);
  useStore(removedPresetAgents);
  const agents = getAgentRoster();
  const [tab, setTab] = useState<'saved' | 'history'>('saved');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Automation | null>(null);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agent, setAgent] = useState(() => agents[0]?.command ?? '');
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<ChatReasoningEffort>('default');
  const [modelCatalog, setModelCatalog] = useState<{ agent: string; models: AgentProviderModel[] }>({ agent: '', models: [] });
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelRefresh, setModelRefresh] = useState(0);
  const [schedule, setSchedule] = useState<Schedule>('daily');
  const [time, setTime] = useState('09:00');
  const [day, setDay] = useState(1);
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const local = Boolean(project && !remote);
  // On a remote workspace automations run on the box itself (see runOn: 'box').
  const canSave = Boolean(project);
  const [boxRuns, setBoxRuns] = useState<BoxRun[]>([]);
  const [boxError, setBoxError] = useState('');
  const [openLog, setOpenLog] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (!remote || tab !== 'history') return;
    let alive = true;
    const mine = new Set(automations.filter(a => a.runOn === 'box' && a.projectId === project?.id).map(a => a.id));
    const load = () => fetchBoxRuns().then(list => { if (alive) { setBoxRuns(list.filter(r => mine.has(r.automationId))); setBoxError(''); } })
      .catch(e => { if (alive) setBoxError(String(e)); });
    void load();
    const timer = window.setInterval(load, 15_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [remote, tab, automations, project?.id]);
  async function showLog(run: BoxRun) {
    if (openLog?.id === run.id) { setOpenLog(null); return; }
    if (!run.log || !project) return;
    try {
      const text = await backendInvoke<string>('fs_read_file', { path: run.logPath ?? `${project.root_path}/${run.log}` });
      setOpenLog({ id: run.id, text: text.length > 20_000 ? `… ${text.length - 20_000} earlier characters hidden …\n${text.slice(-20_000)}` : text || '(The run printed nothing.)' });
    } catch (e) { setOpenLog({ id: run.id, text: `Could not read the log: ${String(e)}` }); }
  }
  const agentAvailable = agents.some(a => a.command === agent);
  const modelAvailable = !model || (modelCatalog.agent === agent && modelCatalog.models.some(entry => entry.id === model && entry.supported !== false));
  useEffect(() => { if (!agent && agents.length) setAgent(agents[0].command); }, [agent, usage.lastFetchedAt, agents.length]);
  const editor = creating || editing !== null;
  useEffect(() => {
    if (!editor || !agent) return;
    let alive = true;
    setModelsLoading(true);
    const fetchModels = (command: string) => freshLiveAgentProviderModels(command, true);
    fetchModels(agent).then(models => {
      if (alive) setModelCatalog({ agent, models });
    }).catch(() => {
      if (alive) setModelCatalog({ agent, models: [] });
    }).finally(() => { if (alive) setModelsLoading(false); });
    return () => { alive = false; };
  }, [editor, agent, modelRefresh]);
  function action(fn: () => void | Promise<void>) {
    setError('');
    try { Promise.resolve(fn()).catch(e => setError(String(e))); } catch (e) { setError(String(e)); }
  }
  function reset() { setEditing(null); setCreating(false); setName(''); setPrompt(''); setModel(null); setEffort('default'); setError(''); }
  function edit(a: Automation) {
    setEditing(a); setCreating(false); setName(a.name); setPrompt(a.prompt); setAgent(a.agent); setModel(a.model ?? null); setEffort(a.reasoningEffort ?? 'default'); setSchedule(a.schedule); setTime(a.time); setDay(a.day); setError('');
  }
  function newAutomation() { reset(); setAgent(agents[0]?.command ?? ''); setCreating(true); }
  function applyTemplate(t: Template) { setName(t.name); setPrompt(t.prompt); setSchedule(t.schedule); setTime(t.time); setDay(t.day); }
  function startFromTemplate(t: Template) { newAutomation(); applyTemplate(t); }
  const selectedAgent = agents.find(a => a.command === agent);
  const selectedScheduleSummary = scheduleLabel({ schedule, time, day });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let next = '';
  try { next = new Date(nextOccurrence(schedule, time, day, Date.now())).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }); } catch { /* incomplete time input */ }
  return (
    <div className="automation-overlay" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="automation-dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby="automation-title">
        <header className="automation-header">
          <span className="automation-header-icon"><Clock size={21}/></span>
          <div className="automation-header-copy">
            <h2 id="automation-title">Automations</h2>
            <p>Put repeatable work on a schedule.</p>
          </div>
          <button type="button" className="automation-close" onClick={close} aria-label="Close automations">
            <CloseIcon size={16}/>
          </button>
        </header>

        <div className="automation-nav">
          <div role="tablist" aria-label="Automation views">
            <button type="button" role="tab" aria-selected={tab === 'saved'} onClick={() => { reset(); setTab('saved'); }}>
              Automations <span>{automations.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => { reset(); setTab('history'); }}>
              Run history <span>{runs.length}</span>
            </button>
          </div>
          {!editor && tab === 'saved' && (
            <button type="button" className="automation-primary" onClick={newAutomation}>+ New automation</button>
          )}
        </div>

        <div className="automation-body">
          {error && <p role="alert" className="automation-error">{error}</p>}

          {editor ? (
            <form
              className="automation-editor"
              onSubmit={e => {
                e.preventDefault();
                action(() => {
                  if (!project) throw new Error('Open a project first');
                  if (model && (modelsLoading || !modelAvailable)) throw new Error('Choose a model from this agent’s current model list');
                  if (editing && (editing.projectId !== project.id || editing.root !== project.root_path)) throw new Error('Open the saved project to edit this automation');
                  saveAutomation({
                    id: editing?.id,
                    name,
                    prompt,
                    agent,
                    model,
                    reasoningEffort: effort,
                    schedule,
                    time,
                    day,
                    projectId: project.id,
                    root: project.root_path,
                    enabled: editing?.enabled ?? true,
                    ...(remote || editing?.runOn === 'box' ? { runOn: 'box' as const } : {}),
                  });
                  reset();
                });
              }}
            >
              <div className="automation-editor-heading">
                <div className="automation-editor-heading-left">
                  <button type="button" className="automation-editor-back" onClick={reset} aria-label="Back to automations" title="Back to automations">
                    <BackArrow size={16}/>
                  </button>
                  <div>
                    <h3>{editing ? 'Edit automation' : 'New automation'}</h3>
                    <p className="automation-editor-subtitle">
                      {editing ? 'Update instructions, agent, or timing for this schedule.' : 'Choose an agent, write instructions, and set when it runs.'}
                    </p>
                  </div>
                </div>
                <div className="automation-editor-summary-pill" title={project?.root_path}>
                  {selectedAgent && <AgentBrandMark command={selectedAgent.command} name={selectedAgent.name} className="automation-agent-mark"/>}
                  <span>{selectedAgent?.name ?? (agent || 'No agent')}</span>
                  <span className="automation-summary-sep">·</span>
                  <span className="automation-summary-muted">{selectedScheduleSummary}</span>
                  <span className="automation-summary-sep">·</span>
                  <span className="automation-summary-muted">{project?.name ?? 'No project'}</span>
                </div>
              </div>

              <div className="automation-editor-grid">
                <div className="automation-editor-main">
                  {!editing && (
                    <details className="automation-template-picker">
                      <summary className="automation-template-summary">
                        <span className="automation-template-summary-left">
                          <span className="automation-template-summary-icon"><SparklesIcon size={15}/></span>
                          <span className="automation-template-summary-copy">
                            <span className="automation-template-summary-title">Start from a template</span>
                            <span className="automation-template-summary-sub">Pre-fill a ready-made schedule and prompt</span>
                          </span>
                        </span>
                        <span className="automation-template-summary-right">
                          <span className="automation-chip">{templates.length} templates</span>
                          <ChevronDown size={15}/>
                        </span>
                      </summary>
                      <div className="automation-template-body">
                        <div className="automation-template-picker-grid" role="group" aria-label="Start from a template">
                          {templates.map(t => (
                            <button
                              key={t.id}
                              type="button"
                              className="automation-template"
                              aria-pressed={name === t.name && prompt === t.prompt}
                              onClick={() => applyTemplate(t)}
                            >
                              <strong>{t.name}</strong>
                              <small>{t.blurb}</small>
                            </button>
                          ))}
                        </div>
                      </div>
                    </details>
                  )}

                  <section className="automation-editor-card">
                    <div className="automation-card-head">
                      <div>
                        <h4>Task &amp; instructions</h4>
                        <p className="automation-card-subtitle">Give this schedule a clear name and specific instructions.</p>
                      </div>
                    </div>
                    <div className="automation-field-group">
                      <label htmlFor="automation-name">Name</label>
                      <input id="automation-name" required maxLength={120} placeholder="e.g. Morning code review" value={name} onChange={e => setName(e.target.value)} />
                    </div>
                    <div className="automation-field-group">
                      <div className="automation-label-row">
                        <label htmlFor="automation-prompt">Instructions</label>
                        <span className="automation-label-meta">Fresh session each run</span>
                      </div>
                      <textarea id="automation-prompt" required rows={8} placeholder="What should the agent do each time? Be specific about the result you want." value={prompt} onChange={e => setPrompt(e.target.value)} />
                      <p className="automation-helper">Each run starts a clean agent session in {project?.name ?? 'this project'}.</p>
                    </div>
                  </section>

                  {remote && (
                    <p className="automation-box-note">
                      Runs on the remote box, even while this laptop is closed. The agent runs in its headless mode and cannot stop to ask for approval, so give it read-and-report work. Claude Code, Codex, Gemini CLI and opencode are supported.
                    </p>
                  )}
                </div>

                <aside className="automation-editor-side">
                  <section className="automation-editor-card">
                    <div className="automation-card-head">
                      <div>
                        <h4>Agent</h4>
                        <p className="automation-card-subtitle">
                          {haveAgentDetection(usage) ? `${agents.length} installed agents available` : 'Uses your launcher agent roster'}
                        </p>
                      </div>
                      {agent && (
                        <button className="automation-refresh-models" type="button" disabled={modelsLoading} onClick={() => setModelRefresh(value => value + 1)}>
                          {modelsLoading ? 'Loading…' : 'Refresh'}
                        </button>
                      )}
                    </div>
                    <div className="automation-field-group">
                      <span className="automation-field-label">Run with</span>
                      <Dropdown
                        ariaLabel="Automation agent"
                        value={agent}
                        onChange={value => { setAgent(value); setModel(null); setEffort('default'); }}
                        placeholder="Choose an agent"
                        options={[
                          ...agents.map(a => ({
                            value: a.command,
                            label: a.name,
                            icon: <AgentBrandMark command={a.command} name={a.name} className="automation-agent-mark"/>,
                          })),
                          ...(!agentAvailable && agent ? [{ value: agent, label: `${agent} (unavailable)`, disabled: true }] : []),
                        ]}
                      />
                    </div>
                    {agent && (
                      <div className="automation-subsection">
                        {modelsLoading || modelCatalog.agent !== agent ? (
                          <p className="automation-helper" role="status">Loading agent models…</p>
                        ) : (
                          <AgentLaunchConfigFields
                            command={agent}
                            models={modelCatalog.agent === agent ? modelCatalog.models : []}
                            loading={modelsLoading}
                            model={model}
                            reasoningEffort={effort}
                            onModelChange={setModel}
                            onReasoningChange={setEffort}
                            className="automation-model-fields"
                            reportedOnly
                            compact
                          />
                        )}
                      </div>
                    )}
                    {model && !modelsLoading && !modelAvailable && (
                      <p className="automation-error automation-inline-error">The saved model is unavailable. Choose a reported model or CLI default.</p>
                    )}
                  </section>

                  <section className="automation-editor-card">
                    <div className="automation-card-head">
                      <div>
                        <h4>Schedule</h4>
                        <p className="automation-card-subtitle">When and how often it runs.</p>
                      </div>
                    </div>
                    <div className="automation-field-group">
                      <span className="automation-field-label">Repeat</span>
                      <Dropdown ariaLabel="Automation schedule" value={schedule} onChange={value => setSchedule(value as Schedule)} options={schedules}/>
                    </div>
                    <div className="automation-time-row">
                      <div>
                        <label htmlFor="automation-time">{schedule === 'hourly' ? 'Minute past hour' : 'Time'}</label>
                        {schedule === 'hourly' ? (
                          <input id="automation-time" required type="number" min={0} max={59} value={Number(time.slice(3))} onChange={e => setTime(`09:${e.target.value.padStart(2, '0')}`)}/>
                        ) : (
                          <input id="automation-time" required type="time" value={time} onChange={e => setTime(e.target.value)}/>
                        )}
                      </div>
                      {schedule === 'weekly' && (
                        <div>
                          <span className="automation-field-label">Day</span>
                          <Dropdown ariaLabel="Automation weekday" value={String(day)} onChange={value => setDay(Number(value))} options={weekdays.map((label, i) => ({ value: String(i), label }))}/>
                        </div>
                      )}
                    </div>
                    <div className="automation-next">
                      <span className="automation-next-icon"><Clock size={15}/></span>
                      <div>
                        <span>Next run</span>
                        <strong>{next || 'Choose a time'}</strong>
                        <small>{timezone}</small>
                      </div>
                    </div>
                  </section>
                </aside>
              </div>

              {!canSave && <p className="automation-error">Open a project to create an automation.</p>}

              <footer className="automation-editor-footer">
                <span>{remote ? 'Runs on the remote box.' : 'Runs while this project is active.'}</span>
                <button type="button" className="automation-subtle" onClick={reset}>Cancel</button>
                <button className="automation-primary" type="submit" disabled={!canSave || !agentAvailable || (Boolean(model) && (modelsLoading || !modelAvailable))}>
                  {editing ? 'Save changes' : 'Create automation'}
                </button>
              </footer>
            </form>
          ) : tab === 'saved' ? (
            !automations.length ? (
              <div className="automation-empty">
                <div className="automation-empty-icon"><Clock size={28}/></div>
                <h3>A little less on your to-do list</h3>
                <p>Schedule reviews, daily summaries, or routine checks.<br/>Pick an agent, give it instructions, and choose when.</p>
                <button type="button" className="automation-primary" onClick={newAutomation}>+ Create your first automation</button>
                <div className="automation-templates">
                  <h4>Or start from a template</h4>
                  <div className="automation-template-grid">
                    {templates.map(t => (
                      <button key={t.id} type="button" className="automation-template" onClick={() => startFromTemplate(t)}>
                        <strong>{t.name}</strong>
                        <small>{t.blurb}</small>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="automation-list">
                {automations.map(a => {
                  const agentName = agents.find(p => p.command === a.agent)?.name ?? a.agent;
                  const projectName = a.root.split(/[\\/]/).pop() || a.root;
                  return (
                    <article className="automation-item" key={a.id}>
                      <div className="automation-item-head">
                        <div className="automation-item-icon">
                          <AgentBrandMark command={a.agent} name={agentName}/>
                        </div>
                        <div className="automation-item-meta">
                          <div className="automation-item-title">
                            <strong>{a.name}</strong>
                            <span className={`automation-chip ${a.enabled ? 'enabled' : ''}`}>{a.enabled ? 'Active' : 'Paused'}</span>
                          </div>
                          <p>{scheduleLabel(a)} <span>· {agentName}</span></p>
                          <small title={a.root}>
                            {a.enabled ? `Next ${new Date(a.nextRunAt).toLocaleString()}` : 'Schedule paused'} · {projectName}{a.runOn === 'box' ? ' · on the remote box' : ''}
                          </small>
                        </div>
                      </div>
                      <div className="automation-item-actions">
                        <button type="button" onClick={() => edit(a)}>Edit</button>
                        <button type="button" onClick={() => action(() => toggleAutomation(a.id))}>{a.enabled ? 'Pause' : 'Resume'}</button>
                        <button type="button" disabled={(a.runOn === 'box' ? !remote : !local) || a.projectId !== project?.id || a.root !== project?.root_path} onClick={() => action(() => runAutomation(a.id))}>Run now</button>
                        {pendingDelete === a.id ? (
                          <span className="automation-confirm-delete">
                            <span>Delete?</span>
                            <button type="button" className="automation-danger" onClick={() => action(() => { removeAutomation(a.id); setPendingDelete(null); })}>Delete</button>
                            <button type="button" className="automation-subtle" onClick={() => setPendingDelete(null)}>Keep</button>
                          </span>
                        ) : (
                          <button type="button" className="automation-delete" onClick={() => setPendingDelete(a.id)}>Delete</button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )
          ) : (
            <section className="automation-history">
              {remote && (
                <div className="automation-box-runs">
                  <h4>On the remote box</h4>
                  {boxError && <p className="automation-error">{boxError}</p>}
                  {!boxRuns.length && !boxError ? (
                    <p className="automation-helper">No runs on the box yet.</p>
                  ) : (
                    <div className="automation-run-list">
                      {boxRuns.map(run => (
                        <article key={run.id} className="automation-run">
                          <span className={`automation-run-dot ${run.status}`}/>
                          <div className="automation-run-body">
                            <div className="automation-run-title">
                              <strong>{run.name}</strong>
                              <span className={`automation-chip ${run.status}`}>{run.status}</span>
                            </div>
                            <p>{new Date(run.startedAt).toLocaleString()}</p>
                            {run.detail && <small>{run.detail}</small>}
                            {openLog?.id === run.id && <pre className="automation-log">{openLog.text}</pre>}
                          </div>
                          {run.log && <button type="button" onClick={() => void showLog(run)}>{openLog?.id === run.id ? 'Hide log' : 'View log'}</button>}
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {!runs.length ? (
                <div className="automation-empty">
                  <div className="automation-empty-icon"><Clock size={28}/></div>
                  <h3>Every run, in one place</h3>
                  <p>Results, approval requests, and run details<br/>will appear here once an automation starts.</p>
                </div>
              ) : (
                <div className="automation-run-list">
                  {runs.map(run => (
                    <article key={run.id} className="automation-run">
                      <span className={`automation-run-dot ${run.status}`}/>
                      <div className="automation-run-body">
                        <div className="automation-run-title">
                          <strong>{run.name}</strong>
                          <span className={`automation-chip ${run.status}`}>
                            {run.status === 'quiet' ? 'Went quiet' : run.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p>{new Date(run.startedAt).toLocaleString()}</p>
                        {run.detail && <small>{run.detail}</small>}
                      </div>
                      {run.sessionId !== undefined && (
                        <button type="button" onClick={() => { setActiveSession(run.sessionId!); requestRoomControl('focus', `agent:${run.sessionId}`); close(); }}>
                          Open session ↗
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        <div className="automation-bottom">
          <span className={`automation-local-dot${settings.enabled ? ' active' : ''}`}/>
          <span>{remote ? 'Remote & local schedules' : 'Local schedules'}</span>
          <details>
            <summary>How scheduling works</summary>
            <p>Spacron must stay open with the saved local project active. Times follow this computer's time zone ({timezone}). {settings.catchUpMinutes ? `Missed runs catch up once within ${settings.catchUpMinutes} minutes.` : 'Missed runs are skipped.'}{settings.enabled ? '' : ' Scheduling is paused in Settings.'} Agents retain their approval prompts.</p>
          </details>
        </div>
      </div>
    </div>
  );
}





