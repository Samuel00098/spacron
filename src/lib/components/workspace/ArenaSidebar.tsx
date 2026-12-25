import { arenaHistoryId } from '$lib/services/arena-project';
import { ArenaDeleteConfirm } from './ArenaDelete';
import ChatRowMenu from './ChatRowMenu';
import { ThreadTitleInput } from './ThreadTitle';
import MachineGlyph from './MachineGlyph';
import { NoProjectGlyph } from './ProjectsScopePopover';
import { chatAge } from './chatRecency';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { machineLabel } from '$lib/services/chat-machine';
import { remoteConnections } from '$lib/stores/remoteWorkspace';
import './StandaloneChats.css';
import './ProjectListChats.css';
import './ArenaSidebar.css';
import { useEffect, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { hoverCardPlace } from './hoverCardPlace';
import { serverProjectId, serverProjects } from '$lib/stores/serverProjects';
import { showToast } from '$lib/stores/notification';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import { useStore } from '$lib/react/useStore';
import { arenaOpen, closeBots } from '$lib/services/bots/bots';
import { structuredSessions } from '$lib/services/structured-chat/session-store';
import { arenaDraftId, arenaHistory, inArenaFolders, preloadArenaHistory, renameArenaRun, selectedArenaRun, type ArenaRun } from '$lib/stores/agentArena';

const ARENA_FOLDER = /[\\/](?:Spacron Arena|\.spacron[\\/]scratch[\\/]arena)$/i;

const MENU_ICONS = {
  open: <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />,
  rename: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4V4h11v1" /></>,
  delete: <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15" />,
};

function HoverGlyph({ d }: { d: string }) {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

/** Who competed, by name: the run's own order would give away who is which before the reveal. */
function opponents(run: ArenaRun) {
  return run.competitors
    .map(({ command, name, model, effort }, index) => ({
      command, name, index,
      detail: [name, model, effort !== 'default' && effort].filter(Boolean).join(' · '),
      label: model && run.competitors.some((other, i) => i !== index && other.command === command) ? `${name} ${model}` : name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.detail.localeCompare(b.detail));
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
  const serverFolders = useStore(serverProjects);
  const [hovered, setHovered] = useState<({ id: string } & ReturnType<typeof hoverCardPlace>) | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<{ id: string; at: { x: number; y: number }; row: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Runs on a server are saved here, so they can be listed before connecting to it.
  useEffect(() => {
    for (const server of servers) void preloadArenaHistory(`remote:${server.id}`);
    for (const project of serverFolders) void preloadArenaHistory(serverProjectId(project.connId, project.root));
  }, [servers, serverFolders]);

  useEffect(() => {
    if (!hovered) return;
    const clear = () => setHovered(null);
    window.addEventListener('scroll', clear, true);
    return () => window.removeEventListener('scroll', clear, true);
  }, [hovered]);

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
    if (!id || (!run.project && inArenaFolders(run))) return null;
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

  function openRun(run: ArenaRun) {
    setHovered(null);
    selectedArenaRun.set(run.id);
    show();
  }

  function openMenu(event: MouseEvent<HTMLElement>, id: string) {
    const row = event.currentTarget;
    // The menu and dialog are children in React only, and a field keeps its own menu.
    if (!row.contains(event.target as Node) || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = row.getBoundingClientRect();
    // The menu key gives no useful point, so the menu opens on the row.
    const at = event.clientX || event.clientY
      ? { x: event.clientX, y: event.clientY }
      : { x: rect.left + 16, y: rect.top + 16 };
    setMenu({ id, at, row });
  }

  const arenaExpanded = !collapsed && history.length > 0;
  return <section className={`bots-sidebar arena-sidebar${arenaExpanded ? ' is-open' : ''}`} aria-label="Agent Arena">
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
    {arenaExpanded && <div className="project-list-chats arena-sidebar-list">{history.map(run => {
      const active = open && selected === run.id;
      const chats = run.competitors.flatMap(a => (a.chatId && sessions[a.chatId]) || []);
      const busy = chats.some(chat => chat.lifecycle === 'working');
      const project = projectOf(run, chats[0]?.projectId);
      const machine = chats[0] ? machineLabel(chats[0], servers) : null;
      const agents = opponents(run);
      const versus = agents.map(agent => agent.label).join(' vs ');
      const updated = Math.max(run.createdAt, ...chats.map(chat => chat.updatedAt || 0));
      const title = run.matchName ?? run.task;
      const editing = renaming === run.id;
      const body = <>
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
            {editing
              ? <ThreadTitleInput recordId={run.id} title={title} onDone={() => setRenaming(null)}
                  onSave={name => void renameArenaRun(run, name).catch(error => showToast(`Could not rename the run. ${String(error)}`, 'error'))} />
              : <span className="chat-card-title">{title}</span>}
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
      </>;
      return <div key={run.id}
        className={`standalone-chat-row chat-card-row arena-card${active ? ' active' : ''}${menu?.id === run.id ? ' menu-open' : ''}${editing ? ' is-renaming' : ''}`}
        onMouseEnter={event => setHovered({ id: run.id, ...hoverCardPlace(event.currentTarget) })}
        onMouseLeave={() => setHovered(null)}
        onContextMenu={event => openMenu(event, run.id)}>
        {editing ? (
          // A field cannot sit in a button, so the card is a plain box until the title is saved.
          <div className="standalone-chat-select chat-card-select">{body}</div>
        ) : <button type="button" className="standalone-chat-select chat-card-select"
          aria-current={active || undefined}
          onClick={() => openRun(run)}
          onKeyDown={event => { if (event.key === 'F2') setRenaming(run.id); }}>
          {body}
        </button>}
        {menu?.id === run.id && <ChatRowMenu
          key={`${menu.at.x}:${menu.at.y}`}
          title={title}
          at={menu.at}
          returnFocus={menu.row.querySelector<HTMLElement>('.standalone-chat-select')}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Open', icon: MENU_ICONS.open, onSelect: () => openRun(run) },
            { label: 'Rename', icon: MENU_ICONS.rename, onSelect: () => setRenaming(run.id) },
            { label: 'Copy task', icon: MENU_ICONS.copy, onSelect: () => void copyTextToClipboard(run.task)
              .then(() => showToast('Task copied', 'success'), () => showToast('Could not copy the task', 'error')) },
            { label: 'Delete…', icon: MENU_ICONS.delete, danger: true, separated: true, onSelect: () => setDeleting(run.id) },
          ]}
        />}
        {/* A card with its own menu or question open does not need the details over it. */}
        {hovered?.id === run.id && ![menu?.id, renaming, deleting].includes(run.id) && createPortal(
          <div className="chat-slim-hover-card" role="tooltip" style={{ left: hovered.left, top: hovered.top, bottom: hovered.bottom }}>
            <div className="chat-slim-hover-title">{title}</div>
            {run.task !== title && <div className="arena-hover-task">{run.task}</div>}
            <div className="chat-slim-hover-meta">
              <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon">
                  {project ? <ProjectIconBadge icon={icons?.[project.id] ?? null} size={14} /> : <NoProjectGlyph size={14} />}
                </span>
                <span>{project?.name ?? 'No Project'}</span>
              </div>
              {agents.map(agent => <div key={agent.index} className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon"><AgentBrandMark command={agent.command} name={agent.name} /></span>
                <span>{agent.detail}</span>
              </div>)}
              <div className="chat-slim-hover-divider" />
              {machine && <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon"><MachineGlyph remote={machine.remote} size={13} /></span>
                <span>{machine.name}</span>
              </div>}
              <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon"><HoverGlyph d="M3 6h6l2 2h10v11H3z" /></span>
                <span>{run.competitors.some(c => c.branch) ? 'Separate Git worktrees' : 'Separate Arena folders'}</span>
              </div>
              <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon"><HoverGlyph d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2" /></span>
                <span>{busy ? 'Working now' : `Updated ${chatAge(updated, now)}`}</span>
              </div>
            </div>
          </div>,
          document.body,
        )}
        {deleting === run.id && <ArenaDeleteConfirm run={run} onClose={() => setDeleting(null)} />}
      </div>;
    })}</div>}
  </section>;
}
