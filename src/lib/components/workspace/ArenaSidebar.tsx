import { arenaHistoryId } from '$lib/services/arena-project';
import ArenaDelete from './ArenaDelete';
import MachineGlyph from './MachineGlyph';
import { NoProjectGlyph } from './ProjectsScopePopover';
import { chatAge } from './chatRecency';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { machineLabel } from '$lib/services/chat-machine';
import { remoteConnections } from '$lib/stores/remoteWorkspace';
import './StandaloneChats.css';
import './ProjectListChats.css';
import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaOpen, closeBots } from '$lib/services/bots/bots';
import { structuredSessions } from '$lib/services/structured-chat/session-store';
import { arenaDraftId, arenaHistory, preloadArenaHistory, selectedArenaRun, type ArenaRun } from '$lib/stores/agentArena';

const ARENA_FOLDER = /[\\/](?:Spacron Arena|\.spacron[\\/]scratch[\\/]arena)$/i;

/** Who competed, by name: the run's own order would give away who is which before the reveal. */
function opponents(run: ArenaRun) {
  return run.competitors
    .map(({ command, name, model }, index) => ({
      command, name, index,
      label: model && run.competitors.some((other, i) => i !== index && other.command === command) ? `${name} ${model}` : name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export default function ArenaSidebar({ projects, activeId, names, icons }: {
  projects: ReadonlyMap<string, { id: string; root_path: string }>;
  activeId: string | null;
  names?: ReadonlyMap<string, { name: string }>;
  icons?: Record<string, string | null>;
}) {
  const open = useStore(arenaOpen);
  const selected = useStore(selectedArenaRun);
  const history = useStore(arenaHistory);
  const sessions = useStore(structuredSessions);
  const servers = useStore(remoteConnections);
  const [collapsed, setCollapsed] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Runs on a server are saved here, so they can be listed before connecting to it.
  useEffect(() => {
    for (const server of servers) void preloadArenaHistory(`remote:${server.id}`);
  }, [servers]);

  useEffect(() => {
    void arenaHistoryId().then(id => { if (id) void preloadArenaHistory(id); });
  }, []);

  useEffect(() => {
    for (const project of projects.values()) {
      if (project.id === activeId || ARENA_FOLDER.test(project.root_path)) {
        void preloadArenaHistory(project.id);
      }
    }
  }, [projects, activeId]);

  /** The project a run was for, or null when it ran in empty folders. */
  function projectOf(run: ArenaRun, chatProject?: string | null) {
    const id = run.project?.id ?? chatProject;
    if (!id) return null;
    const root = projects.get(id)?.root_path;
    if (!run.project && root && ARENA_FOLDER.test(root)) return null;
    const name = names?.get(id)?.name || run.project?.name || root?.split(/[\\/]/).filter(Boolean).pop();
    return name ? { id, name } : null;
  }

  function show() {
    closeBots();
    arenaOpen.set(true);
    setCollapsed(false);
  }

  return <section className="bots-sidebar" aria-label="Agent Arena" style={{ flex: '0 0 auto' }}>
    <div className="bots-sidebar-heading">
      <button
        type="button"
        className="bots-sidebar-toggle bots-sidebar-toggle-full"
        style={{ color: open ? 'var(--text-primary)' : undefined }}
        onClick={show}
        aria-pressed={open}
      >
        <span>Agent Arena</span>
        {history.length > 0 && <span className="sidebar-fold-count">{history.length}</span>}
      </button>
      <div className="bots-sidebar-heading-actions">
        <button
          type="button"
          aria-label="New Arena run"
          title="New Arena run"
          onClick={() => {
            selectedArenaRun.set(null);
            arenaDraftId.update(id => id + 1);
            show();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <button
          type="button"
          className="bots-sidebar-chevron-btn"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand Arena history' : 'Collapse Arena history'}
          title={collapsed ? 'Expand Arena history' : 'Collapse Arena history'}
          onClick={() => setCollapsed(!collapsed)}
        >
          <svg className={collapsed ? '' : 'expanded'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
      </div>
    </div>
    {!collapsed && history.length > 0 && <div className="project-list-chats">{history.map(run => {
      const active = open && selected === run.id;
      const chats = run.competitors.flatMap(a => (a.chatId && sessions[a.chatId]) || []);
      const busy = chats.some(chat => chat.lifecycle === 'working');
      const project = projectOf(run, chats[0]?.projectId);
      const machine = chats[0] ? machineLabel(chats[0], servers) : null;
      const agents = opponents(run);
      const versus = agents.map(agent => agent.label).join(' vs ');
      const updated = Math.max(run.createdAt, ...chats.map(chat => chat.updatedAt || 0));
      return <div key={run.id} className={`standalone-chat-row chat-card-row arena-card${active ? ' active' : ''}`}>
        <button type="button" className="standalone-chat-select chat-card-select"
          aria-current={active || undefined}
          title={[run.task, versus, new Date(run.createdAt).toLocaleString()].join('\n')}
          onClick={() => { selectedArenaRun.set(run.id); show(); }}>
          <div className="chat-card-meta-top">
            <span className="chat-card-project-wrap">
              <span className={`chat-card-project-glyph${project ? '' : ' is-no-project'}`} aria-hidden="true">
                {project ? <ProjectIconBadge icon={icons?.[project.id] ?? null} size={14} /> : <NoProjectGlyph size={14} />}
              </span>
              <span className="chat-card-project-name">{project?.name ?? 'No Project'}</span>
            </span>
            <span className="chat-card-right-slot">
              {busy ? <span className="project-list-chat-status working">
                <span className="standalone-chat-working" aria-hidden="true" />Working
              </span> : <time title={new Date(updated).toLocaleString()}>{chatAge(updated, now)}</time>}
            </span>
          </div>
          <div className="chat-card-title-row">
            <span className="chat-card-title">{run.matchName ?? run.task}</span>
            <span className="arena-card-agents" aria-hidden="true">
              {agents.map(agent => <span key={agent.index} className="chat-card-agent-badge" data-agent={agent.command}>
                <AgentBrandMark command={agent.command} name={agent.name} className="chat-card-agent-icon" />
              </span>)}
            </span>
          </div>
          <div className="chat-card-meta-bottom">
            {machine && <span className="chat-card-machine" title={`Runs on ${machine.name}`}>
              <MachineGlyph remote={machine.remote} size={11} />
              <span>{machine.name}</span>
            </span>}
            <span className="chat-card-agent-label">{versus}</span>
          </div>
        </button>
        <ArenaDelete run={run} />
      </div>;
    })}</div>}
  </section>;
}
