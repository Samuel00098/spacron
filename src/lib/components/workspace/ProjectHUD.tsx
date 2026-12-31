import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChatUnreadDot, ProjectChatUnreadDot, SessionChatChildren } from './SessionChatChildren';
import { findSubagentByChildSessionId, isTrackedChildOfAny, subscribeAllMcpSubagents } from '$lib/services/structured-chat/mcp-subagents';
import { createPortal } from 'react-dom';
import { get } from 'svelte/store';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';
import { useStore } from '$lib/react/useStore';
import ArenaSidebar from './ArenaSidebar';
import { closeBots } from '$lib/services/bots/bots';
import { closeStandaloneChat } from '$lib/stores/chatNavigation';
import {
  recentWorkspaces,
  renameProject,
  isProjectFolderInUseError,
  reorderRecentWorkspaces,
  reorderWorkspaceProject,
  openWorkspace,
  openProject,
  newFolderPromptOpen,
  cloneRepoPromptOpen,
  switchToProject,
  deleteCollection,
  removeProjectFromCollection,
  projectOpenRooms,
  isProjectSwitching,
  seedProjectRoomsFromStorage,
} from '$lib/stores/workspace';
import {
  allProjectSessions,
  getSessionPromptTargetLabel,
  getSessionPaneDisplayTitle,
  isAgentSession,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import {
  orchestratorTasks,
  readProjectOrchestratorTaskSummaries,
  worktreeOnlyUsedByThread,
  type OrchestratorTask,
} from '$lib/stores/orchestrator';
import { removeThreadWorktree } from '$lib/services/thread-worktree';
import { interactionMode, setInteractionMode } from '$lib/stores/interactionMode';
import {
  chatThreadState,
  closeChatThread,
  createChatThread,
  reorderChatThread,
  selectChatThread,
  setChatThreadArchived,
  CHAT_SNOOZE_PRESETS,
  setChatThreadSettled,
  setChatThreadSnoozed,
  toggleChatThreadPinned,
  type ChatThread,
  type ChatThreadStatus,
  runAutoSettle,
} from '$lib/stores/chatThreads';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { aiProviders, findShortcutKeys, getProviderDef, type AiProviderId } from '$lib/stores/settings';
import { useSettingsStore } from '$lib/stores/zustand/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { hoveredStageRoom, layoutSnapshot, requestRoomControl, type RoomOp } from '$lib/stores/layoutControl';
import { isFullscreenRoom } from '$lib/components/layout/fullscreenRooms';
import { deepSeekAgentName, deepSeekPanelRoot, deepSeekPlacements, sameFolder } from '$lib/services/deepseek-harness';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import {
  HIDDEN_PROJECTS_KEY,
  PINNED_PROJECTS_KEY,
  applyProjectPrefs,
  loadPathSet,
  normalizeProjectPath,
  savePathSet,
  togglePath,
} from './projectListPrefs';
import { noteProjectChatShown, noteProjectOpened, openProjectOnBlankThread } from '$lib/stores/defaultChat';
import './ProjectHUD.css';
import './ProjectListChats.css';
import PinIcon from '$lib/components/shared/PinIcon';
import StandaloneChatsSidebar from './StandaloneChatsSidebar';
import BotsSidebar from '$lib/components/bots/BotsSidebar';
import ProjectWorktreeList from './ProjectWorktreeList';
import { mainWorktreeRow, openCreateWorktree, refreshProjectWorktrees, setActiveWorktree, worktreesByProject } from '$lib/stores/projectWorktrees';
import { createProjectWorktree, isPathInside, worktreeForPath } from '$lib/services/project-worktrees';
import AgentQuickAdd from '$lib/components/shared/AgentQuickAdd';
import { showToast } from '$lib/stores/notification';
import { listArchivedProjectListChatRecords, listProjectListChatRecords, listStandaloneStructuredRecords, structuredSessions } from '$lib/services/structured-chat/session-store';
import { projectListChat, showProjectListChat, newStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import ProjectsScopePopover, { NO_PROJECT_SCOPE, NoProjectGlyph, type ScopePopoverProject } from './ProjectsScopePopover';
import NewChatTargetPopover from './NewChatTargetPopover';
import { newThreadTarget } from './newThreadTarget';
import WorkspaceToolsPopover from './WorkspaceToolsPopover';

import ProjectArchivedChatsButton from './ProjectArchivedChatsButton';
import { chatWorktreeName, createProjectListChat, searchListChats } from '$lib/services/structured-chat/standalone-structured';
import { showProjectChat } from '$lib/stores/chatNavigation';
import {
  allProjectSettings,
  projectIconFor,
  projectConfigFor,
  isProjectHidden,
  updateProjectConfigFor,
  isImageUrl,
  autoDetectProjectIcon,
} from '$lib/stores/projectSettings';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';

function getFilename(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || path;
}

const EXPANDED_PROJECTS_KEY = 'spacron.hud.expandedProjects';

interface KnownProject {
  id: string;
  root_path: string;
}

function mergeKnownProjects(prev: Map<string, KnownProject>, incoming: Iterable<KnownProject>): Map<string, KnownProject> {
  let next: Map<string, KnownProject> | null = null;
  for (const project of incoming) {
    const current = (next ?? prev).get(project.id);
    if (current && current.root_path === project.root_path) continue;
    next ??= new Map(prev);
    next.set(project.id, { id: project.id, root_path: project.root_path });
  }
  return next ?? prev;
}
const COLLAPSED_SECTIONS_KEY = 'spacron.hud.collapsedSections';
const PROJECT_SORT_KEY = 'spacron.hud.projectSort';
const CHAT_SCOPES_KEY = 'spacron.hud.chatScopes';
const GROUP_CHATS_BY_PROJECT_KEY = 'spacron.hud.groupChatsByProject';
const DOUBLE_TAP_MS = 400;

export type SortMode = 'custom' | 'az' | 'za' | 'recent' | 'time';

function sortItems<T extends { name: string; last_opened?: string; id?: string; workspaceId?: string }>(
  items: T[],
  mode: SortMode,
): T[] {
  if (mode === 'custom') return items;
  const copy = [...items];
  if (mode === 'az') {
    copy.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true, sensitivity: 'base' }));
  } else if (mode === 'za') {
    copy.sort((a, b) => (b.name || '').localeCompare(a.name || '', undefined, { numeric: true, sensitivity: 'base' }));
  } else if (mode === 'recent') {
    copy.sort((a, b) => {
      const aTime = Number(a.last_opened || 0);
      const bTime = Number(b.last_opened || 0);
      return bTime - aTime;
    });
  } else if (mode === 'time') {
    copy.sort((a, b) => {
      const aId = a.id || a.workspaceId || '';
      const bId = b.id || b.workspaceId || '';
      const aNum = parseInt(aId.replace(/\D/g, '') || '0', 10);
      const bNum = parseInt(bId.replace(/\D/g, '') || '0', 10);
      if (aNum !== bNum) return bNum - aNum;
      return 0;
    });
  }
  return copy;
}

// A room's mark, at the 12px the Running rows give it. The paths are copied from
// AppShell's `roomIcon`, so a tool reads as the same mark in the tree as in its
// own room header.
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const ROOM_GLYPHS: Record<string, ReactNode> = {
  terminal: (
    <Glyph>
      <rect x="2" y="3" width="20" height="18" rx="3" />
      <polyline points="8,9 4,12 8,15" />
      <line x1="12" y1="15" x2="20" y2="15" />
    </Glyph>
  ),
  editor: (
    <Glyph>
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
    </Glyph>
  ),
  preview: (
    <Glyph>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </Glyph>
  ),
  tasks: (
    <Glyph>
      <rect x="3" y="3" width="5" height="18" rx="1" />
      <rect x="10" y="3" width="5" height="12" rx="1" />
      <rect x="17" y="3" width="5" height="8" rx="1" />
    </Glyph>
  ),
  sketch: (
    <Glyph>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z" />
    </Glyph>
  ),
  library: (
    <Glyph>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </Glyph>
  ),
};

// Anything the room list can carry that has no glyph of its own still gets a row
// (a bare panel) rather than vanishing from the list.
const DEFAULT_ROOM_GLYPH = (
  <Glyph>
    <rect x="3" y="4" width="18" height="16" rx="2" />
  </Glyph>
);

// Rooms with a richer row of their own above the generic ones: preview says what
// state it is in, DeepSeek shows its assistant name and whether it is isolated.

const TOOL_ROW_LABELS: Record<string, string> = {
  terminal: 'Terminal',
  tasks: 'Tasks',
  sketch: 'Sketch',
  library: 'Library',
};

interface ProjectItem {
  // Id of the recents entry that stores this project. It is the handle every
  // store call needs; the sidebar itself only ever shows a flat project list.
  workspaceId: string;
  name: string;
  path: string;
  isActive: boolean;
  last_opened?: string;
  id?: string;
}

/** One line in the thread list: a thread, or a collapsible group header. */
type ThreadListEntry =
  | { kind: 'row'; row: ChatSidebarRow }
  | { kind: 'label'; group: 'working' | 'settled' | 'snoozed'; path: string; open: boolean; text: string };

interface ChatSidebarRow {
  id: string;
  projectId: string;
  title: string;
  agentName: string;
  provider: string;
  model: string;
  status: ChatThreadStatus;
  unreadCount: number;
  thread: ChatThread | null;
  task: OrchestratorTask | null;
  session: TerminalSessionInfo | null;
}

function threadStatusFromTask(task: OrchestratorTask): ChatThreadStatus {
  switch (task.status) {
    case 'in-progress': return 'working';
    case 'blocked': return 'needs-input';
    case 'complete': return 'complete';
    case 'failed':
    case 'cancelled': return 'failed';
    case 'todo': return 'draft';
  }
}

function chatStatusLabel(status: ChatThreadStatus): string {
  switch (status) {
    case 'working': return 'Working';
    case 'needs-input': return 'Needs input';
    case 'complete': return 'Done';
    case 'failed': return 'Failed';
    case 'archived': return 'Archived';
    case 'draft': return 'New';
    case 'idle': return 'Idle';
  }
}

function chatStatusRank(status: ChatThreadStatus): number {
  switch (status) {
    case 'working': return 0;
    case 'needs-input': return 1;
    case 'draft': return 2;
    case 'idle': return 3;
    case 'complete': return 4;
    case 'failed': return 5;
    case 'archived': return 6;
  }
}

/** A workspace tool shown as an icon beside Search. */
export interface SidebarTool {
  id: string;
  title: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
}

/** Open rooms that get no icon on a project row: DeepSeek lists with the agents, preview/browser lives in its own panel, and the rest sit beside Search. */
const ROOMS_WITHOUT_ROW_ICON = new Set(['deepseek', 'tasks', 'sketch', 'library', 'preview', 'terminal']);

export default function ProjectHUD({ tools = [] }: { tools?: SidebarTool[] } = {}) {
  const rawWorkspaces = useWorkspaceStore((s) => s.recentWorkspaces) || [];
  const activeWsId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const activeProjId = useWorkspaceStore((s) => s.activeProjectId);
  const projectsMap = useWorkspaceStore((s) => s.projects);
  const projectNavigation = useRef({ request: 0, pending: Promise.resolve() });
  const allWorktreeLists = useStore(worktreesByProject);
  const allProjectConfigs = useStore(allProjectSettings);

  const [search, setSearch] = useState('');
  const [, setSubagentTick] = useState(0);
  useEffect(() => subscribeAllMcpSubagents(() => setSubagentTick((n) => n + 1)), []);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [sourceMenuPosition, setSourceMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const sourceButtonRef = useRef<HTMLButtonElement | null>(null);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);
  const [newChatMenuOpen, setNewChatMenuOpen] = useState(false);
  const newChatButtonRef = useRef<HTMLButtonElement | null>(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsButtonRef = useRef<HTMLButtonElement | null>(null);
  const [activeMenuKey, setActiveMenuKey] = useState<string | null>(null);
  const [threadMenuId, setThreadMenuId] = useState<string | null>(null);
  const [renamingProjectPath, setRenamingProjectPath] = useState<string | null>(null);
  const [renamingProjectName, setRenamingProjectName] = useState('');

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_SECTIONS_KEY);
      return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set<string>();
    }
  });

  const [projectSort, setProjectSort] = useState<SortMode>(() => {
    try {
      const raw = localStorage.getItem(PROJECT_SORT_KEY);
      if (raw === 'az' || raw === 'za' || raw === 'recent' || raw === 'time' || raw === 'custom') return raw;
    } catch {}
    return 'custom';
  });

  const [selectedScopes, setSelectedScopes] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(CHAT_SCOPES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  });

  const [groupByProject, setGroupByProject] = useState<boolean>(() => {
    try {
      return localStorage.getItem(GROUP_CHATS_BY_PROJECT_KEY) === 'true';
    } catch {
      return false;
    }
  });

  function updateSelectedScopes(next: string[]) {
    setSelectedScopes(next);
    try {
      localStorage.setItem(CHAT_SCOPES_KEY, JSON.stringify(next));
    } catch {}
  }

  function handleSelectScope(scopeId: string | null, multi: boolean) {
    if (!scopeId) {
      updateSelectedScopes([]);
      return;
    }
    if (multi) {
      const exists = selectedScopes.includes(scopeId);
      updateSelectedScopes(exists ? selectedScopes.filter((id) => id !== scopeId) : [...selectedScopes, scopeId]);
      return;
    }
    if (selectedScopes.length === 1 && selectedScopes[0] === scopeId) {
      updateSelectedScopes([]);
    } else {
      updateSelectedScopes([scopeId]);
    }
  }

  function toggleGroupByProject() {
    setGroupByProject((current) => {
      const next = !current;
      try {
        localStorage.setItem(GROUP_CHATS_BY_PROJECT_KEY, String(next));
      } catch {}
      return next;
    });
  }

  function toggleSourceMenu() {
    if (sourceMenuOpen) {
      setSourceMenuOpen(false);
      return;
    }
    updateSourceMenuPosition();
    setSourceMenuOpen(true);
  }

  function updateSourceMenuPosition() {
    const rect = sourceButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(328, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 320));
    setSourceMenuPosition({ left, top });
  }

  useEffect(() => {
    if (!sourceMenuOpen) return;
    window.addEventListener('resize', updateSourceMenuPosition);
    return () => window.removeEventListener('resize', updateSourceMenuPosition);
  }, [sourceMenuOpen]);

  function chooseProjectSource(source: 'new' | 'folder' | 'git' | 'clone' | 'url' | 'github') {
    setSourceMenuOpen(false);
    if (source === 'new') newFolderPromptOpen.set(true);
    else if (source === 'folder') {
      void openProjectOnBlankThread(openProject).then((opened) => {
        if (opened) closeBots();
      });
    }
    else cloneRepoPromptOpen.set(true);
  }

  function changeProjectSort(mode: SortMode) {
    setProjectSort(mode);
    try {
      localStorage.setItem(PROJECT_SORT_KEY, mode);
    } catch {}
  }

  useEffect(() => {
    const onSortChanged = (event: Event) => {
      const detail = (event as CustomEvent<SortMode>).detail;
      if (detail === 'custom' || detail === 'az' || detail === 'za' || detail === 'recent' || detail === 'time') {
        setProjectSort(detail);
      }
    };
    window.addEventListener('spacron:project-sort-changed', onSortChanged);
    return () => window.removeEventListener('spacron:project-sort-changed', onSortChanged);
  }, []);

  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(EXPANDED_PROJECTS_KEY);
      return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set<string>();
    }
  });

  const [legacyHiddenProjects] = useState(() => loadPathSet(HIDDEN_PROJECTS_KEY));
  const [pinnedProjects, setPinnedProjects] = useState<Set<string>>(() => loadPathSet(PINNED_PROJECTS_KEY));
  // Per-project "Archived" thread group; collapsed unless opened this session.
  const [openArchivedGroups, setOpenArchivedGroups] = useState<Set<string>>(new Set());
  // Settled and snoozed threads are put away, not gone: each gets a collapsed
  // group so the live list stays short without losing the thread.
  const [openSettledGroups, setOpenSettledGroups] = useState<Set<string>>(new Set());
  const [openSnoozedGroups, setOpenSnoozedGroups] = useState<Set<string>>(new Set());

  function setProjectHidden(path: string, hidden: boolean) {
    updateProjectConfigFor(path, { hideFromSidebar: hidden });
  }

  function unhideAllProjects() {
    for (const item of hiddenProjectItems) {
      updateProjectConfigFor(item.path, { hideFromSidebar: false });
    }
  }

  function setProjectPinned(path: string, pinned: boolean) {
    setPinnedProjects((prev) => {
      const next = togglePath(prev, path, pinned);
      savePathSet(PINNED_PROJECTS_KEY, next);
      return next;
    });
  }

  function toggleThreadGroup(path: string, group: 'settled' | 'snoozed') {
    const [state, setState] = group === 'settled'
      ? [openSettledGroups, setOpenSettledGroups] as const
      : [openSnoozedGroups, setOpenSnoozedGroups] as const;
    setState((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  }

  // â”€â”€ Thread drag & drop reorder â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Pointer-based (HTML5 DnD is unreliable inside Tauri). Press on a thread row,
  // drag past the arm threshold, release on another row to move before it.
  const [dragThreadId, setDragThreadId] = useState<string | null>(null);
  const [dropBeforeId, setDropBeforeId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; armed: boolean; threadId: string } | null>(null);

  function threadHitTestDrop(clientX: number, clientY: number, draggedId: string): string | null {
    const stack = document.elementsFromPoint(clientX, clientY);
    const rowEl = stack.find((el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('project-thread-row'));
    if (!rowEl) return null;
    const id = rowEl.dataset.threadId;
    if (!id || id === draggedId) return null;
    const r = rowEl.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) return id; // drop before this row
    return null; // drop after â€” handled by the next row or end of list
  }

  function commitThreadDrop(draggedId: string, beforeId: string | null) {
    const projectId = activeProjId;
    if (!projectId) return;
    const state = get(chatThreadState);
    const threads = state.threadsByProject[projectId] ?? [];
    const draggedIndex = threads.findIndex((t: { id: string }) => t.id === draggedId);
    if (draggedIndex < 0) return;
    const dragged = threads[draggedIndex];
    const withoutDragged = threads.filter((t: { id: string }) => t.id !== draggedId);
    const targetIndex = beforeId == null
      ? withoutDragged.length
      : withoutDragged.findIndex((t: { id: string }) => t.id === beforeId);
    const insertAt = targetIndex < 0 ? withoutDragged.length : targetIndex;
    const next = [...withoutDragged.slice(0, insertAt), dragged, ...withoutDragged.slice(insertAt)];
    next.forEach((thread, index) => {
      if (thread.order !== index) reorderChatThread(thread.id, index);
    });
  }

  function endThreadDrag(dropAt?: { x: number; y: number }) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setDragThreadId(null);
    setDropBeforeId(null);
    if (!drag.armed) return;
    if (!dropAt) return;
    const beforeId = threadHitTestDrop(dropAt.x, dropAt.y, drag.threadId);
    if (beforeId === undefined) return;
    commitThreadDrop(drag.threadId, beforeId);
  }

  function toggleArchivedGroup(path: string) {
    setOpenArchivedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const projectRenameInputRef = useRef<HTMLInputElement | null>(null);
  const lastCardClickRef = useRef<{ path: string; at: number }>({ path: '', at: 0 });

  const crossProjectSessions = useStore(allProjectSessions);
  const liveOrchestratorTasks = useStore(orchestratorTasks);
  const openRoomsByProject = useStore(projectOpenRooms);
  const currentLayout = useStore(layoutSnapshot);
  const hoveredRoom = useStore(hoveredStageRoom);
  const deepSeekPlacementState = useStore(deepSeekPlacements);
  const allChatThreads = useStore(chatThreadState);
  const standaloneRecords = useStore(structuredSessions);
  const currentInteractionMode = useStore(interactionMode);
  const openProjectChat = useStore(projectListChat);
  const [persistedTasksByProject, setPersistedTasksByProject] = useState<Map<string, OrchestratorTask>>(new Map());

  // `projectsMap` only holds the ACTIVE workspace's projects and is emptied on
  // every workspace switch, yet each row here is usually its own recents entry.
  // Resolve the other rows' ids from the backend's recent-project records (ids
  // are path-stable), and keep every id seen this session, so a background
  // project still lists its live sessions, rooms and tasks.
  const [knownProjects, setKnownProjects] = useState<Map<string, KnownProject>>(new Map());

  useEffect(() => {
    setKnownProjects((prev) => mergeKnownProjects(prev, projectsMap.values()));
  }, [projectsMap]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const recents = await invoke<KnownProject[]>('workspace_get_recent');
        if (!cancelled) setKnownProjects((prev) => mergeKnownProjects(prev, recents));
      } catch {
        /* backend unavailable â€” the active workspace's projects still resolve */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rawWorkspaces]);

  const projectIdByPath = useMemo(() => {
    const byPath = new Map<string, string>();
    for (const project of knownProjects.values()) byPath.set(normalizeProjectPath(project.root_path), project.id);
    // The active workspace's live projects win over any stale record.
    for (const project of projectsMap.values()) byPath.set(normalizeProjectPath(project.root_path), project.id);
    return {
      get: (path: string) => byPath.get(normalizeProjectPath(path)),
    };
  }, [knownProjects, projectsMap]);

  useEffect(() => {
    seedProjectRoomsFromStorage(knownProjects.keys());
  }, [knownProjects]);

  const sessionsByProject = useMemo(() => {
    const byProject = new Map<string, TerminalSessionInfo[]>();
    for (const session of crossProjectSessions) {
      if (!session.isRunning || session.hidden) continue;
      const list = byProject.get(session.projectId);
      if (list) list.push(session);
      else byProject.set(session.projectId, [session]);
    }
    return byProject;
  }, [crossProjectSessions]);

  // The orchestrator store is live for projects visited in this session. Read a
  // lightweight history for the other projects as well, so a project switch
  // does not make their completed work disappear from the project tree.
  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      Array.from(knownProjects.values()).map(async (project) => {
        const tasks = await readProjectOrchestratorTaskSummaries(project).catch(() => []);
        return [project.id, tasks] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next = new Map<string, OrchestratorTask>();
      for (const [projectId, tasks] of entries) {
        for (const task of tasks) next.set(`${projectId}:${task.id}`, task);
      }
      setPersistedTasksByProject(next);
    });
    return () => {
      cancelled = true;
    };
  }, [knownProjects]);

  // Global pointer listeners for thread drag & drop reorder.
  useEffect(() => {
    function onMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || !drag.armed) {
        if (drag && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6) {
          drag.armed = true;
        }
        return;
      }
      const beforeId = threadHitTestDrop(event.clientX, event.clientY, drag.threadId);
      setDropBeforeId(beforeId ?? null);
    }
    function onUp(event: PointerEvent) {
      if (event.button !== 0) return;
      endThreadDrag({ x: event.clientX, y: event.clientY });
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const tasksByProject = useMemo(() => {
    const byProject = new Map<string, OrchestratorTask[]>();
    for (const task of persistedTasksByProject.values()) {
      const list = byProject.get(task.projectId);
      if (list) list.push(task);
      else byProject.set(task.projectId, [task]);
    }
    for (const task of liveOrchestratorTasks) {
      const list = byProject.get(task.projectId);
      if (list) {
        const index = list.findIndex((entry) => entry.id === task.id);
        if (index >= 0) list[index] = task;
        else list.push(task);
      } else {
        byProject.set(task.projectId, [task]);
      }
    }
    return byProject;
  }, [liveOrchestratorTasks, persistedTasksByProject]);

  // Derive active project's path
  const activeProjPath = useMemo(() => {
    if (!activeProjId) return null;
    return projectsMap.get(activeProjId)?.root_path ?? null;
  }, [activeProjId, projectsMap]);

  // One flat project list. A recents entry may still hold more than one path
  // (older saved groups do), so every path it carries becomes its own project
  // row rather than a folder the user has to open first.
  const projectItems = useMemo(() => {
    const items: ProjectItem[] = [];

    for (const ws of rawWorkspaces) {
      const paths = ws.project_paths ?? [];
      if (paths.length === 0) {
        items.push({
          workspaceId: ws.id,
          name: ws.name,
          path: '',
          isActive: activeWsId === ws.id && !activeProjPath,
          last_opened: ws.last_opened,
          id: ws.id,
        });
        continue;
      }
      for (const path of paths) {
        items.push({
          workspaceId: ws.id,
          name: paths.length > 1 ? getFilename(path) : (ws.name || getFilename(path)),
          path,
          isActive:
            activeWsId === ws.id && (activeProjPath === path || (!activeProjPath && paths.length === 1)),
          last_opened: ws.last_opened,
          id: ws.id,
        });
      }
    }
    return items;
  }, [rawWorkspaces, activeWsId, activeProjPath]);

  // Auto-detect project icons for projects without custom icons
  useEffect(() => {
    for (const item of projectItems) {
      if (!item.path) continue;
      const pId = projectIdByPath.get(item.path);
      if (pId) {
        if (!projectIconFor(allProjectConfigs, item.path, pId)) {
          void autoDetectProjectIcon(pId, item.path);
        }
      }
    }
  }, [projectItems, projectIdByPath, allProjectConfigs]);

  // Filtered and sorted list
  const query = (search ?? '').toLowerCase().trim();

  const hiddenProjectsWithConfig = useMemo(() => {
    const set = new Set<string>();
    for (const item of projectItems) {
      if (!item.path) continue;
      const pId = projectIdByPath.get(item.path);
      const path = normalizeProjectPath(item.path);
      if (isProjectHidden(allProjectConfigs, item.path, pId, legacyHiddenProjects.has(path))) set.add(path);
    }
    return set;
  }, [legacyHiddenProjects, projectItems, projectIdByPath, allProjectConfigs]);

  const filteredProjects = useMemo(() => {
    let list = projectItems.map((item) => ({
      ...item,
      name: projectConfigFor(allProjectConfigs, item.path, projectIdByPath.get(item.path)).displayName || item.name,
    }));
    if (query) {
      list = list.filter((p) => p.name.toLowerCase().includes(query) || p.path.toLowerCase().includes(query));
    }
    return applyProjectPrefs(sortItems(list, projectSort), hiddenProjectsWithConfig, pinnedProjects);
  }, [projectItems, query, projectSort, hiddenProjectsWithConfig, pinnedProjects, allProjectConfigs, projectIdByPath]);

  // Hidden projects that are still in the list, for the Projects menu's
  // "Hidden Projects" section. A hidden path since removed from the list simply
  // has nothing to show.
  const hiddenProjectItems = useMemo(
    () => projectItems.filter((item) => item.path && hiddenProjectsWithConfig.has(normalizeProjectPath(item.path))),
    [projectItems, hiddenProjectsWithConfig],
  );

  // Popovers stay open only while the user is interacting with that popover.
  useEffect(() => {
    if (!activeMenuKey && !threadMenuId) return;
    const handler = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        setActiveMenuKey(null);
        setThreadMenuId(null);
        return;
      }
      if (!target.closest('.hud-menu-container')) {
        setActiveMenuKey(null);
      }
      if (!target.closest('.project-thread-actions')) setThreadMenuId(null);
    };
    window.addEventListener('pointerdown', handler);
    return () => window.removeEventListener('pointerdown', handler);
  }, [activeMenuKey, threadMenuId]);

  function beginProjectRename(project: ProjectItem) {
    setActiveMenuKey(null);
    setRenamingProjectPath(project.path);
    setRenamingProjectName(project.name);
    window.setTimeout(() => projectRenameInputRef.current?.select(), 0);
  }

  async function saveProjectRename(projectPath: string, value: string) {
    const name = value.trim();
    setRenamingProjectPath(null);
    setRenamingProjectName('');
    if (!name) return;
    const { showToast } = await import('$lib/stores/notification');
    const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
    try {
      await renameProject(projectPath, name);
    } catch (error) {
      const message = messageOf(error);
      if (!isProjectFolderInUseError(message)) {
        showToast(message, 'error', 5000);
        return;
      }
      showToast(
        "Can't rename while this project's terminals are open.",
        'warning',
        12000,
        false,
        {
          label: 'Close & rename',
          onClick: () => {
            void renameProject(projectPath, name, { closeTerminals: true }).catch((retryError) => {
              const retryMessage = messageOf(retryError);
              // This window's terminals are gone, so whatever still holds the
              // folder lives outside it.
              showToast(
                isProjectFolderInUseError(retryMessage)
                  ? 'The folder is still in use by another program: another Spacron window, an editor, or File Explorer. Close it there and try again.'
                  : retryMessage,
                'error',
                10000,
              );
            });
          },
        },
      );
    }
  }

  function toggleSectionCollapse(sectionKey: string) {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      try {
        localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify(Array.from(next)));
      } catch {}
      return next;
    });
  }

  // Move a project one row up or down the flat list. Neighbours usually live in
  // separate recents entries, so the reorder happens between entries; when two
  // rows come from the same entry it has to happen inside that entry instead.
  function handleMoveProject(p: ProjectItem, direction: 'up' | 'down') {
    const currentIndex = projectItems.findIndex(
      (item) => item.workspaceId === p.workspaceId && item.path === p.path,
    );
    if (currentIndex < 0) return;
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= projectItems.length) return;
    const target = projectItems[targetIndex];

    if (target.workspaceId === p.workspaceId) {
      const paths = rawWorkspaces.find((w) => w.id === p.workspaceId)?.project_paths ?? [];
      const from = paths.indexOf(p.path);
      const to = paths.indexOf(target.path);
      if (from < 0 || to < 0) return;
      changeProjectSort('custom');
      reorderWorkspaceProject(p.workspaceId, from, to);
      return;
    }

    const rawCurrentIdx = rawWorkspaces.findIndex((w) => w.id === p.workspaceId);
    const rawTargetIdx = rawWorkspaces.findIndex((w) => w.id === target.workspaceId);
    if (rawCurrentIdx >= 0 && rawTargetIdx >= 0) {
      changeProjectSort('custom');
      reorderRecentWorkspaces(rawCurrentIdx, rawTargetIdx);
    }
  }

  // Toggle project expand
  function toggleProjectExpanded(path: string) {
    if (!path) return;
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      try {
        localStorage.setItem(EXPANDED_PROJECTS_KEY, JSON.stringify(Array.from(next)));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }

  /** The user opened a project: it lands on a blank thread. */
  async function handleOpen(wsId: string, path: string) {
    // Keep Arena covering the previous workspace until its replacement is selected.
    if (await openProjectOnBlankThread(() => activateProject(wsId, path))) closeBots();
  }

  /** Go to a project for something already in it (an agent, a saved thread). */
  async function goToProject(wsId: string, path: string) {
    closeStandaloneChat();
    showProjectChat();
    noteProjectOpened();
    if (await activateProject(wsId, path)) closeBots();
  }

  /** Activate the sidebar target before showing its chat or tool. */
  function activateProject(wsId: string, path: string): Promise<boolean> {
    const navigation = projectNavigation.current;
    const request = ++navigation.request;
    // Workspace loads replace the project map. Let one finish before starting
    // the next, and skip selections the user has already moved past.
    const activation = navigation.pending.then(async () => {
      if (request !== navigation.request) return false;
      if (wsId !== useWorkspaceStore.getState().activeWorkspaceId) {
        if (path) {
          recentWorkspaces.update((list) =>
            list.map((w) => (w.id === wsId ? { ...w, active_project_path: path } : w))
          );
        }
        await openWorkspace(wsId);
      }
      if (request !== navigation.request) return false;
      if (path) {
        const targetPath = normalizeProjectPath(path);
        const project = Array.from(useWorkspaceStore.getState().projects.values())
          .find((entry) => normalizeProjectPath(entry.root_path) === targetPath);
        if (!project) throw new Error('Could not open this project.');
        switchToProject(project.id);
      }
      return true;
    });
    navigation.pending = activation.then(() => {}, () => {});
    return activation;
  }

  async function openListChat(project: ProjectItem, projectId: string, recordId: string) {
    noteProjectChatShown(projectId);
    try {
      if (!(await activateProject(project.workspaceId, project.path))) return;
      showProjectListChat(projectId, recordId);
      closeBots();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  // Handle remove project from the list. A recents entry that holds several
  // paths only loses this one; an entry that holds just this project goes away.
  async function handleRemoveProject(p: ProjectItem) {
    if (!confirm(`Remove "${p.name}" from project list? (Your files on disk will not be deleted)`)) return;
    const paths = rawWorkspaces.find((w) => w.id === p.workspaceId)?.project_paths ?? [];
    if (paths.length > 1) await removeProjectFromCollection(p.workspaceId, p.path);
    else await deleteCollection(p.workspaceId);
  }

  // Room jump
  const pendingFocusRef = useRef<(() => void) | null>(null);

  function controlRoomAfterSwitch(room: string, op: RoomOp, projectId: string) {
    pendingFocusRef.current?.();

    let settled = false;
    let sawSwitch = false;
    let unsubscribe: (() => void) | null = null;
    let timer = 0;

    function cancel() {
      window.clearTimeout(timer);
      unsubscribe?.();
      unsubscribe = null;
      if (pendingFocusRef.current === cancel) pendingFocusRef.current = null;
    }

    function finish() {
      if (settled) return;
      settled = true;
      cancel();
      if (useWorkspaceStore.getState().activeProjectId !== projectId) return;
      requestRoomControl(op, room);
    }

    pendingFocusRef.current = cancel;
    unsubscribe = isProjectSwitching.subscribe((busy) => {
      if (busy) sawSwitch = true;
      else if (sawSwitch) finish();
    });
    timer = window.setTimeout(() => {
      if (!sawSwitch) finish();
    }, 800);
  }

  useEffect(() => () => pendingFocusRef.current?.(), []);

  useEffect(() => {
    const handle = setInterval(runAutoSettle, 60_000);
    return () => clearInterval(handle);
  }, []);

  async function openRoom(wsId: string, path: string, room: string, op: RoomOp = 'focus') {
    const projectId = projectIdByPath.get(path);
    if (!projectId) return;
    if (activeProjId === projectId) {
      requestRoomControl(op, room);
      return;
    }
    controlRoomAfterSwitch(room, op, projectId);
    try {
      await goToProject(wsId, path);
    } catch (error) {
      pendingFocusRef.current?.();
      throw error;
    }
  }

  async function openChatThread(
    wsId: string,
    path: string,
    row: ChatSidebarRow | null,
  ) {
    const projectId = projectIdByPath.get(path);
    if (!projectId) return;

    let threadId = row?.thread?.id ?? null;
    if (!threadId) {
      const thread = createChatThread(projectId, {
        title: row?.title,
        agentName: row?.agentName || null,
        agentPreset: row?.task?.agentPreset ?? row?.session?.agentPreset ?? null,
        taskId: row?.task?.id ?? null,
        sessionId: row?.session?.id ?? row?.task?.assignedSessionId ?? null,
      });
      threadId = thread.id;
    }
    selectChatThread(projectId, threadId);
    await goToProject(wsId, path);
    setInteractionMode('chat');
  }

  // Chats whose title matches the search: open agents and chat threads in any
  // listed project, then chats outside a project.
  const chatMatches: { key: string; title: string; where: string; open: () => void }[] = [];
  if (query) {
    const matches = (title: string) => title.toLowerCase().includes(query);
    for (const item of projectItems) {
      const projectId = item.path ? projectIdByPath.get(item.path) : undefined;
      if (!projectId || hiddenProjectsWithConfig.has(normalizeProjectPath(item.path))) continue;
      const sessions = sessionsByProject.get(projectId) ?? [];
      for (const session of sessions.filter(isAgentSession)) {
        const title = getSessionPaneDisplayTitle(session, sessions) || getSessionPromptTargetLabel(session, sessions);
        if (!matches(title)) continue;
        chatMatches.push({
          key: `agent:${session.id}`,
          title,
          where: item.name,
          open: () => { openRoom(item.workspaceId, item.path, `agent:${session.id}`).catch(console.error); },
        });
      }
      for (const thread of allChatThreads.threadsByProject[projectId] ?? []) {
        if (thread.archived || !matches(thread.title)) continue;
        chatMatches.push({
          key: `thread:${thread.id}`,
          title: thread.title,
          where: item.name,
          open: () => {
            selectChatThread(projectId, thread.id);
            void goToProject(item.workspaceId, item.path).then(() => setInteractionMode('chat'));
          },
        });
      }
    }
  }

  const { owners, worktreeNames, chatLabels, projectIcons, snippets, visibleChats, chatCountByProject, noProjectChatCount } = useMemo(() => {
    const standaloneList = listStandaloneStructuredRecords(standaloneRecords);
    const chatRecords = [...standaloneList];
    const owners = new Map<string, ProjectItem>();
    const worktreeNames: Record<string, string> = {};
    const projectIcons: Record<string, string | null> = {};
    const chatCountByProject: Record<string, number> = {};
    for (const item of projectItems) {
      const id = projectIdByPath.get(item.path);
      if (!id || owners.has(id) || hiddenProjectsWithConfig.has(normalizeProjectPath(item.path))) continue;
      const name = projectConfigFor(allProjectConfigs, item.path, id).displayName || item.name;
      owners.set(id, { ...item, name });
      projectIcons[id] = projectIconFor(allProjectConfigs, item.path, id);
      const list = listProjectListChatRecords(id, standaloneRecords);
      chatCountByProject[id] = list.length;
      for (const record of list) {
        chatRecords.push(record);
        const owner = worktreeForPath(allWorktreeLists[id] ?? [], record.cwd);
        if (owner && !owner.is_main) {
          worktreeNames[record.id] = owner.branch && owner.branch !== owner.name ? `${owner.name} (${owner.branch})` : owner.name;
        } else if (isPathInside(record.cwd, `${item.path}/.spacron/worktrees`)) {
          // Per-chat checkouts live outside the list of shared project worktrees.
          worktreeNames[record.id] = record.cwd.split(/[\\/]/).filter(Boolean).pop() ?? 'Worktree';
        }
      }
    }
    const chatLabels = Object.fromEntries(chatRecords.map(r => [r.id, owners.get(r.projectId ?? '')?.name ?? 'No Project']));
    const snippets = new Map(searchListChats(chatRecords, query).map(m => [m.record.id, m.snippet]));
    const scopeSet = selectedScopes.length > 0 ? new Set(selectedScopes) : null;
    const visibleChats = chatRecords
      .filter((r) => {
        if (scopeSet) {
          const matchesScope = r.standalone
            ? scopeSet.has(NO_PROJECT_SCOPE)
            : Boolean(r.projectId && scopeSet.has(r.projectId));
          if (!matchesScope) return false;
        }
        return !query || snippets.has(r.id) || chatLabels[r.id].toLowerCase().includes(query);
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
    return {
      owners,
      worktreeNames,
      chatLabels,
      projectIcons,
      snippets,
      visibleChats,
      chatCountByProject,
      noProjectChatCount: standaloneList.length,
    };
  }, [standaloneRecords, projectItems, projectIdByPath, hiddenProjectsWithConfig, allProjectConfigs, allWorktreeLists, query, selectedScopes]);

  const scopePopoverProjects = useMemo<ScopePopoverProject[]>(() => {
    const named = projectItems.map((item) => ({
      ...item,
      name: projectConfigFor(allProjectConfigs, item.path, projectIdByPath.get(item.path)).displayName || item.name,
    }));
    const ordered = applyProjectPrefs(sortItems(named, projectSort), hiddenProjectsWithConfig, pinnedProjects);
    return ordered.map((item) => {
      const pid = item.path ? projectIdByPath.get(item.path) ?? null : null;
      return {
        workspaceId: item.workspaceId,
        projectId: pid,
        name: item.name,
        path: item.path,
        icon: projectIconFor(allProjectConfigs, item.path, pid),
        isActive: item.isActive,
        isPinned: Boolean(item.path) && pinnedProjects.has(normalizeProjectPath(item.path)),
        chatCount: pid ? chatCountByProject[pid] ?? 0 : 0,
      };
    });
  }, [projectItems, allProjectConfigs, projectIdByPath, projectSort, hiddenProjectsWithConfig, pinnedProjects, chatCountByProject]);

  async function startNewChatInProject(projectId: string) {
    const owner = owners.get(projectId);
    if (!owner || !owner.path) return;
    const worktrees = allWorktreeLists[projectId] ?? [];
    const cwd = worktrees.find((row) => row.is_main)?.path ?? owner.path;
    const record = createProjectListChat(projectId, cwd);
    await openListChat(owner, projectId, record.id);
  }

  async function startNewChatInScopeProject(project: ScopePopoverProject) {
    if (project.projectId && owners.has(project.projectId)) {
      await startNewChatInProject(project.projectId);
      return;
    }
    if (!project.path) return;
    try {
      if (!(await activateProject(project.workspaceId, project.path))) return;
      const state = useWorkspaceStore.getState();
      const target = Array.from(state.projects.values()).find(
        (entry) => normalizeProjectPath(entry.root_path) === normalizeProjectPath(project.path),
      );
      if (!target) return;
      const record = createProjectListChat(target.id, target.root_path);
      noteProjectChatShown(target.id);
      showProjectListChat(target.id, record.id);
      closeBots();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  const singleScopedProject = selectedScopes.length === 1 && selectedScopes[0] !== NO_PROJECT_SCOPE
    ? scopePopoverProjects.find((p) => (p.projectId || `path:${normalizeProjectPath(p.path)}`) === selectedScopes[0]) ?? null
    : null;
  const scopedProjectId = selectedScopes.length === 1 && selectedScopes[0] !== NO_PROJECT_SCOPE && owners.has(selectedScopes[0])
    ? selectedScopes[0]
    : null;
  /** The one place the New thread button starts in without asking. */
  const newThreadPlace = selectedScopes.length !== 1 ? null
    : selectedScopes[0] === NO_PROJECT_SCOPE ? 'No Project' : singleScopedProject?.name ?? null;
  const activeScopeSummary = useMemo(() => {
    if (selectedScopes.length === 0) return null;
    if (selectedScopes.length === 1) {
      if (selectedScopes[0] === NO_PROJECT_SCOPE) return 'No Project';
      return singleScopedProject?.name ?? owners.get(selectedScopes[0])?.name ?? 'Filtered project';
    }
    return `${selectedScopes.length} projects`;
  }, [selectedScopes, singleScopedProject, owners]);

  // Render a project card
  function renderProjectCard(p: ProjectItem) {
    const projectId = p.path ? projectIdByPath.get(p.path) ?? null : null;
    const projectIcon = projectIconFor(allProjectConfigs, p.path, projectId);
    const projectSessions = projectId ? sessionsByProject.get(projectId) ?? [] : [];
    const projectRooms = projectId ? openRoomsByProject.get(projectId) ?? [] : [];
    const deepSeekIsRunning = projectRooms.includes('deepseek');
    const allProjectTasks = projectId ? tasksByProject.get(projectId) ?? [] : [];
    const storedThreads = projectId ? allChatThreads.threadsByProject[projectId] ?? [] : [];
    const activeThreadId = projectId ? allChatThreads.activeThreadByProject[projectId] ?? null : null;
    const taskById = new Map(allProjectTasks.map((task) => [task.id, task]));
    const sessionById = new Map(projectSessions.map((session) => [session.id, session]));
    const chatRows: ChatSidebarRow[] = storedThreads.map((thread) => {
      const task = thread.taskId ? taskById.get(thread.taskId) ?? null : null;
      const session = thread.sessionId != null
        ? sessionById.get(thread.sessionId) ?? null
        : task?.assignedSessionId != null
          ? sessionById.get(task.assignedSessionId) ?? null
          : null;
      let status = thread.status;
      if (task) {
        status = task.status === 'in-progress' && !session ? 'idle' : threadStatusFromTask(task);
      } else if (session?.isExecuting) {
        status = 'working';
      } else if (status === 'working') {
        status = 'idle';
      }
      const agentPreset = thread.agentPreset ?? task?.agentPreset ?? session?.agentPreset ?? null;
      const brainProvider = thread.provider && aiProviders.some((provider) => provider.id === thread.provider)
        ? getProviderDef(thread.provider as AiProviderId)
        : null;
      const agentName = thread.agentName
        ?? task?.name
        ?? (session ? getSessionPromptTargetLabel(session, projectSessions) : null)
        ?? getAgentDisplayName(agentPreset)
        ?? 'Spacron';
      return {
        id: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        agentName,
        provider: brainProvider?.label ?? getAgentDisplayName(agentPreset) ?? agentPreset ?? 'Spacron',
        model: thread.model?.trim() || brainProvider?.defaultModel || 'Default model',
        status,
        unreadCount: thread.unreadCount,
        thread,
        task,
        session,
      };
    });
    chatRows.sort((a, b) => {
      const pinnedRank = Number(Boolean(b.thread?.pinned)) - Number(Boolean(a.thread?.pinned));
      if (pinnedRank !== 0) return pinnedRank;
      const rank = chatStatusRank(a.status) - chatStatusRank(b.status);
      if (rank !== 0) return rank;
      const aActivity = a.thread?.lastActivityAt ?? a.task?.completedAt ?? a.task?.startedAt ?? a.task?.createdAt ?? a.session?.lastActivatedAt ?? 0;
      const bActivity = b.thread?.lastActivityAt ?? b.task?.completedAt ?? b.task?.startedAt ?? b.task?.createdAt ?? b.session?.lastActivatedAt ?? 0;
      return bActivity - aActivity;
    });
    // A thread leaves the live list three ways, and each is reversible: snoozed
    // until a time that passes on its own, settled by hand, or archived. Only
    // the live rows compete for attention; the rest sit in collapsed groups.
    const nowTs = Date.now();
    const isSnoozed = (row: ChatSidebarRow) => !row.thread?.archived && !row.thread?.settledAt
      && typeof row.thread?.snoozedUntil === 'number' && row.thread.snoozedUntil > nowTs;
    const isSettled = (row: ChatSidebarRow) => !row.thread?.archived && Boolean(row.thread?.settledAt);
    // One thread list, drawn once per worktree when the project has worktrees.
    // `key` scopes the settled/snoozed/archived toggles to that list.
    const buildThreadList = (rows: ChatSidebarRow[], key: string) => {
      const liveChatRows = rows.filter((row) => !row.thread?.archived && !isSettled(row) && !isSnoozed(row));
      // Pinned threads stay on top, working or not.
      const pinnedChatRows = liveChatRows.filter((row) => row.thread?.pinned);
      const unpinnedChatRows = liveChatRows.filter((row) => !row.thread?.pinned);
      const workingChatRows = unpinnedChatRows.filter((row) => row.status === 'working');
      const idleChatRows = unpinnedChatRows.filter((row) => row.status !== 'working');
      const settledChatRows = rows.filter(isSettled);
      const snoozedChatRows = rows.filter(isSnoozed);
      const archivedChatRows = rows.filter((row) => row.thread?.archived);
      const archivedOpen = openArchivedGroups.has(key);
      const settledOpen = openSettledGroups.has(key);
      const snoozedOpen = openSnoozedGroups.has(key);
      const threadListEntries: ThreadListEntry[] = [
        ...pinnedChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })),
        ...(workingChatRows.length > 0 ? [
          {
            kind: 'label' as const,
            group: 'working' as const,
            path: key,
            open: true,
            text: `Working (${workingChatRows.length})`,
          } satisfies ThreadListEntry,
          ...workingChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })),
        ] : []),
        ...idleChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })),
        ...(settledChatRows.length > 0 ? [
          {
            kind: 'label' as const,
            group: 'settled' as const,
            path: key,
            open: settledOpen,
            text: settledOpen ? `Hide settled (${settledChatRows.length})` : `Settled (${settledChatRows.length})`,
          } satisfies ThreadListEntry,
          ...(settledOpen ? settledChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })) : []),
        ] : []),
        ...(snoozedChatRows.length > 0 ? [
          {
            kind: 'label' as const,
            group: 'snoozed' as const,
            path: key,
            open: snoozedOpen,
            text: snoozedOpen ? `Hide snoozed (${snoozedChatRows.length})` : `Snoozed (${snoozedChatRows.length})`,
          } satisfies ThreadListEntry,
          ...(snoozedOpen ? snoozedChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })) : []),
        ] : []),
        ...(archivedOpen ? archivedChatRows.map((row): ThreadListEntry => ({ kind: 'row', row })) : []),
      ];
      return { key, rows, live: liveChatRows, archived: archivedChatRows, archivedOpen, entries: threadListEntries };
    };
    type ThreadList = ReturnType<typeof buildThreadList>;
    // Worktree grouping: every agent, terminal and thread is listed under the
    // worktree it works in; tools (editor, previewâ€¦) stay at the project level.
    // Every project has its master row, even before git has answered (or when
    // it is not a git repo), so its agents and terminals always list under it.
    const loadedWorktreeRows = projectId ? allWorktreeLists[projectId] ?? [] : [];
    const projectWorktreeRows = loadedWorktreeRows.length > 0
      ? loadedWorktreeRows
      : projectId && p.path ? [mainWorktreeRow(p.path)] : [];
    const groupByWorktree = projectWorktreeRows.length > 0;
    const ownerPath = (path: string | null | undefined) =>
      worktreeForPath(projectWorktreeRows, path)?.path ?? projectWorktreeRows[0]?.path ?? '';
    const threadListFor = (worktreePath: string, isMain: boolean) =>
      buildThreadList(
        chatRows.filter((row) => ownerPath(row.thread?.worktree?.path) === worktreePath),
        isMain ? p.path : `${p.path}::${worktreePath}`,
      );
    const sidebarSessions = projectSessions.filter((session) =>
      isAgentSession(session) && !session.threadHosted && !findSubagentByChildSessionId(session.id),
    );
    const sessionsFor = (worktreePath: string) =>
      sidebarSessions.filter((session) => ownerPath(session.worktree?.path ?? session.cwd) === worktreePath);
    const listChats = projectId ? listProjectListChatRecords(projectId, standaloneRecords) : [];
    const archivedListChats = projectId ? listArchivedProjectListChatRecords(projectId, standaloneRecords) : [];
    // Where a new chat works: the project folder, an existing worktree, or a
    // new worktree made for it (a project worktree: listed here, never swept).
    const chatMenuKey = `chat-menu:${p.workspaceId}:${p.path}`;
    const showChatMenu = activeMenuKey === chatMenuKey;
    const chatWorktrees = projectWorktreeRows.filter((row) => !row.is_main && !row.missing);
    const startListChat = async (where: 'main' | 'new' | string) => {
      setActiveMenuKey(null);
      if (!projectId || !p.path) return;
      if (!isExpanded) toggleProjectExpanded(p.path);
      let cwd = projectWorktreeRows.find((row) => row.is_main)?.path ?? p.path;
      if (where === 'new') {
        try {
          const result = await createProjectWorktree({ projectId, name: chatWorktreeName(), note: 'Created for a project chat.' });
          if (result.warning) showToast(result.warning, 'warning', 6000);
          await refreshProjectWorktrees(projectId, p.path);
          cwd = result.worktree.path;
          showToast(`Created worktree ${result.worktree.name} on ${result.worktree.branch ?? 'a detached HEAD'}`, 'success', 3000);
        } catch (error) {
          showToast(`Could not create a worktree for the chat: ${error instanceof Error ? error.message : String(error)}`, 'error', 6000);
          return;
        }
      } else if (where !== 'main') {
        cwd = where;
      }
      const record = createProjectListChat(projectId, cwd);
      await openListChat(p, projectId, record.id);
    };
    const mainThreadList = buildThreadList(chatRows, p.path);
    const isPinnedProject = Boolean(p.path) && pinnedProjects.has(normalizeProjectPath(p.path));
    const hasOpenContents = projectSessions.length > 0 || projectRooms.length > 0 || allProjectTasks.length > 0;
    const hasContents = hasOpenContents || chatRows.length > 0 || Boolean(p.path);
    const isExpanded = p.path ? expandedProjects.has(p.path) : false;
    // With only the main checkout there is nothing to choose between, so its
    // agents list straight under the project and its actions move to this row.
    const singleWorktree = projectWorktreeRows.length === 1 && projectWorktreeRows[0].is_main && !projectWorktreeRows[0].missing;
    const canLaunchAgent = singleWorktree && currentInteractionMode === 'cli' && projectId !== null && projectId === activeProjId;
    const canStartThread = singleWorktree && currentInteractionMode === 'chat' && projectId !== null;
    const showChatActions = Boolean(projectId && p.path && currentInteractionMode === 'cli');
    const highlightProject = p.isActive && !openProjectChat;
    // Other open tools (Editor, Browser…) are icons on the project row.
    const rowRooms = currentInteractionMode === 'cli' && (p.isActive || isExpanded)
      ? projectRooms.filter((room) => !ROOMS_WITHOUT_ROW_ICON.has(room))
      : [];
    const agentCount = projectSessions.filter(isAgentSession).length;
    const plusIcon = (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
    );
    const itemIndex = projectItems.findIndex(
      (item) => item.workspaceId === p.workspaceId && item.path === p.path,
    );
    const canMoveUp = itemIndex > 0;
    const canMoveDown = itemIndex >= 0 && itemIndex < projectItems.length - 1;

    const projectMenuKey = `proj-menu:${p.workspaceId}:${p.path}`;
    const showOptionsMenu = activeMenuKey === projectMenuKey;

    const renderOpenRoomRow = (
      room: string,
      label: string,
      icon: ReactNode,
      detail?: string | null,
      hover = `${label}: open`,
      key = room,
      busy = false,
    ) => {
      const roomState = projectId === activeProjId ? currentLayout.rooms.find((item) => item.id === room) : null;
      const minimized = roomState?.minimized ?? false;
      const hovered = projectId === activeProjId && hoveredRoom === room;
      const expanded = projectId === activeProjId && currentLayout.expandedRoom === room;
      const minimizeOp: RoomOp = minimized ? 'restore' : 'minimize';
      return (
        <div key={key} className={`project-process-entry${hovered ? ' is-hovered-room' : ''}`}>
          <button
            type="button"
            className="project-process-row"
            onClick={() => openRoom(p.workspaceId, p.path, room).catch(console.error)}
            title={hover}
          >
            <span className={`project-process-icon${busy ? ' busy' : ''}`} aria-hidden="true">{icon}</span>
            <span className="project-process-name">{label}</span>
            {detail && <span className="project-process-detail">{detail}</span>}
          </button>
          <div className="project-process-actions">
            {!isFullscreenRoom(room) && (
              <button
                type="button"
                className="project-process-action"
                onClick={() => openRoom(p.workspaceId, p.path, room, expanded ? 'collapse' : 'expand').catch(console.error)}
                title={expanded ? `Restore ${label} to the split grid` : `Expand ${label} to the full stage`}
                aria-label={expanded ? `Restore ${label} to the split grid` : `Expand ${label} to the full stage`}
              >
                <Glyph>
                  {expanded ? (
                    <>
                      <path d="M4 14h6v6M20 10h-6V4" />
                      <path d="m10 14-7 7m11-11 7-7" />
                    </>
                  ) : (
                    <>
                      <path d="M15 3h6v6M9 21H3v-6" />
                      <path d="m21 3-7 7M3 21l7-7" />
                    </>
                  )}
                </Glyph>
              </button>
            )}
            <button
              type="button"
              className="project-process-action"
              onClick={() => openRoom(p.workspaceId, p.path, room, minimizeOp).catch(console.error)}
              title={`${minimized ? 'Restore' : 'Minimize'} ${label}`}
              aria-label={`${minimized ? 'Restore' : 'Minimize'} ${label}`}
            >
              <Glyph>{minimized ? <rect x="5" y="5" width="14" height="14" rx="2" /> : <path d="M5 12h14" />}</Glyph>
            </button>
            <button
              type="button"
              className="project-process-action danger"
              onClick={() => openRoom(p.workspaceId, p.path, room, 'close').catch(console.error)}
              title={`Close ${label}`}
              aria-label={`Close ${label}`}
            >
              <Glyph><path d="M5 5l14 14M19 5L5 19" /></Glyph>
            </button>
          </div>
        </div>
      );
    };

    // The DeepSeek panel is an agent without a terminal. Its row lists under the
    // worktree it works in â€” the main checkout or one of the user's own â€” like
    // every other agent's, instead of floating above them at project level.
    const deepSeekRoot = projectId && p.path && deepSeekIsRunning
      ? deepSeekPanelRoot(deepSeekPlacementState, projectId, p.path)
      : null;
    const renderDeepSeekRow = (worktreePath: string): ReactNode => {
      if (!deepSeekRoot || !p.path || ownerPath(deepSeekRoot) !== worktreePath) return null;
      const name = deepSeekAgentName(deepSeekRoot, projectSessions.map((s) => s.agentName ?? '').filter(Boolean));
      return renderOpenRoomRow(
        'deepseek',
        name,
        <AgentBrandMark command="dsh" name="DeepSeek Harness" />,
        'DeepSeek Harness',
        `${name}: DeepSeek Harness, running`,
      );
    };

    // Thread rows for one list; `emptyText` null draws nothing when it is empty.
    const renderThreadList = (list: ThreadList, emptyText: string | null): ReactNode => (
      <>
        {list.rows.length === 0 ? (emptyText === null ? null : (
        <span className="project-threads-empty">{emptyText}</span>
      )) : (
        <div className="project-thread-list">
          {list.live.length === 0 && (
            <span className="project-threads-empty">No active threads</span>
          )}
          {list.entries.map((entry) => {
            if (entry.kind === 'label') {
              return (
                <button
                  key={`thread-group-${entry.group}`}
                  type="button"
                  className={`project-threads-archived-toggle${entry.open ? ' open' : ''}`}
                  onClick={() => {
                    if (entry.group !== 'working') toggleThreadGroup(entry.path, entry.group);
                  }}
                  aria-expanded={entry.open}
                >
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 6 15 12 9 18" />
                  </svg>
                  <span>{entry.text}</span>
                </button>
              );
            }
            const row = entry.row;
            const isSelected = row.thread?.id === activeThreadId;
            const terminalSession = row.session
              ?? (row.task?.assignedSessionId != null ? sessionById.get(row.task.assignedSessionId) ?? null : null);
            return (
              <Fragment key={row.id}>
              <div className={`project-thread-row-wrap${isSelected ? ' selected' : ''}${row.thread?.archived ? ' archived' : ''}`}>
                <button
                  type="button"
                  className={`project-thread-row status-${row.status}${dragThreadId === row.id ? ' dragging' : ''}${dropBeforeId === row.id ? ' drop-before' : ''}`}
                  data-thread-id={row.id}
                  onClick={() => void openChatThread(p.workspaceId, p.path, row)}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    dragRef.current = {
                      startX: event.clientX,
                      startY: event.clientY,
                      armed: false,
                      threadId: row.id,
                    };
                    setDragThreadId(row.id);
                  }}
                  title={`${row.title} Â· ${row.provider} Â· ${row.model} Â· ${chatStatusLabel(row.status)}`}
                >
                  <span className="project-thread-copy">
                    <span className="project-thread-title-line">
                      <strong>{row.title || 'New conversation'}</strong>
                      {row.thread?.pinned && (
                        <PinIcon variant="mark" size={11} className="project-thread-pin" label="Pinned thread" />
                      )}
                    </span>
                    <span className="project-thread-meta">
                      <span className="project-thread-status" aria-hidden="true" />
                      <span className="project-thread-provider" title={`${row.provider} Â· ${row.model}`}>
                        {row.provider} Â· {row.model}
                      </span>
                      <span className="project-thread-meta-sep" aria-hidden="true">Â·</span>
                      <span className="project-thread-state">{chatStatusLabel(row.status)}</span>
                    </span>
                  </span>
                  {row.unreadCount > 0 && <span className="project-thread-unread" title={`${row.unreadCount} unread`} />}
                </button>
                {row.thread && (
                  <div className="project-thread-actions">
                    <button
                      type="button"
                      className="project-thread-action-btn"
                      onClick={(event) => {
                        event.stopPropagation();
                        setThreadMenuId((current) => current === row.thread?.id ? null : row.thread?.id ?? null);
                      }}
                      title="Thread actions"
                      aria-label={`Actions for ${row.title}`}
                      aria-expanded={threadMenuId === row.thread.id}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="12" cy="5" r="2" />
                        <circle cx="12" cy="12" r="2" />
                        <circle cx="12" cy="19" r="2" />
                      </svg>
                    </button>
                    {threadMenuId === row.thread.id && (
                      <div className="project-thread-action-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleChatThreadPinned(row.thread!.id);
                            setThreadMenuId(null);
                          }}
                        >
                          {row.thread.pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={(event) => {
                            event.stopPropagation();
                            setChatThreadArchived(row.thread!.id, !row.thread!.archived);
                            setThreadMenuId(null);
                          }}
                        >
                          {row.thread.archived ? 'Unarchive' : 'Archive'}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={(event) => {
                            event.stopPropagation();
                            setChatThreadSettled(row.thread!.id, !row.thread!.settledAt);
                            setThreadMenuId(null);
                          }}
                        >
                          {row.thread.settledAt ? 'Un-settle' : 'Settle'}
                        </button>
                        {row.thread.snoozedUntil ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={(event) => {
                              event.stopPropagation();
                              setChatThreadSnoozed(row.thread!.id, null);
                              setThreadMenuId(null);
                            }}
                          >
                            Wake now
                          </button>
                        ) : CHAT_SNOOZE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            role="menuitem"
                            onClick={(event) => {
                              event.stopPropagation();
                              setChatThreadSnoozed(row.thread!.id, Date.now() + preset.ms);
                              setThreadMenuId(null);
                            }}
                          >
                            Snooze Â· {preset.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          role="menuitem"
                          className="danger"
                          onClick={(event) => {
                            event.stopPropagation();
                            if (window.confirm(`Delete â€œ${row.thread?.title ?? 'this thread'}â€?`)) {
                              const { id: threadId, projectId: threadProjectId } = row.thread!;
                              const worktree = worktreeOnlyUsedByThread(threadId);
                              const removeWorktree = worktree !== null && window.confirm(
                                `Delete the thread's worktree too?\n\n${worktree.branch}\n\nThe branch and its commits are kept, and Git won't delete unsaved changes. Cancel leaves the worktree to your cleanup rules.`,
                              );
                              if (closeChatThread(threadId) && worktree && removeWorktree) {
                                void removeThreadWorktree(threadProjectId, worktree).then((removed) => {
                                  if (removed) showToast(`Deleted the worktree. Branch ${worktree.branch} was kept.`, 'success', 4000);
                                  else showToast(`Kept the worktree at ${worktree.path}. It has unsaved changes or is still in use.`, 'warning', 10000);
                                });
                              }
                            }
                            setThreadMenuId(null);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {terminalSession && (
                  <button
                    type="button"
                    className="project-thread-terminal-btn"
                    onClick={() => void openRoom(p.workspaceId, p.path, `agent:${terminalSession.id}`)}
                    title="Open agent terminal"
                    aria-label={`Open terminal for ${row.agentName}`}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="4 17 10 11 4 5" />
                      <line x1="12" y1="19" x2="20" y2="19" />
                    </svg>
                  </button>
                )}
              </div>
              </Fragment>
            );
          })}
          {list.archived.length > 0 && (
            <button
              type="button"
              className={`project-threads-archived-toggle${list.archivedOpen ? ' open' : ''}`}
              onClick={() => toggleArchivedGroup(list.key)}
              aria-expanded={list.archivedOpen}
            >
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="9 6 15 12 9 18" />
              </svg>
              <span>{list.archivedOpen ? 'Hide archived' : `Archived (${list.archived.length})`}</span>
            </button>
          )}
        </div>
      )}
      </>
    );

    // One running session (agent or shell) as a sidebar row.
    const visibleProjectSessionIds = new Set(projectSessions.map((s) => s.id));
    const renderSessionRow = (session: TerminalSessionInfo): ReactNode => {
      const isAgent = isAgentSession(session);
      // Child agents attached to a visible parent structured chat render
      // indented under that parent via `<SessionChatChildren>` instead of
      // duplicating as a top-level sibling row.
      if (isAgent && (session.threadHosted || findSubagentByChildSessionId(session.id) !== null || isTrackedChildOfAny(session.id, visibleProjectSessionIds))) {
        return null;
      }
      const name = isAgent ? getSessionPromptTargetLabel(session, projectSessions) : session.title;
      const task = getSessionPaneDisplayTitle(session, projectSessions);
      // An agent is listed like the DeepSeek row: its name, then what it
      // is. The task it is on moves to the hover text.
      const agentType = isAgent ? getAgentDisplayName(session.agentPreset) : null;
      const detail = agentType ?? task;
      const state = session.isExecuting ? 'working' : 'running';
      const hover = [name, agentType, task && task !== name ? task : null, state]
        .filter(Boolean)
        .join(': ');
      const row = renderOpenRoomRow(
        isAgent ? `agent:${session.id}` : 'terminal', name,
        isAgent
          ? <><AgentBrandMark command={session.agentPreset} name={name} /><ChatUnreadDot sessionId={session.id} /></>
          : ROOM_GLYPHS.terminal,
        detail !== name ? detail : null, hover, String(session.id), session.isExecuting,
      );
      if (!isAgent) return row;
      return (
        <Fragment key={`agent-group-${session.id}`}>
          {row}
          <SessionChatChildren sessionId={session.id} />
        </Fragment>
      );
    };

    return (
      <div key={`${p.workspaceId}-${p.path}`} className="project-sidebar-entry">
        <div
          data-project-path={p.path}
          className={`project-sidebar-card${highlightProject ? ' active' : ''}${isExpanded ? ' expanded' : ''}`}
          onClick={() => {
            const now = Date.now();
            const last = lastCardClickRef.current;
            lastCardClickRef.current = { path: p.path, at: now };
            if (last.path === p.path && now - last.at < DOUBLE_TAP_MS) return;
            void handleOpen(p.workspaceId, p.path).catch((error) => {
              showToast(error instanceof Error ? error.message : String(error), 'error');
            });
          }}
          onDoubleClick={(e) => {
            e.preventDefault();
            if (p.path) toggleProjectExpanded(p.path);
          }}
        >
          <div className="project-sidebar-card-avatar" title={p.name}>
            <ProjectIconBadge icon={projectIcon} size={18} />
          </div>

          <div className="project-sidebar-card-info">
            <div className="project-sidebar-card-name-row">
              {renamingProjectPath === p.path ? (
                <input
                  ref={projectRenameInputRef}
                  className="project-sidebar-card-name-input"
                  value={renamingProjectName}
                  maxLength={255}
                  aria-label={`Rename ${p.name}`}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => setRenamingProjectName(event.target.value)}
                  onBlur={(event) => void saveProjectRename(p.path, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') {
                      setRenamingProjectPath(null);
                      setRenamingProjectName('');
                    }
                  }}
                />
              ) : (
                <span className="project-sidebar-card-name" title={p.name}>{p.name}</span>
              )}
              {p.path && hasContents && (
                <button
                  type="button"
                  className={`project-disclosure-btn${isExpanded ? ' open' : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleProjectExpanded(p.path);
                  }}
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${p.name}`}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 6 15 12 9 18" />
                  </svg>
                </button>
              )}
              {isPinnedProject && (
                <PinIcon variant="mark" size={12} label="Pinned project" />
              )}
              {!isExpanded && <ProjectChatUnreadDot sessionIds={projectSessions.map((session) => session.id)} />}
              {p.isActive && (
                <span className="project-active-dot" role="img" aria-label="Active project" title="Active project" />
              )}
            </div>

          </div>

          {rowRooms.length > 0 && (
            <div className="project-card-rooms" onClick={(e) => e.stopPropagation()}>
              {rowRooms.map((room) => {
                const label = room === 'preview' ? 'Browser' : TOOL_ROW_LABELS[room] ?? room.charAt(0).toUpperCase() + room.slice(1);
                return (
                  <button
                    key={room}
                    type="button"
                    className={`hud-card-action-btn${projectId === activeProjId && hoveredRoom === room ? ' is-hovered-room' : ''}`}
                    onClick={() => openRoom(p.workspaceId, p.path, room).catch(console.error)}
                    title={`${label}: ${room === 'preview' ? 'running' : 'open'}`}
                    aria-label={`Show ${label} in ${p.name}`}
                  >
                    <span className="project-card-room-glyph" aria-hidden="true">{ROOM_GLYPHS[room] ?? DEFAULT_ROOM_GLYPH}</span>
                  </button>
                );
              })}
            </div>
          )}
          {!isExpanded && agentCount > 0 && (
            <span className="project-card-count" title={`${agentCount} agent${agentCount === 1 ? '' : 's'}`}>{agentCount}</span>
          )}

          {archivedListChats.length > 0 && (
            <ProjectArchivedChatsButton
              projectName={p.name}
              records={archivedListChats}
              onRestored={() => {
                if (p.path && !isExpanded) toggleProjectExpanded(p.path);
              }}
            />
          )}

          {/* Action Buttons: Three Dots Menu */}
          <div className={`project-card-actions hud-menu-container${showOptionsMenu ? ' has-active-menu' : ''}`} onClick={(e) => e.stopPropagation()}>
            {canLaunchAgent ? (
              <AgentQuickAdd
                className="hud-card-action-btn"
                title={`New terminal agent in ${p.name}`}
                launchFrom={projectWorktreeRows[0].path}
                icon={ROOM_GLYPHS.terminal}
              />
            ) : projectId && !showChatActions && (canStartThread || !singleWorktree) && (
              <button
                type="button"
                className="hud-card-action-btn"
                onClick={() => {
                  if (p.path && !isExpanded) toggleProjectExpanded(p.path);
                  if (canStartThread) {
                    setActiveWorktree(projectId, null);
                    void openChatThread(p.workspaceId, p.path, null);
                  } else {
                    openCreateWorktree(projectId, null, undefined, { id: projectId, name: p.name, root_path: p.path! });
                  }
                }}
                title={canStartThread ? 'New thread' : 'Create worktree'}
                aria-label={`${canStartThread ? 'New thread' : 'Create worktree'} in ${p.name}`}
              >
                {plusIcon}
              </button>
            )}
            {showChatMenu && (
              <div className="hud-options-menu" role="menu" aria-label={`Chat worktrees in ${p.name}`}>
                <div className="hud-options-menu-label">New thread in a worktree</div>
                {chatWorktrees.map((worktree) => (
                  <button
                    key={worktree.path}
                    type="button"
                    className="hud-options-menu-item"
                    role="menuitem"
                    title={worktree.path}
                    onClick={() => void startListChat(worktree.path)}
                  >
                    <span>{worktree.name}{worktree.branch && worktree.branch !== worktree.name ? ` · ${worktree.branch}` : ''}</span>
                  </button>
                ))}
                <button type="button" className="hud-options-menu-item" role="menuitem" onClick={() => void startListChat('new')}>
                  <span>New worktree</span>
                </button>
              </div>
            )}
            <button
              type="button"
              className="hud-card-action-btn hud-options-trigger"
              onClick={() => setActiveMenuKey(showOptionsMenu || showChatMenu ? null : projectMenuKey)}
              title="Project actions"
              aria-label={`Actions for ${p.name}`}
              aria-expanded={showOptionsMenu || showChatMenu}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="12" cy="5" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="12" cy="19" r="2" />
              </svg>
            </button>

            {showOptionsMenu && (
              <div className="hud-options-menu" role="menu">
                {showChatActions && (
                  <button type="button" className="hud-options-menu-item" role="menuitem" onClick={() => setActiveMenuKey(chatMenuKey)}>
                    <span>New thread in a worktree</span>
                  </button>
                )}
                <button
                  type="button"
                  className="hud-options-menu-item"
                  role="menuitem"
                  disabled={!canMoveUp}
                  onClick={() => {
                    handleMoveProject(p, 'up');
                    setActiveMenuKey(null);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </svg>
                  <span>Move Up</span>
                </button>

                <button
                  type="button"
                  className="hud-options-menu-item"
                  role="menuitem"
                  disabled={!canMoveDown}
                  onClick={() => {
                    handleMoveProject(p, 'down');
                    setActiveMenuKey(null);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <polyline points="19 12 12 19 5 12" />
                  </svg>
                  <span>Move Down</span>
                </button>

                <div className="hud-options-menu-divider" />

                <button
                  type="button"
                  className="hud-options-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setActiveMenuKey(null);
                    beginProjectRename(p);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
                  </svg>
                  <span>Rename Project</span>
                </button>

                {p.path && projectId && (
                  <>
                    <button
                      type="button"
                      className="hud-options-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setActiveMenuKey(null);
                        if (!isExpanded) toggleProjectExpanded(p.path);
                        openCreateWorktree(projectId, null, undefined, { id: projectId, name: p.name, root_path: p.path! });
                      }}
                    >
                      <span>Create worktree</span>
                    </button>
                    <button
                      type="button"
                      className="hud-options-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setActiveMenuKey(null);
                        navigator.clipboard.writeText(p.path)
                          .then(() => showToast('Path copied', 'success', 1500))
                          .catch(() => showToast('Could not copy the path', 'error'));
                      }}
                    >
                      <span>Copy path</span>
                    </button>
                    <div className="hud-options-menu-divider" />
                  </>
                )}

                {p.path && (
                  <>
                    <button
                      type="button"
                      className="hud-options-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setActiveMenuKey(null);
                        setProjectPinned(p.path, !isPinnedProject);
                      }}
                    >
                      <PinIcon variant={isPinnedProject ? 'off' : 'plain'} size={12} />
                      <span>{isPinnedProject ? 'Unpin Project' : 'Pin to Top'}</span>
                    </button>

                    <button
                      type="button"
                      className="hud-options-menu-item"
                      role="menuitem"
                      title="Hide from the list. Unhide it from the Projects menu."
                      onClick={() => {
                        setActiveMenuKey(null);
                        setProjectHidden(p.path, true);
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
                        <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
                        <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                        <line x1="2" y1="2" x2="22" y2="22" />
                      </svg>
                      <span>Hide Project</span>
                    </button>
                  </>
                )}

                <div className="hud-options-menu-divider" />

                <button
                  type="button"
                  className="hud-options-menu-item danger"
                  role="menuitem"
                  onClick={() => {
                    setActiveMenuKey(null);
                    void handleRemoveProject(p);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                  <span>Remove from Project List</span>
                </button>
              </div>
            )}
            {showChatActions && (
              <div className="project-chat-actions">
                <button
                  type="button"
                  className="hud-card-action-btn"
                  onClick={() => void startListChat('main')}
                  title={`New thread in ${p.name}`}
                  aria-label={`New thread in ${p.name}`}
                >
                  {plusIcon}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Expanded Contents */}
        {isExpanded && p.path && (
          <div className="project-contents">
            {projectId && groupByWorktree && (currentInteractionMode === 'chat' || sidebarSessions.length > 0 || deepSeekIsRunning || listChats.length === 0) && (
              <ProjectWorktreeList
                projectId={projectId}
                rootPath={p.path}
                sessions={sidebarSessions}
                threads={storedThreads}
                emptyText={currentInteractionMode === 'chat' ? 'No threads yet' : 'Nothing open in this project'}
                newItemLabel="New thread here"
                onNewItem={currentInteractionMode === 'chat' ? (worktree) => {
                  setActiveWorktree(projectId, worktree.is_main ? null : worktree.path);
                  void openChatThread(p.workspaceId, p.path, null);
                } : undefined}
                // Agent mode: the agent launcher, aimed at this worktree. It
                // launches into the open project, so only that project gets it.
                renderNewItem={currentInteractionMode === 'cli' && projectId === activeProjId ? (worktree) => (
                  <AgentQuickAdd
                    className="project-thread-action-btn"
                    title={`New terminal agent in ${worktree.is_main ? worktree.branch ?? worktree.name : worktree.name}`}
                    launchFrom={worktree.path}
                    icon={(
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                    )}
                  />
                ) : undefined}
                renderChildren={(worktree) => {
                  if (currentInteractionMode === 'chat') {
                    const list = threadListFor(worktree.path, worktree.is_main);
                    return list.rows.length > 0 ? renderThreadList(list, null) : null;
                  }
                  const rows = sessionsFor(worktree.path);
                  const deepseekRow = renderDeepSeekRow(worktree.path);
                  return rows.length > 0 || deepseekRow
                    ? <>{rows.map(renderSessionRow)}{deepseekRow}</>
                    : null;
                }}
              />
            )}
            {currentInteractionMode === 'chat' && !groupByWorktree && (
              <div className="project-contents-section project-threads-section">
              <div className="project-contents-label project-threads-label">
                <span>Threads</span>
                <button
                  type="button"
                  className="project-new-thread-btn"
                  onClick={() => void openChatThread(p.workspaceId, p.path, null)}
                  title="New thread"
                  aria-label={`New thread in ${p.name}`}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </div>
              {renderThreadList(mainThreadList, 'No threads yet')}
            </div>
            )}
            {/* The CLI view lists rooms and sessions only, so tasks alone must
                not hide the empty state and leave a blank box. */}
            {currentInteractionMode === 'cli' && !groupByWorktree && projectRooms.length === 0 && sidebarSessions.length === 0 && (
              <div className="project-contents-empty">Nothing open in this project</div>
            )}
            {currentInteractionMode === 'cli' && !groupByWorktree && sidebarSessions.map(renderSessionRow)}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="projects-sidebar-panel">
      <div className={`projects-top-search with-actions${tools.length ? ' with-tools' : ''}`}>
        <div className="projects-search-field">
          <svg className="projects-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            className="projects-search-input"
            placeholder="Search chats"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search projects and chats"
            title={`Search projects, chat names and messages (${formatShortcutLabel(findShortcutKeys(useSettingsStore.getState().userShortcuts, 'searchChats'))})`}
          />
          {search && (
            <button type="button" className="projects-search-clear" onClick={() => setSearch('')} title="Clear search" aria-label="Clear search">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
        <button
          ref={sourceButtonRef}
          type="button"
          className={`projects-tool-btn projects-source-trigger${sourceMenuOpen || selectedScopes.length > 0 ? ' active' : ''}`}
          onClick={() => {
            setNewChatMenuOpen(false);
            setToolsMenuOpen(false);
            toggleSourceMenu();
          }}
          title={activeScopeSummary ? `Projects (${activeScopeSummary})` : 'Projects & filter'}
          aria-label={activeScopeSummary ? `Projects filter: ${activeScopeSummary}` : 'Projects and filter'}
          aria-haspopup="dialog"
          aria-expanded={sourceMenuOpen}
        >
          {singleScopedProject ? (
            <ProjectIconBadge icon={singleScopedProject.icon} size={15} />
          ) : selectedScopes.length === 1 && selectedScopes[0] === NO_PROJECT_SCOPE ? (
            <NoProjectGlyph size={15} />
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
            </svg>
          )}
          {selectedScopes.length > 1 && (
            <span className="projects-scope-badge">{selectedScopes.length}</span>
          )}
        </button>
        <button
          ref={newChatButtonRef}
          type="button"
          className={`projects-tool-btn${newChatMenuOpen ? ' active' : ''}`}
          onClick={(event) => {
            setSourceMenuOpen(false);
            setToolsMenuOpen(false);
            const target = newThreadTarget({
              shiftKey: event.shiftKey,
              selectedScopes,
              scopedProject: singleScopedProject,
              projects: scopePopoverProjects,
              activeProjectId: activeProjId,
            });
            if (!target) {
              setNewChatMenuOpen((current) => !current);
              return;
            }
            setNewChatMenuOpen(false);
            if (target === NO_PROJECT_SCOPE) newStandaloneStructuredChat();
            else void startNewChatInScopeProject(target);
          }}
          title={newThreadPlace
            ? `New thread in ${newThreadPlace}`
            : 'New thread (choose a project)\nShift+click: in the open project'}
          aria-label={newThreadPlace ? `New thread in ${newThreadPlace}` : 'New thread'}
          aria-haspopup={newThreadPlace ? undefined : 'menu'}
          aria-expanded={newChatMenuOpen}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        {tools.length > 0 && (() => {
          const activeTool = tools.find((tool) => tool.active);
          return (
            <button
              ref={toolsButtonRef}
              type="button"
              className={`projects-tool-btn${toolsMenuOpen || activeTool ? ' active' : ''}`}
              onClick={() => {
                setSourceMenuOpen(false);
                setNewChatMenuOpen(false);
                setToolsMenuOpen((current) => !current);
              }}
              title={activeTool ? `Tools (${activeTool.title} open)` : 'Tools (Tasks, Sketch, Library)'}
              aria-label="Tools"
              aria-haspopup="menu"
              aria-expanded={toolsMenuOpen}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
            </button>
          );
        })()}
      </div>
      {activeScopeSummary && (
        <div className="projects-scope-active-bar" role="status">
          <span className="projects-scope-active-chip">
            {singleScopedProject ? (
              <ProjectIconBadge icon={singleScopedProject.icon} size={13} />
            ) : selectedScopes.length === 1 && selectedScopes[0] === NO_PROJECT_SCOPE ? (
              <NoProjectGlyph size={12} />
            ) : null}
            <span className="projects-scope-active-name">{activeScopeSummary}</span>
          </span>
          <button
            type="button"
            className="projects-scope-active-clear"
            onClick={() => updateSelectedScopes([])}
            title="Show all projects"
            aria-label="Clear project filter"
          >
            Clear
          </button>
        </div>
      )}
      {/* Main Scrollable Body */}
      <div className={`projects-panel-body scrollable${query ? '' : ' is-docked'}`}>
        {(!query || visibleChats.length > 0) && (
          <StandaloneChatsSidebar
            records={visibleChats}
            searching={Boolean(query)}
            labels={chatLabels}
            projectIcons={projectIcons}
            groupByProject={groupByProject}
            snippets={Object.fromEntries(snippets)}
            searchText={query}
            worktreeByRecordId={worktreeNames}
            onOpenProject={(id, recordId) => {
              const owner = owners.get(id);
              if (owner) void openListChat(owner, id, recordId);
            }}
            onCreateProjectChat={(id) => {
              void startNewChatInProject(id);
            }}
          />
        )}

        {!query && (
          <div className="sidebar-bottom-stack">
            <BotsSidebar />
            <ArenaSidebar projects={knownProjects} activeId={activeProjId} names={owners} icons={projectIcons} />
          </div>
        )}

        {chatMatches.length > 0 && (
          <div className="projects-section-group" aria-label="Matching chats">
            <div className="projects-section-header">
              <span className="projects-section-title">Agents and threads</span>
            </div>
            <div className="project-flat-list">
              {chatMatches.map((match) => (
                <button key={match.key} type="button" className="projects-chat-match" onClick={match.open} title={match.title}>
                  <span>{match.title}</span>
                  {match.where && <small>{match.where}</small>}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Global Empty Search State */}
        {query && !visibleChats.length && chatMatches.length === 0 && (
          <div className="projects-empty-state">
            <p className="projects-empty-title">No chats match "{search}"</p>
            <button type="button" className="projects-empty-action-btn" onClick={() => setSearch('')}>
              Clear Search
            </button>
          </div>
        )}
      </div>
      <ProjectsScopePopover
        open={sourceMenuOpen}
        position={sourceMenuPosition}
        anchorRef={sourceButtonRef}
        projects={scopePopoverProjects}
        hiddenProjects={hiddenProjectItems.map((hp) => ({ workspaceId: hp.workspaceId, name: hp.name, path: hp.path }))}
        noProjectChatCount={noProjectChatCount}
        selectedScopes={selectedScopes}
        groupByProject={groupByProject}
        onClose={() => setSourceMenuOpen(false)}
        onSelectScope={handleSelectScope}
        onToggleGroupByProject={toggleGroupByProject}
        onOpenProjectWorkspace={(project) => {
          void handleOpen(project.workspaceId, project.path).catch((error) => {
            showToast(error instanceof Error ? error.message : String(error), 'error');
          });
        }}
        onTogglePinProject={(path, pinned) => setProjectPinned(path, pinned)}
        onRenameProject={(project, nextName) => {
          void saveProjectRename(project.path, nextName);
        }}
        onCreateWorktree={(project) => {
          if (!project.projectId || !project.path) return;
          openCreateWorktree(project.projectId, null, undefined, {
            id: project.projectId,
            name: project.name,
            root_path: project.path,
          });
        }}
        onCopyPath={(path) => {
          navigator.clipboard.writeText(path)
            .then(() => showToast('Path copied', 'success', 1500))
            .catch(() => showToast('Could not copy the path', 'error'));
        }}
        onHideProject={(path) => setProjectHidden(path, true)}
        onUnhideProject={(path) => setProjectHidden(path, false)}
        onUnhideAllProjects={unhideAllProjects}
        onRemoveProject={(project) => {
          void handleRemoveProject({
            workspaceId: project.workspaceId,
            name: project.name,
            path: project.path,
            isActive: project.isActive,
          });
        }}
        onChooseSource={chooseProjectSource}
      />
      <NewChatTargetPopover
        open={newChatMenuOpen}
        anchorRef={newChatButtonRef}
        projects={scopePopoverProjects}
        scopedProjectId={scopedProjectId}
        onClose={() => setNewChatMenuOpen(false)}
        onSelectNoProject={() => {
          newStandaloneStructuredChat();
        }}
        onSelectProject={(project) => {
          void startNewChatInScopeProject(project);
        }}
        onOpenAddProject={() => chooseProjectSource('folder')}
      />
      <WorkspaceToolsPopover
        open={toolsMenuOpen}
        anchorRef={toolsButtonRef}
        tools={tools}
        onClose={() => setToolsMenuOpen(false)}
      />
    </div>
  );
}
