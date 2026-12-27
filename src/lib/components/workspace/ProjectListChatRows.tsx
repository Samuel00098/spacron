import { useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent as ReactUIEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  chatAge,
  formatSnoozeUntil,
  partitionSidebarChats,
  snoozeWakeLabel,
} from './chatRecency';
import ChatRowMenu, { type ChatRowMenuItem } from './ChatRowMenu';
import ChatSnoozeMenu from './ChatSnoozeMenu';
import MoveChatPicker from './MoveChatPicker';
import MoveToServerPicker from './MoveToServerPicker';
import { machineMoveFor, moveChatBack } from '$lib/services/move-chat-machine';
import { ThreadTitleInput } from './ThreadTitle';
import { mergeChatWorktree, unmergedChatWorktree, useChatWorkspace, type ChatWorktree } from './chatWorkspace';
import { NO_PROJECT_SCOPE, NoProjectGlyph } from './ProjectsScopePopover';
import PinIcon from '$lib/components/shared/PinIcon';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import MachineGlyph from './MachineGlyph';
import { showToast } from '$lib/stores/notification';
import { chatAutoSettleEnabled, chatAutoSettleMs, settledPageSize } from '$lib/stores/chatViewSettings';
import {
  closeProjectListChat,
  projectListChat,
  selectedStandaloneChatId,
  showStandaloneStructuredChat,
  standaloneChatOpen,
  newStandaloneStructuredChat, startStandaloneStructuredChat,
} from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { allProjectSessions, getAgentDisplayName } from '$lib/stores/terminal';
import { projects } from '$lib/stores/workspace';
import { remoteConnections } from '$lib/stores/remoteWorkspace';
import { machineLabel } from '$lib/services/chat-machine';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import { terminalThreadSessions } from '$lib/services/structured-chat/terminal-threads';
import {
  archiveStructuredRecord,
  dismissAwaitingAnswer,
  findPaneForRecord,
  listStandaloneStructuredRecords,
  type StructuredSessionRecord,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import {
  busyChatsInFolder,
  listChatRowStatus,
  prefetchStandaloneChat,
  removeStandaloneStructuredChat,
  type ListChatRowStatus,
} from '$lib/services/structured-chat/standalone-structured';
import { usageContinueAt } from '$lib/services/structured-chat/usage-continue';
import { clearStructuredChatUnread, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import { arenaOpen, botsOpen } from '$lib/services/bots/bots';
import { useStore } from '$lib/react/useStore';
import { hoverCardPlace } from './hoverCardPlace';
import './StandaloneChats.css';
import { chatFindRequest } from '$lib/stores/projectListChatOpen';
import './ProjectListChats.css';


export interface ChatRowsProps {
  searching: boolean;
  records: StructuredSessionRecord[];
  labels: Record<string, string>;
  projectIcons?: Record<string, string | null>;
  groupByProject?: boolean;
  onOpenProject: (projectId: string, recordId: string) => void;
  onCreateProjectChat?: (projectId: string) => void;
  hideChat: (recordId: string) => void;
  /** Search results: the matching text to show under each chat. */
  snippets?: Record<string, string | null>;
  /** What was searched for, so a result opens at its matching text. */
  searchText?: string;
  worktreeByRecordId: Record<string, string>;
}

interface PreparedRow {
  record: StructuredSessionRecord;
  title: string;
  active: boolean;
  status: ListChatRowStatus | null;
  statusKind: ListChatRowStatus['kind'] | null;
  turnSince: number | null;
}

/** Drawn in the hover buttons and in the right-click menu alike. */
const ICONS = {
  rename: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  pin: <path d="m9 3 6 0-1 6 4 4v2H6v-2l4-4zM12 15v7" />,
  snooze: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  settle: <polyline points="20 6 9 17 4 12" />,
  restore: <><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></>,
  move: <path d="M3 7h6l2 2h10v10H3zM12 14h6M15 11l3 3-3 3" />,
  hide: (
    <>
      <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </>
  ),
  archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" /></>,
  delete: <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15" />,
};

function ActionIcon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

function BranchGlyph() {
  return (
    <span className="chat-slim-hover-icon" aria-hidden="true">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="18" cy="18" r="2.5" />
        <path d="M6 8.5V19" />
        <path d="M6 12c0 3.5 3.5 6 9.5 6" />
      </svg>
    </span>
  );
}

function HandoffGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3l4 4-4 4" />
      <path d="M20 7H4" />
      <path d="M8 21l-4-4 4-4" />
      <path d="M4 17h16" />
    </svg>
  );
}

function HoverWorkspace({ projectId, projectRoot, cwd }: { projectId: string; projectRoot: string; cwd: string }) {
  const { inWorktree, branch } = useChatWorkspace(projectId, projectRoot, cwd);
  const place = inWorktree ? `Worktree · ${cwd.split(/[\\/]/).filter(Boolean).pop()}` : 'Main checkout';
  return (
    <>
      <div className="chat-slim-hover-row">
        <span className="chat-slim-hover-icon" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h6l2 2h10v11H3z" />
          </svg>
        </span>
        <span>{place}</span>
      </div>
      {branch && (
        <div className="chat-slim-hover-row">
          <BranchGlyph />
          <span>{branch}</span>
        </div>
      )}
    </>
  );
}

type HoveredRow = {
  recordId: string;
  mode: 'active' | 'snoozed' | 'settled';
  left: number;
  top?: number;
  bottom?: number;
};
type SetHoveredRow = React.Dispatch<React.SetStateAction<HoveredRow | null>>;

/** Holds which row's details card is open, so opening one redraws the card and not every row. */
function HoverCardSlot({ setterRef, render }: {
  setterRef: React.RefObject<SetHoveredRow>;
  render: (hovered: HoveredRow) => React.ReactNode;
}) {
  const [hovered, setHovered] = useState<HoveredRow | null>(null);
  useLayoutEffect(() => { setterRef.current = setHovered; }, [setterRef]);
  useEffect(() => {
    if (!hovered) return;
    const clear = () => setHovered(null);
    window.addEventListener('scroll', clear, true);
    return () => window.removeEventListener('scroll', clear, true);
  }, [hovered]);
  return hovered ? render(hovered) : null;
}

/** How long the list must be still before a row's details card may open. */
const SCROLL_IDLE_MS = 140;

export default function ProjectListChatRows({
  searching,
  records,
  labels,
  projectIcons = {},
  groupByProject = false,
  onOpenProject,
  onCreateProjectChat,
  hideChat,
  worktreeByRecordId,
  snippets,
  searchText = '',
}: ChatRowsProps) {
  const [now, setNow] = useState(Date.now);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const pageSize = useStore(settledPageSize);
  const [settledPages, setSettledPages] = useState(1);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [snoozeMenu, setSnoozeMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [rowMenu, setRowMenu] = useState<{ id: string; at: { x: number; y: number }; row: HTMLElement } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [settling, setSettling] = useState<{ id: string; tree: ChatWorktree; merging: boolean } | null>(null);
  const allProjects = useStore(projects);
  const servers = useStore(remoteConnections);
  const setHoverRef = useRef<SetHoveredRow>(() => {});
  const setHoveredSlim: SetHoveredRow = (next) => setHoverRef.current(next);

  // Rows sliding under a still mouse must not open their cards: each one looks up
  // git, which leaves blank gaps in a fast scroll. The row the mouse ends up on opens its
  // card once the list stops.
  const pointerRow = useRef<{ el: HTMLElement; recordId: string; mode: 'active' | 'snoozed' | 'settled' } | null>(null);
  const scrollIdle = useRef<number | null>(null);
  // Resting on a row reads its chat, so a click shows it with nothing to load.
  const prefetchTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(prefetchTimer.current), []);
  const scrollingList = useRef<HTMLElement | null>(null);
  useEffect(() => () => {
    if (scrollIdle.current !== null) window.clearTimeout(scrollIdle.current);
    scrollIdle.current = null;
    pointerRow.current = null;
  }, []);

  const autoSettleOn = useStore(chatAutoSettleEnabled);
  const autoSettleIdleMs = useStore(chatAutoSettleMs);
  const effectiveAutoSettleMs = autoSettleOn ? autoSettleIdleMs : null;

  useEffect(() => {
    const tickMs = effectiveAutoSettleMs && effectiveAutoSettleMs < 5 * 60_000
      ? Math.max(10_000, Math.floor(effectiveAutoSettleMs / 2))
      : 60_000;
    const timer = window.setInterval(() => setNow(Date.now()), tickMs);
    return () => window.clearInterval(timer);
  }, [effectiveAutoSettleMs]);

  const selectedId = useStore(selectedStandaloneChatId);
  const standaloneOpen = useStore(standaloneChatOpen);
  const open = useStore(projectListChat);
  const isBotsOpen = useStore(botsOpen);
  const isArenaOpen = useStore(arenaOpen);
  const coveredByBots = isBotsOpen || isArenaOpen;
  const turns = useStore(agentTurnStates);
  const unread = useStore(structuredChatUnread);
  const continueAt = useStore(usageContinueAt);
  const liveTerminalThreads = useStore(terminalThreadSessions);
  const everyTerminalSession = useStore(allProjectSessions);

  const activeRecordId = !coveredByBots
    ? (standaloneOpen ? selectedId : open?.recordId ?? null)
    : null;
  const prevActiveRecordRef = useRef<string | null>(activeRecordId);
  useEffect(() => {
    const prevId = prevActiveRecordRef.current;
    prevActiveRecordRef.current = activeRecordId;
    if (prevId && prevId !== activeRecordId) {
      const prevRecord = records.find((entry) => entry.id === prevId);
      if (prevRecord?.lastCompletedAt) {
        updateStandaloneStructuredRecord(prevId, { lastCompletedAt: null });
      }
      const prevPane = findPaneForRecord(prevId);
      if (prevPane !== null && unread[prevPane]) clearStructuredChatUnread(prevPane);
    }
  }, [activeRecordId, records, unread]);

  const runningSinceRef = useRef<Map<string, number>>(new Map());
  const preparedRows = useMemo<PreparedRow[]>(() => {
    const runningMap = runningSinceRef.current;
    return records.map((record) => {
      const title = record.title?.trim() || 'New thread';
      const active = !coveredByBots && (
        record.standalone
          ? standaloneOpen && selectedId === record.id
          : !standaloneOpen && open?.recordId === record.id
      );
      const isTerminal = record.view === 'terminal';
      const terminalPtyId = isTerminal ? liveTerminalThreads[record.id] ?? null : null;
      const terminalSession = terminalPtyId !== null
        ? everyTerminalSession.find((s) => s.id === terminalPtyId) ?? null
        : null;
      const terminalAlive = terminalPtyId !== null && Boolean(terminalSession?.isRunning);
      const paneId = isTerminal ? (terminalAlive ? terminalPtyId : null) : findPaneForRecord(record.id);
      const turn = paneId !== null ? turns[paneId] : undefined;
      const terminalPhase = terminalAlive && terminalPtyId !== null
        ? turn?.phase ?? null
        : null;
      const status = listChatRowStatus({
        lifecycle: isTerminal ? (record.lifecycle === 'failed' ? 'failed' : 'ready') : record.lifecycle,
        bound: paneId !== null,
        phase: isTerminal ? terminalPhase : (turn?.phase ?? null),
        unread: Boolean(record.lastCompletedAt) || (!isTerminal && paneId !== null && !active && Boolean(unread[paneId])),
        awaitingAnswer: !isTerminal && record.awaitingAnswer === true,
        continueAt: continueAt[record.id] ?? null,
      });
      const statusKind = status?.kind ?? null;
      const isRunning = statusKind === 'working' || statusKind === 'needs-input';
      let turnSince: number | null = null;
      if (isRunning) {
        const locked = runningMap.get(record.id);
        if (locked !== undefined) {
          turnSince = locked;
        } else {
          const activeTurnSince = turn && (turn.phase === 'working' || turn.phase === 'blocked' || turn.phase === 'quiet')
            ? turn.since
            : null;
          // A question from before a restart has waited since its turn ended.
          turnSince = activeTurnSince ?? (statusKind === 'needs-input' ? record.updatedAt : Date.now());
          runningMap.set(record.id, turnSince);
        }
      } else {
        turnSince = turn?.since ?? null;
      }
      return {
        record,
        title,
        active,
        status,
        statusKind,
        turnSince,
      };
    });
  }, [records, coveredByBots, standaloneOpen, selectedId, open?.recordId, turns, unread, continueAt, liveTerminalThreads, everyTerminalSession]);

  const { running, pinned, active: activeRows, snoozed, settled } = useMemo(
    () => partitionSidebarChats(preparedRows, now, searching, effectiveAutoSettleMs),
    [preparedRows, now, searching, effectiveAutoSettleMs],
  );

  useEffect(() => {
    const activeIds = new Set(running.map((row) => row.record.id));
    for (const id of runningSinceRef.current.keys()) {
      if (!activeIds.has(id)) runningSinceRef.current.delete(id);
    }
  }, [running]);

  const groupedActive = useMemo(() => {
    if (!groupByProject || searching) return null;
    const groups = new Map<string, { key: string; projectId: string | null; name: string; icon: string | null; rows: PreparedRow[] }>();
    for (const row of activeRows) {
      const key = row.record.standalone || !row.record.projectId ? NO_PROJECT_SCOPE : row.record.projectId;
      let group = groups.get(key);
      if (!group) {
        const pid = key === NO_PROJECT_SCOPE ? null : key;
        group = {
          key,
          projectId: pid,
          name: labels[row.record.id] || 'No Project',
          icon: pid ? projectIcons[pid] ?? null : null,
          rows: [],
        };
        groups.set(key, group);
      }
      group.rows.push(row);
    }
    return Array.from(groups.values());
  }, [groupByProject, searching, activeRows, labels, projectIcons]);

  if (!records.length) return null;

  function leave(recordId: string) {
    if (open?.recordId !== recordId) return;
    void openNextProjectChat(open.projectId, recordId, records.find((r) => r.id === recordId)?.cwd ?? '').catch(() => closeProjectListChat());
  }

  function openRow(record: StructuredSessionRecord, fromSettled = false) {
    chatFindRequest.set(searching && searchText && snippets?.[record.id] ? { recordId: record.id, query: searchText } : null);
    const lastVisitedAt = Date.now();
    // Selection disables the idle rule. Remember the bucket before opening the thread.
    updateStandaloneStructuredRecord(record.id, {
      lastVisitedAt,
      ...(fromSettled && !record.settledAt ? { settledAt: lastVisitedAt } : {}),
    });
    if (record.standalone) {
      showStandaloneStructuredChat(record.id);
    } else if (record.projectId) {
      onOpenProject(record.projectId, record.id);
    }
  }

  function toggleFolder(key: string) {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderProjectGlyph(record: StructuredSessionRecord, size = 13) {
    if (record.standalone || !record.projectId) {
      return (
        <span className="chat-card-project-glyph is-no-project" aria-hidden="true">
          <NoProjectGlyph size={size} />
        </span>
      );
    }
    return (
      <span className="chat-card-project-glyph" aria-hidden="true">
        <ProjectIconBadge icon={projectIcons[record.projectId] ?? null} size={size} />
      </span>
    );
  }

  function settle(recordId: string) {
    setSettling(null);
    // The row moves to Settled without the mouse ever leaving it.
    setHoveredSlim((cur) => (cur?.recordId === recordId ? null : cur));
    dismissAwaitingAnswer(recordId);
    updateStandaloneStructuredRecord(recordId, { settledAt: Date.now(), snoozedUntil: null, lastCompletedAt: null });
  }

  /** Settle, asking first when the chat's worktree holds work not merged yet. */
  async function requestSettle(record: StructuredSessionRecord) {
    const root = record.projectId && !record.standalone ? allProjects.get(record.projectId)?.root_path : null;
    if (root && record.projectId && busyChatsInFolder(record.id).length === 0) {
      // Settling never touches the worktree, so a failed check does not block it.
      const tree = await unmergedChatWorktree(record.projectId, root, record.cwd).catch(() => null);
      if (tree) {
        setSettling({ id: record.id, tree, merging: false });
        return;
      }
    }
    settle(record.id);
  }

  function renderSettleConfirm(record: StructuredSessionRecord, working: boolean) {
    if (settling?.id !== record.id) return null;
    const { tree, merging } = settling;
    return createPortal(
      <ConfirmDialog
        title={`Merge ${tree.branch} into ${tree.target}?`}
        body={`It has changes ${tree.target} does not have yet. Uncommitted changes are committed to its branch first.`}
        confirmLabel={merging ? 'Merging…' : 'Merge and settle'}
        confirmDisabled={merging || working || busyChatsInFolder(record.id).length > 0}
        alternative={{ label: 'Just settle', disabled: merging, onSelect: () => settle(record.id) }}
        onCancel={() => { if (!merging) setSettling(null); }}
        onConfirm={() => {
          setSettling({ id: record.id, tree, merging: true });
          // A merge that failed leaves the chat active, so it can be fixed there.
          void mergeChatWorktree(tree).then((merged) => {
            if (merged) settle(record.id);
            else setSettling(null);
          });
        }}
      />,
      document.body,
    );
  }

  function renderDeleteConfirm({ record, title, active }: PreparedRow, working: boolean) {
    if (deleting !== record.id) return null;
    const wtName = worktreeByRecordId[record.id];
    return createPortal(
      <ConfirmDialog
        danger
        title="Delete this chat?"
        // A chat never takes its worktree with it: its changes may not be brought in yet.
        body={`“${title}” will be deleted.${wtName ? ` Worktree ${wtName} is kept.` : ''}`}
        confirmLabel="Delete"
        confirmDisabled={working && record.view !== 'terminal'}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          setDeleting(null);
          // Takes the chat out of the list right away, before the next one opens.
          void removeStandaloneStructuredChat(record.id).catch((error) => showToast(`Could not delete the chat. ${String(error)}`, 'error'));
          if (!record.standalone) leave(record.id);
          else if (active) {
            const next = listStandaloneStructuredRecords()[0];
            if (next) showStandaloneStructuredChat(next.id);
            else startStandaloneStructuredChat();
          }
        }}
      />,
      document.body,
    );
  }

  /** Closes whatever a row has open, before something else opens on it. */
  function closeRowPanels() {
    setHoveredSlim(null);
    setRowMenu(null);
    setSnoozeMenu(null);
    setDeleting(null);
  }

  function startRename(recordId: string) {
    closeRowPanels();
    setRenaming(recordId);
  }

  /** The title, or the field it turns into while it is renamed. The rest of the row stays put. */
  function renderTitle({ record, title }: PreparedRow, className: string) {
    return renaming === record.id
      ? <ThreadTitleInput recordId={record.id} title={title} onDone={() => setRenaming(null)} />
      : <span className={className}>{title}</span>;
  }

  function openRowMenu(event: React.MouseEvent<HTMLElement>, recordId: string) {
    const row = event.currentTarget;
    // The row's own popups sit in it as well, and a field keeps its own menu.
    if (!row.contains(event.target as Node) || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    closeRowPanels();
    const rect = row.getBoundingClientRect();
    // The menu key gives no useful point, so the menu opens on the row.
    const at = event.clientX || event.clientY
      ? { x: event.clientX, y: event.clientY }
      : { x: rect.left + 16, y: rect.top + 16 };
    setRowMenu({ id: recordId, at, row });
  }

  /** Pinning also brings back a chat that was put away, as a search can show one. */
  function togglePin(record: StructuredSessionRecord) {
    updateStandaloneStructuredRecord(record.id, record.pinned ? { pinned: false } : { pinned: true, settledAt: null, snoozedUntil: null });
  }

  function restore(recordId: string) {
    setHoveredSlim(null);
    updateStandaloneStructuredRecord(recordId, { settledAt: null, snoozedUntil: null });
  }

  function hide(record: StructuredSessionRecord) {
    if (!record.standalone) leave(record.id);
    hideChat(record.id);
  }

  function archive(record: StructuredSessionRecord, active: boolean) {
    if (!archiveStructuredRecord(record.id, true)) return;
    if (!record.standalone) {
      leave(record.id);
    } else if (active) {
      const next = listStandaloneStructuredRecords()[0];
      if (next) showStandaloneStructuredChat(next.id);
      else startStandaloneStructuredChat();
    }
  }

  function renderRowMenu({ record, title, active, status }: PreparedRow, mode: 'active' | 'snoozed' | 'settled') {
    if (rowMenu?.id !== record.id) return null;
    const { row, at } = rowMenu;
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    const canPutAway = mode !== 'active' || !working;
    const items: ChatRowMenuItem[] = [
      { label: 'Rename', icon: ICONS.rename, onSelect: () => startRename(record.id) },
    ];
    if (mode === 'active') {
      items.push({
        label: record.pinned ? 'Unpin' : 'Pin',
        icon: ICONS.pin,
        onSelect: () => togglePin(record),
      });
    } else {
      items.push({ label: mode === 'snoozed' ? 'Wake now' : 'Return to active', icon: ICONS.restore, onSelect: () => restore(record.id) });
    }
    if (canPutAway) {
      items.push({
        label: 'Snooze…',
        icon: ICONS.snooze,
        onSelect: () => setSnoozeMenu({
          id: record.id,
          anchor: row.querySelector<HTMLElement>('.chat-snooze-trigger') ?? row.querySelector<HTMLElement>('.standalone-chat-select') ?? row,
        }),
      });
      if (mode !== 'settled') {
        items.push({ label: 'Mark settled', icon: ICONS.settle, onSelect: () => void requestSettle(record) });
      }
    }
    items.push(
      {
        label: 'Move to a project',
        icon: ICONS.move,
        disabled: working,
        separated: true,
        submenu: (
          <MoveChatPicker
            recordId={record.id}
            currentProjectId={record.standalone ? null : record.projectId}
            onClose={() => setRowMenu(null)}
            onMoved={() => {
              if (!record.standalone) return;
              const next = listStandaloneStructuredRecords()[0];
              selectedStandaloneChatId.set(next?.id ?? null);
            }}
          />
        ),
      },
    );
    const machineMove = machineMoveFor(record);
    if (machineMove === 'to-server' && servers.length) {
      items.push({
        label: 'Move to a server',
        icon: ICONS.move,
        disabled: working,
        submenu: <MoveToServerPicker recordId={record.id} onClose={() => setRowMenu(null)} />,
      });
    } else if (machineMove === 'back') {
      items.push({
        label: 'Move back to this computer',
        icon: ICONS.move,
        disabled: working,
        onSelect: () => void moveChatBack(record.id),
      });
    }
    items.push(
      { label: 'Hide', icon: ICONS.hide, onSelect: () => hide(record) },
      { label: 'Archive', icon: ICONS.archive, disabled: working, onSelect: () => archive(record, active) },
      {
        label: 'Delete…',
        icon: ICONS.delete,
        danger: true,
        separated: true,
        disabled: working && record.view !== 'terminal',
        onSelect: () => setDeleting(record.id),
      },
    );
    return (
      <ChatRowMenu
        key={`${at.x}:${at.y}`}
        title={title}
        at={at}
        returnFocus={row.querySelector<HTMLElement>('.standalone-chat-select')}
        items={items}
        onClose={() => setRowMenu(null)}
      />
    );
  }

  /** What a row's buttons and menu open. All of it floats, so the list never shifts. */
  function renderRowPanels(row: PreparedRow, mode: 'active' | 'snoozed' | 'settled') {
    const { record, title, status } = row;
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    return (
      <>
        {renderRowMenu(row, mode)}
        {snoozeMenu?.id === record.id && (
          <ChatSnoozeMenu
            anchor={snoozeMenu.anchor}
            title={title}
            onPick={(until) => {
              updateStandaloneStructuredRecord(record.id, { snoozedUntil: until, settledAt: null });
              setNow(Date.now());
              setSnoozeMenu(null);
            }}
            onClose={() => setSnoozeMenu(null)}
          />
        )}
        {renderSettleConfirm(record, working)}
        {renderDeleteConfirm(row, working)}
      </>
    );
  }

  function renderCardRow(row: PreparedRow, hideProjectHeader = false) {
    const { record, title, active, status } = row;
    const editing = renaming === record.id;
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    const preset = record.preset ?? commandForStructuredAgent(record.provider);
    const agent = getAgentDisplayName(preset) ?? record.provider;
    const previous = (record.previousAgentCommands ?? []).filter(command => command !== preset);
    const badge = (
      <span className={`chat-card-agent-badge${record.view === 'terminal' ? ' is-terminal' : ''}`}>
        {[...previous].reverse().concat(preset).map(command => (
          <span key={command} className="chat-card-agent-layer" data-agent={command}>
            <AgentBrandMark command={command} name={command === preset ? agent : getAgentDisplayName(command) ?? command} className="chat-card-agent-icon" />
          </span>
        ))}
        {record.view === 'terminal' && (
          <span className="chat-card-terminal-tag" title="Terminal thread" aria-label="Terminal">&gt;_</span>
        )}
      </span>
    );
    const wtName = worktreeByRecordId[record.id];
    const machine = machineLabel(record, servers);
    const projectLabel = labels[record.id] || 'No Project';
    const showSnoozeMenu = snoozeMenu?.id === record.id;
    const menuOpen = showSnoozeMenu || rowMenu?.id === record.id;
    const body = (
      <>
        {!hideProjectHeader && (
          <div className="chat-card-meta-top">
            <span className="chat-card-project-wrap">
              {renderProjectGlyph(record, 14)}
              {record.pinned && <PinIcon variant="mark" size={12} label="Pinned" />}
              <span className="chat-card-project-name">{projectLabel}</span>
            </span>
            <span className="chat-card-right-slot">
              {status ? (
                <span className={`project-list-chat-status ${status.kind}`}>
                  {status.kind === 'working' && <span className="standalone-chat-working" aria-hidden="true" />}
                  {status.kind === 'unread' && (
                    <svg className="chat-status-done-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm4.3 7.7-4.8 5a1 1 0 0 1-1.44 0l-2.36-2.4a1 1 0 1 1 1.44-1.4l1.64 1.68 4.08-4.26a1 1 0 1 1 1.44 1.38Z" />
                    </svg>
                  )}
                  {statusLabel(status)}
                </span>
              ) : (
                <time title={new Date(record.updatedAt).toLocaleString()}>{chatAge(record.updatedAt, now)}</time>
              )}
            </span>
          </div>
        )}

        <div className="chat-card-title-row">
          {renderTitle(row, 'chat-card-title')}
          {hideProjectHeader ? (
            <span className="chat-card-right-slot">
              {status ? (
                <span className={`project-list-chat-status ${status.kind}`}>
                  {status.kind === 'working' && <span className="standalone-chat-working" aria-hidden="true" />}
                  {status.kind === 'unread' && (
                    <svg className="chat-status-done-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm4.3 7.7-4.8 5a1 1 0 0 1-1.44 0l-2.36-2.4a1 1 0 1 1 1.44-1.4l1.64 1.68 4.08-4.26a1 1 0 1 1 1.44 1.38Z" />
                    </svg>
                  )}
                  {statusLabel(status)}
                </span>
              ) : (
                <time title={new Date(record.updatedAt).toLocaleString()}>{chatAge(record.updatedAt, now)}</time>
              )}
            </span>
          ) : badge}
        </div>

        {(machine || wtName || hideProjectHeader) && (
          <div className="chat-card-meta-bottom">
            {machine && (
              <span className="chat-card-machine" title={`Runs on ${machine.name}`}>
                <MachineGlyph remote={machine.remote} size={11} />
                <span>{machine.name}</span>
              </span>
            )}
            {wtName && (
              <span className="project-list-chat-worktree-chip">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="6" cy="6" r="2.5" />
                  <circle cx="18" cy="18" r="2.5" />
                  <path d="M6 8.5V19" />
                  <path d="M6 12c0 3.5 3.5 6 9.5 6" />
                </svg>
                <span>{wtName}</span>
              </span>
            )}
            {hideProjectHeader && <span className="chat-card-meta-badge">{badge}</span>}
          </div>
        )}
      </>
    );

    return (
      <div
        key={record.id}
        className={`standalone-chat-row chat-card-row${active ? ' active' : ''}${menuOpen ? ' menu-open' : ''}${editing ? ' is-renaming' : ''}`}
        onMouseEnter={(event) => enterRow(event.currentTarget, record.id, 'active')}
        onMouseLeave={() => leaveRow(record.id)}
        onPointerDown={(event) => { if (event.button === 0) prefetch(record.id); }}
        onClickCapture={dismissHover}
        onDragStart={dismissHover}
        onContextMenu={(event) => openRowMenu(event, record.id)}
      >
        {editing ? (
          // A field cannot sit in a button, so the card is a plain box until the title is saved.
          <div className="standalone-chat-select chat-card-select">{body}</div>
        ) : (
          <button
            type="button"
            className="standalone-chat-select chat-card-select"
            aria-current={active ? 'true' : undefined}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', 'spacron-thread://' + record.id);
              event.dataTransfer.setData('application/x-spacron-thread', record.id);
            }}
            onClick={() => openRow(record)}
            onDoubleClick={() => startRename(record.id)}
            onKeyDown={(event) => { if (event.key === 'F2') startRename(record.id); }}
          >
            {body}
          </button>
        )}

        {!editing && (
          <div className="standalone-chat-row-actions chat-card-actions">
            <button
              type="button"
              aria-label={`${record.pinned ? 'Unpin' : 'Pin'} ${title}`}
              title={record.pinned ? 'Unpin chat' : 'Pin chat'}
              onClick={() => togglePin(record)}
            >
              <ActionIcon name="pin" />
            </button>
            {!working && (
              <>
                <button
                  type="button"
                  className="chat-snooze-trigger"
                  aria-label={`Snooze ${title}`}
                  aria-expanded={showSnoozeMenu}
                  title="Snooze chat"
                  aria-haspopup="menu"
                  onClick={(event) => {
                    const anchor = event.currentTarget;
                    closeRowPanels();
                    if (!showSnoozeMenu) setSnoozeMenu({ id: record.id, anchor });
                  }}
                >
                  <ActionIcon name="snooze" />
                </button>
                <button
                  type="button"
                  aria-label={`Mark ${title} settled`}
                  title="Mark settled"
                  onClick={() => {
                    closeRowPanels();
                    void requestSettle(record);
                  }}
                >
                  <ActionIcon name="settle" />
                </button>
              </>
            )}
          </div>
        )}

        {snippets?.[record.id] && <div className="project-list-chat-snippet">{snippets[record.id]}</div>}

        {renderRowPanels(row, 'active')}
      </div>
    );
  }

  function enterRow(el: HTMLElement, recordId: string, mode: 'active' | 'snoozed' | 'settled') {
    pointerRow.current = { el, recordId, mode };
    if (scrollIdle.current === null) showSlimHover(el, recordId, mode);
    window.clearTimeout(prefetchTimer.current);
    prefetchTimer.current = window.setTimeout(() => prefetchStandaloneChat(recordId), 150);
  }

  /** Pressed: read it now rather than on release. */
  function prefetch(recordId: string) {
    window.clearTimeout(prefetchTimer.current);
    prefetchStandaloneChat(recordId);
  }

  function leaveRow(recordId: string) {
    window.clearTimeout(prefetchTimer.current);
    if (pointerRow.current?.recordId === recordId) pointerRow.current = null;
    setHoveredSlim((cur) => (cur?.recordId === recordId ? null : cur));
  }

  /** A row that was clicked or dragged keeps its card away until the mouse comes back. */
  function dismissHover() {
    pointerRow.current = null;
    setHoveredSlim(null);
  }

  function handleListScroll(event: ReactUIEvent<HTMLElement>) {
    const list = event.target as HTMLElement;
    // Menus render outside the list but their events still arrive here.
    if (!event.currentTarget.contains(list)) return;
    if (scrollIdle.current !== null) window.clearTimeout(scrollIdle.current);
    if (scrollingList.current !== list) {
      if (scrollingList.current) delete scrollingList.current.dataset.scrolling;
      scrollingList.current = list;
      list.dataset.scrolling = ''; // see ProjectListChats.css
    }
    const timer = window.setTimeout(() => {
      // On a busy machine the next scroll event can be late. A frame delivers it first.
      requestAnimationFrame(() => {
        if (scrollIdle.current !== timer) return;
        scrollIdle.current = null;
        delete list.dataset.scrolling;
        scrollingList.current = null;
        const row = pointerRow.current;
        if (row?.el.isConnected) showSlimHover(row.el, row.recordId, row.mode);
      });
    }, SCROLL_IDLE_MS);
    scrollIdle.current = timer;
  }

  function showSlimHover(el: HTMLElement, recordId: string, mode: 'active' | 'snoozed' | 'settled') {
    setHoveredSlim({ recordId, mode, ...hoverCardPlace(el) });
  }

  function renderSlimRow(row: PreparedRow, mode: 'snoozed' | 'settled') {
    const { record, title, active } = row;
    const editing = renaming === record.id;
    const menuOpen = snoozeMenu?.id === record.id || rowMenu?.id === record.id;
    const rightText = mode === 'snoozed' && record.snoozedUntil
      ? formatSnoozeUntil(record.snoozedUntil, now)
      : chatAge(record.updatedAt, now);
    const body = (
      <>
        {renderProjectGlyph(record, 13)}
        {renderTitle(row, 'chat-slim-title')}
        <time className="chat-slim-time">{rightText}</time>
      </>
    );

    return (
      <div
        key={record.id}
        className={`standalone-chat-row chat-slim-row${active ? ' active' : ''}${menuOpen ? ' menu-open' : ''}${editing ? ' is-renaming' : ''}`}
        onMouseEnter={(event) => enterRow(event.currentTarget, record.id, mode)}
        onMouseLeave={() => leaveRow(record.id)}
        onPointerDown={(event) => { if (event.button === 0) prefetch(record.id); }}
        onDragStart={dismissHover}
        onContextMenu={(event) => openRowMenu(event, record.id)}
      >
        {editing ? (
          <div className="standalone-chat-select chat-slim-select">{body}</div>
        ) : (
          <button
            type="button"
            className="standalone-chat-select chat-slim-select"
            aria-current={active ? 'true' : undefined}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', 'spacron-thread://' + record.id);
              event.dataTransfer.setData('application/x-spacron-thread', record.id);
            }}
            onClick={() => {
              dismissHover();
              openRow(record, mode === 'settled');
            }}
            onDoubleClick={() => startRename(record.id)}
            onKeyDown={(event) => { if (event.key === 'F2') startRename(record.id); }}
          >
            {body}
          </button>
        )}

        {!editing && (
          <div className="standalone-chat-row-actions chat-slim-actions">
            <button
              type="button"
              aria-label={mode === 'snoozed' ? `Wake ${title}` : `Move ${title} back to active`}
              title={mode === 'snoozed' ? 'Wake now' : 'Return to active'}
              onClick={() => restore(record.id)}
            >
              <ActionIcon name="restore" />
            </button>
          </div>
        )}

        {renderRowPanels(row, mode)}
      </div>
    );
  }

  function renderHoverCard(hoveredSlim: HoveredRow) {
    const entry = preparedRows.find((row) => row.record.id === hoveredSlim.recordId);
    // A row with its own menu or question open does not need the card over it.
    if (!entry || [rowMenu?.id, snoozeMenu?.id, settling?.id, deleting, renaming].includes(hoveredSlim.recordId)) return null;
    const { record, title } = entry;
    const projectLabel = labels[record.id] || 'No Project';
    const preset = record.preset ?? commandForStructuredAgent(record.provider);
    const agent = getAgentDisplayName(preset) ?? record.provider;
    const previousCommands = (record.previousAgentCommands ?? []).filter((command) => command !== preset);
    const handedOffFrom = previousCommands.length > 0
      ? (getAgentDisplayName(previousCommands[0]) ?? previousCommands[0])
      : (record.handoffFrom?.paneLabel?.trim() || null);
    const effort = record.effort && record.effort !== 'default' ? record.effort : null;
    const model = record.model?.trim();
    const projectRoot = record.projectId && !record.standalone ? allProjects.get(record.projectId)?.root_path : null;
    const wtName = worktreeByRecordId[record.id];
    const machine = machineLabel(record, servers);
    const accessLabel = record.access === 'full-access'
      ? 'Full access'
      : record.access === 'auto'
        ? 'Auto'
        : record.access === 'ask'
          ? 'Ask'
          : null;
    const timeLabel = hoveredSlim.mode === 'snoozed' && record.snoozedUntil
      ? snoozeWakeLabel(record.snoozedUntil, now)
      : `Updated ${chatAge(record.updatedAt, now)}`;
    return createPortal(
      <div
        className="chat-slim-hover-card"
        role="tooltip"
        style={{ left: hoveredSlim.left, top: hoveredSlim.top, bottom: hoveredSlim.bottom }}
      >
        <div className="chat-slim-hover-title">{title}</div>
        <div className="chat-slim-hover-meta">
          <div className="chat-slim-hover-row">
            <span className="chat-slim-hover-icon">{renderProjectGlyph(record, 14)}</span>
            <span>{projectLabel}</span>
          </div>
          {model || effort ? (
            <div className="chat-slim-hover-row">
              <span className="chat-slim-hover-icon"><AgentBrandMark command={preset} name={agent} /></span>
              <span>{[model, effort].filter(Boolean).join(' · ')}</span>
            </div>
          ) : (
            // Terminal threads do not tell us their model.
            <div className="chat-slim-hover-row">
              <span className="chat-slim-hover-icon"><AgentBrandMark command={preset} name={agent} /></span>
              <span>{agent}</span>
            </div>
          )}
          {handedOffFrom && (
            <div className="chat-slim-hover-row">
              <span className="chat-slim-hover-icon"><HandoffGlyph /></span>
              <span>Handed off from {handedOffFrom}</span>
            </div>
          )}
          <div className="chat-slim-hover-divider" />
          {machine && (
            <div className="chat-slim-hover-row">
              <span className="chat-slim-hover-icon"><MachineGlyph remote={machine.remote} size={13} /></span>
              <span>{machine.name}</span>
            </div>
          )}
          {record.projectId && projectRoot && (
            <HoverWorkspace key={record.id} projectId={record.projectId} projectRoot={projectRoot} cwd={record.cwd} />
          )}
          {!projectRoot && wtName && (
            <div className="chat-slim-hover-row">
              <BranchGlyph />
              <span>{wtName}</span>
            </div>
          )}
          {accessLabel && (
            <div className="chat-slim-hover-row">
              <span className="chat-slim-hover-icon" aria-hidden="true">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3 5 6v6c0 5 3.4 8.2 7 9 3.6-.8 7-4 7-9V6l-7-3Z" />
                </svg>
              </span>
              <span>{accessLabel}</span>
            </div>
          )}
          <div className="chat-slim-hover-row">
            <span className="chat-slim-hover-icon" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
            <span>{timeLabel}</span>
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  const visibleSettled = settled.slice(0, pageSize * settledPages);
  const remainingSettled = settled.length - visibleSettled.length;

  return (
    <div className="project-list-chats" aria-label="Chats" onScrollCapture={handleListScroll}>
      <div className="chat-active-list">
      {/* One keyed list, so a chat keeps its row (and a half-typed title) as it moves up and down. */}
      {[
        ...pinned.map((row) => renderCardRow(row, false)),
        pinned.length > 0 && running.length + activeRows.length > 0 && <div key="divider" className="chat-bucket-divider" aria-hidden="true" />,
        ...running.map((row) => renderCardRow(row, false)),
        ...(groupedActive ? [] : activeRows.map((row) => renderCardRow(row, false))),
      ]}

      {groupedActive && (
        <div className="chat-grouped-folders">
          {groupedActive.map((group) => {
            const isCollapsed = collapsedFolders.has(group.key);
            const attentionStatus = group.rows.find((row) =>
              row.statusKind === 'failed' || row.statusKind === 'unread',
            )?.statusKind ?? null;
            return (
              <div key={group.key} className="chat-project-folder">
                <div className="chat-project-folder-header">
                  <button
                    type="button"
                    className="chat-project-folder-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleFolder(group.key)}
                  >
                    <svg className={isCollapsed ? '' : 'expanded'} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                      <polyline points="9 6 15 12 9 18" />
                    </svg>
                    <span className="chat-card-project-glyph" aria-hidden="true">
                      {group.projectId ? (
                        <ProjectIconBadge icon={group.icon} size={13} />
                      ) : (
                        <NoProjectGlyph size={13} />
                      )}
                    </span>
                    <span className="chat-project-folder-name">{group.name}</span>
                    {isCollapsed && attentionStatus && (
                      <span className={`chat-folder-attention-dot ${attentionStatus}`} aria-label={attentionStatus} />
                    )}
                    <span className="chat-project-folder-count">{group.rows.length}</span>
                  </button>
                  <button
                    type="button"
                    className="chat-project-folder-new"
                    title={`New thread in ${group.name}`}
                    aria-label={`New thread in ${group.name}`}
                    onClick={() => {
                      if (group.projectId && onCreateProjectChat) {
                        onCreateProjectChat(group.projectId);
                      } else {
                        newStandaloneStructuredChat();
                      }
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                </div>
                {!isCollapsed && (
                  <div className="chat-project-folder-rows">
                    {group.rows.map((row) => renderCardRow(row, true))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      </div>

      {(snoozed.length > 0 || settled.length > 0) && (
        <div className="chat-bottom-buckets">
          {snoozed.length > 0 && (
            <div className={`chat-collapsible-bucket${snoozedOpen ? ' is-open' : ''}`}>
              <button
                type="button"
                className="earlier-chats-toggle"
                aria-expanded={snoozedOpen}
                onClick={() => {
                  setHoveredSlim(null);
                  setSnoozedOpen((value) => !value);
                }}
              >
                <span className="chat-bucket-label">Snoozed</span>
                <span className="chat-bucket-count">{snoozed.length}</span>
                <svg className="chat-bucket-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </button>
              {snoozedOpen && (
                <div className="chat-slim-list">
                  {snoozed.map((row) => renderSlimRow(row, 'snoozed'))}
                </div>
              )}
            </div>
          )}

          {settled.length > 0 && (
            <div className={`chat-collapsible-bucket${settledOpen ? ' is-open' : ''}`}>
              <button
                type="button"
                className="earlier-chats-toggle"
                aria-expanded={settledOpen}
                onClick={() => {
                  setHoveredSlim(null);
                  setSettledOpen((value) => !value);
                }}
              >
                <span className="chat-bucket-label">Settled</span>
                <span className="chat-bucket-count">{settled.length}</span>
                <svg className="chat-bucket-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </button>
              {settledOpen && (
                <div className="chat-slim-list">
                  {visibleSettled.map((row) => renderSlimRow(row, 'settled'))}
                  {remainingSettled > 0 && (
                    <button
                      type="button"
                      className="chat-settled-more-btn"
                      onClick={() => setSettledPages((pages) => pages + 1)}
                    >
                      Show more ({remainingSettled})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <HoverCardSlot setterRef={setHoverRef} render={renderHoverCard} />
    </div>
  );
}

function statusLabel(status: ListChatRowStatus): string {
  switch (status.kind) {
    case 'needs-input': return 'Needs input';
    case 'failed': return 'Failed';
    case 'unread': return 'Done';
    case 'working': return 'Working';
    case 'waiting': return `Continues ${new Date(status.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    default: return '';
  }
}
