import { Activity, Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { isWebkitGtk, viewTransitionsReliable } from '$lib/utils/tauri';
import TitleBar from './TitleBar.tsx';
import { useAction } from '$lib/react/useAction';
import { useStore } from '$lib/react/useStore';
import { isModalOpen } from '$lib/react/useModalFocus';
import { get } from '$lib/stores/storeCompat';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';
import FileExplorer from '$lib/components/explorer/FileExplorer.tsx';
import ProblemsPanel from '$lib/components/problems/ProblemsPanelLazy.tsx';
import SearchPanel from '$lib/components/explorer/SearchPanel.tsx';
import SourceControl from '$lib/components/explorer/SourceControl.tsx';
import SnapshotsPanel from './SnapshotsPanel.tsx';
import { SubagentSidebarSwitcher } from './SubagentSidebarSwitcher';
import TerminalSnippetsPanel from '$lib/components/explorer/TerminalSnippetsPanel.tsx';
import ProjectHUD from '$lib/components/workspace/ProjectHUD.tsx';
import { CreateWorktreeDialog } from '$lib/components/workspace/CreateWorktreeModal';
import { openIssuesRequest } from '$lib/stores/tasks';

import { workingRootFor } from '$lib/stores/projectWorktrees';
import TerminalPanel, { terminalTabActions } from '$lib/components/terminal/TerminalPanel.tsx';
import { splitOf, terminalSplits as terminalSplitsStore } from '$lib/components/terminal/terminalSplits';
import TerminalPane from '$lib/components/terminal/TerminalPane.tsx';
import FloatingPromptBar from '$lib/components/terminal/FloatingPromptBar.tsx';
import { type ToolMenuGroup } from '$lib/components/layout/ToolsMenu.tsx';
import { HolidaySnow, PanelSnow } from '$lib/components/shared/HolidaySnow';
import AgentQuickAdd, { type LauncherItem } from '$lib/components/shared/AgentQuickAdd';
import EmptyStage from '$lib/components/workspace/EmptyStage';
import { openProjectOnBlankThread } from '$lib/stores/defaultChat';
import {
  getSplitPaneStyle,
  getSplitStageStyle,
  resolvePreset,
  splitColumnCount,
  splitPaneSpansRow,
  splitUsesTwoRows,
  type SplitPresetId,
} from '$lib/components/layout/split-layout';
import { useTitleBarSlots } from '$lib/components/layout/titleBarSlots';

import { AgentBrandMark } from '$lib/components/shared/useAgentBrand.tsx';
import { AgentRoomFooter, AgentRoomHeader } from '$lib/components/layout/AgentRoomChrome.tsx';
import AgentPanelImages from '$lib/components/orchestrator/AgentPanelImages.tsx';
import UsageCounter from '$lib/components/usage/UsageCounter.tsx';
import UsagePanel from '$lib/components/usage/UsagePanel.tsx';
import ContainersPanel from '$lib/components/containers/ContainersPanelLazy.tsx';
import DbExplorerPanel from '$lib/components/db/DbExplorerPanelLazy.tsx';
import HttpClientPanel from '$lib/components/http/HttpClientPanelLazy.tsx';
import ToolboxPanel from '$lib/components/toolbox/ToolboxPanelLazy.tsx';
import TasksPanel from '$lib/components/workspace/TasksPanelLazy.tsx';
import ChatModePanel from '$lib/components/workspace/ChatModePanel.tsx';
import {
  createProjectListChat,
  emptyOrNewProjectListChat,
  noProjectTerminalFolder,
  prewarmStandaloneStructuredChat,
  topProjectListChat,
} from '$lib/services/structured-chat/standalone-structured';
import { openStandaloneWorkspace } from '$lib/services/standalone-chat';
import StandaloneChatPanel from '$lib/components/workspace/StandaloneChatPanel.tsx';
import ProjectListChatPanel from '$lib/components/workspace/ProjectListChatPanel.tsx';
import TerminalThreadHost from '$lib/components/workspace/TerminalThreadHost.tsx';
import { terminalThreadSessions } from '$lib/services/structured-chat/terminal-threads';
import BotsPanel from '$lib/components/bots/BotsPanel';
import BotBrowserPane from '$lib/components/bots/BotBrowserPane';
import ArenaPanel from './ArenaPanel';
import { arenaDraftId } from '$lib/stores/agentArena';
import { arenaOpen, botsOpen, closeBots, openBots, selectedBotId, startBotWatcher } from '$lib/services/bots/bots';
import { botBrowserOpen, botBrowserTabs, botBrowserWidth } from '$lib/stores/botBrowser';
import {
  closeStandaloneChat,
  dismissStandaloneChat,
  projectListChat,
  selectedStandaloneChatId,
  showProjectListChat,
  showStandaloneStructuredChat,
  standaloneChatOpen,
  newStandaloneStructuredChat, startStandaloneStructuredChat,
} from '$lib/stores/chatNavigation';
import { chatDiffReview } from '$lib/stores/chatDiffReview';
import { loadChatLayout, loadChatReview, newChatLayout, pageInOtherLayout, resolveChatLayout, saveChatLayout } from '$lib/stores/chatLayoutMemory';
import ChatDiffReview from '$lib/components/terminal/ChatDiffReview';
import { speakText } from '$lib/services/read-aloud';
import PreviewPanel from '$lib/components/preview/PreviewPanelLazy.tsx';
import MobilePanel, { MobilePanelFloatingHostLazy } from '$lib/components/mobile/MobilePanelLazy.tsx';
import { useShallow } from 'zustand/react/shallow';
import {
  useLayoutStore,
  rightDrawerToolOf,
  clampRightDrawerWidth,
  clampPreviewDrawerWidth,
  RIGHT_DRAWER_MAX_WIDTH,
  PREVIEW_DRAWER_MAX_WIDTH,
  STAGE_MIN_WIDTH,
  LEFT_PANEL_MIN_WIDTH,
  LEFT_PANEL_MAX_WIDTH,
  fitDrawerWidths,
} from '$lib/stores/zustand/layout';
import { useEditorStore } from '$lib/stores/zustand/editor';
import {
  toggleSidebar,
  setActiveView,
  openSettings,
  toggleSidebarTab,
  toggleEditorVisible,
  togglePreviewVisible,
  setPreviewDocked,
  toggleTerminal,
  toggleHttpVisible,
  toggleDbVisible,
  toggleContainersVisible,
  toggleToolboxVisible,
  RIGHT_DRAWER_TOOLS,
  rightSidebarVisible,
  rightSidebarTab as rightSidebarTabStore,
  openRightSidebar,
  openAgentSpawn,
  closeAgentSpawn,
  terminalRoomOpen as terminalRoomOpenStore,
  terminalTabRevealRequest,
  homeScreenOpen,
} from '$lib/stores/layout';
import {
  openProject,
  newFolderPromptOpen,
  cloneRepoPromptOpen,
} from '$lib/stores/workspace';
import { toggleCommandPalette, registerCommand } from '$lib/stores/commandpalette';
import { showToast } from '$lib/stores/notification';
import { saveActiveFile, formatActiveFile } from '$lib/stores/editor';
import { previewTabs, activePreviewTabId, selectPreviewBrowserTab, closePreviewBrowserTab } from '$lib/stores/preview';
import { chatOnScreen, previewOpenedBehind } from '$lib/stores/chatOnScreen';
import { getElectronBridge, isElectronRuntime } from '$lib/platform/bridge';
import { useSettingsStore } from '$lib/stores/zustand/settings';
import { appearance, findShortcutKeys, matchShortcut, speakAgentCompletions } from '$lib/stores/settings';
import { toggleFloatingSearch } from '$lib/stores/projectsearch';
import { closeUsagePanel } from '$lib/stores/usage';
import { interactionMode } from '$lib/stores/interactionMode';
import {
  claimStartupShell,
  setActiveTerminalProject,
  releaseStartupShellClaim,
  createTerminalSession,
  getActiveTerminalProjectId,
  isNoProjectTerminalId,
  noProjectTerminalId,
  activeSessionId,
  devActiveSessionId,
  getSessionPromptTargetLabel,
  getAgentDisplayName,
  isAgentSession,
  killSession,
  paneAssignments,
  setActiveSession,
  sessions as terminalSessions,
  devSessions as devTerminalSessions,
  allProjectSessions,
  projectTerminalStates,
  devProjectTerminalStates,
  commandHistory,
} from '$lib/stores/terminal';
import { toggleChatModeTranscription, toggleTerminalTranscription } from '$lib/services/transcription-hotkey';

import { startAppUpdateChecks } from '$lib/stores/zustand/updater';
import { clampHorizontalScroll } from '$lib/actions/clampHorizontalScroll';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog.tsx';
import type { ActiveView, LayoutState, SettingsTab, SidebarTab } from '$lib/types/layout';
import type { TerminalSessionInfo } from '$lib/stores/terminal';
import { toggleActiveTerminalChatView } from '$lib/services/terminal-chat';
import type { RightDrawerTool } from '$lib/stores/layout';
import SideChatPane from '$lib/components/terminal/SideChatPane';
import { useProjectPanelState } from '$lib/react/useProjectPanelState';
import { isVirtualStructuredPane, listStandaloneStructuredRecords, recordForPane, reopenLatestClosedChat, structuredSessions } from '$lib/services/structured-chat/session-store';
import { removeSideChat, sideChatOwner, sideChats, subagentSideChatBelongsTo } from '$lib/services/structured-chat/side-chats';
import { findSubagentByChildSessionId } from '$lib/services/structured-chat/mcp-subagents';
import { deriveSubagentTitle } from '$lib/services/structured-chat/subagent-title';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import { hoveredStageRoom, layoutControlCommand, publishLayoutSnapshot } from '$lib/stores/layoutControl';
import {
  captureStageToolReturnTarget,
  isFullscreenRoom,
  resolveStageExpansion,
  type StageToolReturnTarget,
} from './fullscreenRooms.ts';
import { deepSeekAgentName, deepSeekPanelRoot, deepSeekPlacements } from '$lib/services/deepseek-harness';
// openDailyNote removed
// toggleSketch removed
import { startAgentUpdateChecks } from '$lib/stores/agentUpdates';
import { startUsageContinue } from '$lib/services/structured-chat/usage-continue';
import { startUsageAccountSwitch } from '$lib/services/structured-chat/usage-account-switch';
import { startMessaging } from '$lib/services/messaging';
import './AppShell.css';

type AuxPanelId =
  | 'editor'
  | 'preview'
  | 'review'
  | 'http'
  | 'tasks'
  | 'fleet'
  | 'db'
  | 'containers'
  | 'toolbox'
  | 'env'
  | 'mobile'
  | 'sketch'
  | 'library'
  | 'deepseek';

type AgentRoomId = `agent:${number}`;

type RoomId = 'workspace' | 'terminal' | 'dev-terminal' | AuxPanelId | AgentRoomId;
type AmbientLayout = 'focus' | 'development' | 'gallery' | 'vibe' | 'preview';

type ActivityItem = {
  id: string;
  title: string;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
};

const ROOM_TITLES: Record<Exclude<RoomId, AgentRoomId>, string> = {
  workspace: 'Workspace',
  terminal: 'Terminal',
  'dev-terminal': 'Terminal',
  editor: 'Editor',
  preview: 'Browser',
  review: 'Changes',
  http: 'HTTP',
  tasks: 'Tasks',
  fleet: 'Sessions',
  db: 'Database',
  containers: 'Containers',
  toolbox: 'Toolbox',
  env: 'Environment',
  mobile: 'Mobile',
  sketch: 'Sketch',
  library: 'Library',
  deepseek: 'DeepSeek Harness',
};

function isAgentRoomId(id: RoomId): id is AgentRoomId {
  return id.startsWith('agent:');
}

/**
 * Narrow an arbitrary string to a `RoomId`. Restored arrangements come back from
 * localStorage, so the ids in them are untrusted and may also name a room this
 * build no longer has.
 *
 * A room that is valid but not currently open needs no filtering here — both
 * `splitRooms` and `activeRoom` already resolve against the open set, and the
 * effect that prunes closed rooms drops it on the next pass.
 */
function isKnownRoomId(id: string | null | undefined): id is RoomId {
  if (!id) return false;
  if (/^agent:\d{1,10}$/.test(id)) return true;
  return Object.prototype.hasOwnProperty.call(ROOM_TITLES, id);
}

// How many rooms Split will tile at once. Extra rooms stay open and reachable
// from the switcher, just not on stage. 12 rather than a smaller number because
// Split absorbed the Fleet grid, which had no cap — it wrapped and scrolled —
// so a hard ceiling here would be a regression for anyone running ten agents.
const SPLIT_MAX_PANES = 12;

// Up to this many panes are tiled to *fit* the viewport: exact column counts, no
// scrolling, every pane on screen. Past it the grid switches to a wrapping
// min-width track and scrolls vertically (what Fleet did), because forcing a
// dozen panes into one screen leaves each too short to read. The two regimes are
// different jobs — working in a few panes, versus watching many.
const SPLIT_FIT_PANES = 6;

// Project switch veil. SETTLE covers the double-rAF refit, the 80 ms atlas
// repaint and a full-screen TUI answering its SIGWINCH, so the stage is final
// before it shows. REVEAL must match `project-stage-in` in AppShell.css.
const PROJECT_SETTLE_MS = 80;
const PROJECT_REVEAL_MS = 140;

function getAgentRoomSessionId(id: AgentRoomId): number {
  return Number(id.slice('agent:'.length));
}

// Rooms whose live body must persist across focus switches: the personal
// terminal, the dev terminal, every running agent, and the preview browser.
// They're kept mounted in the stage and toggled by visibility rather than
// unmounted. For the terminals that protects the xterm's fit; for the preview
// it protects the iframes — unmounting threw away the loaded page, so every
// visit to another room and back reloaded whatever the user was looking at
// (and dropped any unsaved state inside it).
function isPersistentRoomId(id: RoomId): boolean {
  // Sketch owns an in-memory canvas document. Minimizing is only a visibility
  // change, so keep it mounted just like Preview; unmounting here used to
  // reconstruct the panel from an older delayed localStorage snapshot.
  // DeepSeek Harness is an iframe onto a live conversation, so the same rule
  // applies: hiding its room must not reload the page.
  return id === 'terminal' || id === 'dev-terminal' || id === 'preview' || id === 'sketch' || id === 'deepseek' || isAgentRoomId(id);
}

// The layout fields AppShell reads. Kept as one named union so both the
// selector-narrowed subscription and PANEL_VISIBILITY_KEYS stay in lockstep —
// if a field is added to one and not the other, the index at the read site fails
// to typecheck instead of silently widening the subscription.
// `agentSpawnOpen`/`envManagerOpen` live on the store's actions (not LayoutState),
// so they're named here too.
type ShellLayoutKeys =
  | 'sidebarVisible'
  | 'sidebarWidth'
  | 'sidebarTab'
  | 'activeView'
  | 'lastAuxView'
  | 'editorVisible'
  | 'editorSplitPreview'
  | 'previewVisible'
  | 'reviewVisible'
  | 'httpVisible'
  | 'tasksVisible'
  | 'fleetVisible'
  | 'dbVisible'
  | 'containersVisible'
  | 'toolboxVisible'
  | 'envVisible'
  | 'mobileVisible'
  | 'sketchVisible'
  | 'libraryVisible'
  | 'deepseekVisible'
  | 'agentSpawnOpen'
  | 'envManagerOpen'
  | 'auxPanelWidth'
  | 'auxEditorHeight'
  | 'leftPanelWidth'
  | 'rightDrawerWidth'
  | 'previewDocked'
  | 'previewDrawerWidth';

type ShellLayoutState = Pick<LayoutState, Exclude<ShellLayoutKeys, 'agentSpawnOpen' | 'envManagerOpen'>> & {
  agentSpawnOpen: boolean;
  envManagerOpen: boolean;
};

const PANEL_VISIBILITY_KEYS: Record<AuxPanelId, keyof ShellLayoutState> = {
  editor: 'editorVisible',
  preview: 'previewVisible',
  review: 'reviewVisible',
  http: 'httpVisible',
  tasks: 'tasksVisible',
  fleet: 'fleetVisible',
  db: 'dbVisible',
  containers: 'containersVisible',
  toolbox: 'toolboxVisible',
  env: 'envVisible',
  mobile: 'mobileVisible',
  sketch: 'sketchVisible',
  library: 'libraryVisible',
  deepseek: 'deepseekVisible',
};



const EditorPanel = lazy(() => import('$lib/components/editor/EditorPanel.tsx'));
const FleetDashboard = lazy(() => import('$lib/components/orchestrator/FleetDashboard.tsx'));
const EnvManager = lazy(() => import('$lib/components/shared/EnvManager.tsx'));
// Code-split: the sketch room is a large, self-contained surface, so it should
// not sit in the shell's initial bundle. The room body is Excalidraw; the old
// canvas (SketchPanel.tsx) stays on disk as the reference for the v4 -> scene
// conversion but is no longer imported, so it costs the bundle nothing.
const SketchPanel = lazy(() => import('$lib/components/sketch/ExcalidrawPanel.tsx'));
const DeepSeekPanel = lazy(() => import('$lib/components/deepseek/DeepSeekPanel.tsx'));
const LibraryPanel = lazy(() => import('$lib/components/library/LibraryPanel.tsx'));

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

// Title + icon for each right-utility-drawer tool, used by the drawer's tab
// strip. Icons mirror the dock buttons so the same tool reads identically in
// both places.
const DRAWER_TOOL_META: Record<RightDrawerTool, { title: string; icon: React.ReactNode }> = {
  fleet: {
    title: 'Sessions',
    icon: <Icon><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></Icon>,
  },
  toolbox: {
    title: 'Dev Toolbox',
    icon: <Icon><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></Icon>,
  },
  http: {
    title: 'HTTP Client',
    icon: <Icon><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></Icon>,
  },
  db: {
    title: 'Database',
    icon: <Icon><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" /></Icon>,
  },
  containers: {
    title: 'Containers',
    icon: <Icon><path d="M4 7.5 12 3l8 4.5-8 4.5-8-4.5Z" /><path d="M4 12.5 12 17l8-4.5" /><path d="M4 17.5 12 22l8-4.5" /></Icon>,
  },
  env: {
    title: 'Environment',
    icon: <Icon><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></Icon>,
  },
  mobile: {
    title: 'Device',
    icon: <Icon><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M10.5 18.5h3" /></Icon>,
  },
  review: {
    title: 'Changes',
    icon: <Icon><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M11 18H8a2 2 0 0 1-2-2V9" /></Icon>,
  },
};

// The left rail intentionally stays small: the project list plus the global
// Task and Sketch rooms. The file/navigation tools live in the right sidebar.
const LEFT_DRAWER_TOOLS = ['projects', 'files', 'search', 'git', 'problems', 'snapshots', 'snippets'] as const;
type LeftDrawerTool = (typeof LEFT_DRAWER_TOOLS)[number];
const LEFT_TOOL_META: Record<LeftDrawerTool, { title: string; icon: React.ReactNode }> = {
  projects: { title: 'Projects', icon: <Icon><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></Icon> },
  files: { title: 'Files', icon: <Icon><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /><line x1="10" y1="9" x2="8" y2="9" /></Icon> },
  search: { title: 'Search files', icon: <Icon><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></Icon> },
  git: { title: 'Changes', icon: <Icon><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 15V9a4 4 0 0 0-4-4H9" /><line x1="6" y1="9" x2="6" y2="15" /></Icon> },
  snapshots: { title: 'Project Snapshots', icon: <Icon><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /><circle cx="12" cy="10" r="3" /></Icon> },
  snippets: { title: 'Shell Snippets', icon: <Icon><path d="M4 17l6-6-6-6M12 19h8" /></Icon> },
  problems: { title: 'Problems', icon: <Icon><circle cx="12" cy="12" r="9" /><line x1="12" y1="8" x2="12" y2="13" /><line x1="12" y1="16.5" x2="12.01" y2="16.5" /></Icon> },
  // Code Review is a right-sidebar utility. Source Control's inline
  // HunkDiffView covers the drawer-sized case for individual hunks.
};

// The first group in the right sidebar is the workspace navigator. The
// existing utility tools follow it in the same sidebar.
// Search lives inside Files (its search box), and Source Control is merged
// into Diff (`review`), so neither is a separate surface of its own.
const RIGHT_NAVIGATOR_TOOLS = ['files', 'snapshots', 'snippets'] as const;
type RightNavigatorTool = (typeof RIGHT_NAVIGATOR_TOOLS)[number];

// The RIGHT drawer hosts the layout-backed tools (including Code Review).
type RightTool = RightDrawerTool;
const RIGHT_TOOLS_ALL: RightTool[] = [...RIGHT_DRAWER_TOOLS];
const RIGHT_TOOL_META: Record<RightTool, { title: string; icon: React.ReactNode }> = {
  ...DRAWER_TOOL_META,
};

function XIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function AuxTab({
  id,
  active,
  title,
  children,
}: {
  id: ActiveView;
  active: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button className={`aux-tab${active ? ' active' : ''}`} onClick={() => setActiveView(id)} title={title}>
      {children}
    </button>
  );
}

function PanelHost({ id, onClose, onOpenIssues }: { id: AuxPanelId; onClose?: () => void; onOpenIssues?: () => void }) {
  // Sketch's window key handler retains its callback between renders. Keep it
  // stable while forwarding to the current Chat/Code close action.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const handleClose = useCallback(() => onCloseRef.current?.(), []);
  if (id === 'editor') {
    return (
      <Suspense fallback={null}>
        <EditorPanel />
      </Suspense>
    );
  }

  if (id === 'containers') return <ContainersPanel />;
  if (id === 'db') return <DbExplorerPanel />;
  if (id === 'http') return <HttpClientPanel />;
  if (id === 'review') return <SourceControl onOpenIssues={onOpenIssues ?? (() => {})} />;
  if (id === 'toolbox') return <ToolboxPanel />;
  if (id === 'tasks') return <TasksPanel />;
  if (id === 'fleet') {
    return (
      <Suspense fallback={null}>
        <FleetDashboard />
      </Suspense>
    );
  }
  if (id === 'preview') return <PreviewPanel />;
  if (id === 'mobile') return <MobilePanel />;
  if (id === 'sketch') {
    return (
      <Suspense fallback={null}>
        <SketchPanel onClose={handleClose} />
      </Suspense>
    );
  }
  if (id === 'library') {
    return (
      <Suspense fallback={null}>
        <LibraryPanel />
      </Suspense>
    );
  }
  if (id === 'deepseek') {
    return (
      <Suspense fallback={null}>
        <DeepSeekPanel />
      </Suspense>
    );
  }
  if (id === 'env') {
    return (
      <Suspense fallback={null}>
        <EnvManager embedded />
      </Suspense>
    );
  }

  return null;
}

function SidebarContent({
  tab,
  onOpenIssues,
  noProjectChat = null,
}: {
  tab: SidebarTab;
  onOpenIssues: () => void;
  /** The no-project chat on screen: Files and search stay in its own folder. */
  noProjectChat?: { root: string | null; workspaceId: string | null } | null;
}) {
  if (tab === 'projects') return <ProjectHUD />;
  if (tab === 'search') return <SearchPanel />;
  if (tab === 'git') return <SourceControl onOpenIssues={onOpenIssues} />;
  if (tab === 'snapshots') return <SnapshotsPanel />;
  if (tab === 'snippets') return <TerminalSnippetsPanel />;

  if (tab === 'problems') return <ProblemsPanel />;
  // Files and Search are one surface: a search box over the file tree.
  return (
    <SearchPanel
      idle={<FileExplorer rootOverride={noProjectChat?.root ?? null} noProject={noProjectChat !== null} />}
      autoFocus={false}
      resolveScope={noProjectChat
        ? async () => (noProjectChat.root && noProjectChat.workspaceId
          ? (await openStandaloneWorkspace(noProjectChat.workspaceId)).id
          : null)
        : undefined}
    />
  );
}

import { useGlobalTooltips } from '$lib/react/useGlobalTooltips.ts';

function subscribeWindowSize(onChange: () => void) {
  const root = document.documentElement;
  let timer = 0;
  function resize() {
    if (!timer) root.classList.add('window-resizing');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      root.classList.remove('window-resizing');
      timer = 0;
    }, 150);
    onChange();
  }
  window.addEventListener('resize', resize);
  return () => {
    window.removeEventListener('resize', resize);
    window.clearTimeout(timer);
    root.classList.remove('window-resizing');
  };
}

export default function AppShell() {
  // 1 December through 5 January, local time.
  const [isChristmasSeason] = useState(() => {
    const now = new Date();
    return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 5);
  });
  useGlobalTooltips();
  const isSettingsOpen = useLayoutStore((s) => s.settingsOpen);

  function withTransition(action: () => void) {
    const startViewTransition = (document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished?: Promise<unknown>;
        updateCallbackDone?: Promise<unknown>;
      };
    }).startViewTransition;

    if (
      startViewTransition &&
      viewTransitionsReliable() &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !(window as any).__spacron_transitioning
    ) {
      (window as any).__spacron_transitioning = true;
      try {
        const transition = startViewTransition.call(document, () => {
          flushSync(action);
        });
        transition.finished?.finally(() => {
          (window as any).__spacron_transitioning = false;
        }).catch(() => {
          (window as any).__spacron_transitioning = false;
        });
        setTimeout(() => {
          (window as any).__spacron_transitioning = false;
        }, 1000);
        // Resolves once the DOM update callback above has actually run. Callers
        // that need to measure the NEW layout must wait for this: the callback is
        // invoked asynchronously (the browser snapshots the old frame first), so
        // anything scheduled straight after `startViewTransition` returns still
        // sees the OLD DOM.
        return transition.updateCallbackDone ?? Promise.resolve();
      } catch (e) {
        (window as any).__spacron_transitioning = false;
        action();
      }
    } else {
      action();
    }
    return Promise.resolve();
  }

  // Tell terminal panes to refit once a room focus / layout transition has
  // settled. An agent's full-screen TUI (xterm) only redraws when its size
  // actually changes, so without this an agent promoted into the focus screen
  // keeps the size it had as a small side card and leaves an empty band. The
  // double rAF lets the new DOM settle before TerminalPane re-measures.
  function notifyPanesResized(forcePtyResize = false) {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.dispatchEvent(new CustomEvent('pane-resize-end', {
          detail: { forcePtyResize },
        }));
      }),
    );
  }

  function withRoomTransition(action: () => void) {
    // Wait for the view transition's update callback before measuring. Firing
    // `notifyPanesResized` synchronously here raced the DOM update and the double
    // rAF regularly landed on the OLD layout, so the panes refit to the size they
    // were leaving and then held stale, wrongly-fitted pixels until something
    // else happened to resize them.
    void withTransition(action).then(() => notifyPanesResized(true));
  }

  /**
   * Retiling the Split stage — adding, removing or reordering a pane.
   *
   * Deliberately does NOT use the View Transition API, unlike `withRoomTransition`.
   * A retile changes every pane's cell at once, and a view transition freezes a
   * bitmap of the OLD tiling and stretches it into each NEW cell while it
   * cross-fades. That stretched ghost of the previous arrangement, sitting over
   * panels that have already moved, is the "residue of the panels" — it is the
   * same failure `switchAmbientLayout` documents below and already avoids for
   * mode switches; the per-pane paths just never got the same treatment.
   *
   * Update straight away instead and refit the terminals once the new grid is
   * laid out. Note this intentionally does not raise `.layout-switching`: that
   * would replay the panel entrance and block input for 360 ms every time you
   * nudge a pane, which is its own kind of "not working".
   */
  function withStageRetile(action: () => void) {
    action();
    notifyPanesResized(true);
  }

  // Selector-narrowed subscription: return only the layout fields this shell
  // actually reads, and compare shallowly so unrelated layout changes (a
  // transient flag elsewhere in the store) don't re-render this entire shell
  // and every mounted room frame. Widths are included — resizing a divider
  // changes them and must re-render, but nothing else does.
  const layoutState = useLayoutStore(
    useShallow(
      (s): ShellLayoutState => ({
        sidebarVisible: s.sidebarVisible,
        sidebarWidth: s.sidebarWidth,
        sidebarTab: s.sidebarTab,
        activeView: s.activeView,
        lastAuxView: s.lastAuxView,
        editorVisible: s.editorVisible,
        editorSplitPreview: s.editorSplitPreview,
        previewVisible: s.previewVisible,
        reviewVisible: s.reviewVisible,
        httpVisible: s.httpVisible,
        tasksVisible: s.tasksVisible,
        fleetVisible: s.fleetVisible,
        dbVisible: s.dbVisible,
        containersVisible: s.containersVisible,
        toolboxVisible: s.toolboxVisible,
        envVisible: s.envVisible,
        mobileVisible: s.mobileVisible,
        sketchVisible: s.sketchVisible,
        libraryVisible: s.libraryVisible,
        deepseekVisible: s.deepseekVisible,
        agentSpawnOpen: s.agentSpawnOpen,
        envManagerOpen: s.envManagerOpen,
        auxPanelWidth: s.auxPanelWidth,
        auxEditorHeight: s.auxEditorHeight,
        leftPanelWidth: s.leftPanelWidth,
        rightDrawerWidth: s.rightDrawerWidth,
        previewDocked: s.previewDocked,
        previewDrawerWidth: s.previewDrawerWidth,
      }),
    ),
  );
  const currentInteractionMode = useStore(interactionMode);
  const showingArena = useStore(arenaOpen);
  const draftId = useStore(arenaDraftId);
  const showingBots = useStore(botsOpen);
  const botsLayerOpen = showingBots || showingArena;
  const $botBrowserTabs = useStore(botBrowserTabs);
  const $botBrowserOpen = useStore(botBrowserOpen);
  const $botBrowserWidth = useStore(botBrowserWidth);
  const botBrowserMounted = $botBrowserTabs.length > 0;
  const botBrowserVisible = showingBots && $botBrowserOpen && botBrowserMounted;
  const standaloneLayerOpen = useStore(standaloneChatOpen);
  const allStructuredSessions = useStore(structuredSessions);
  const selectedStandaloneId = useStore(selectedStandaloneChatId);
  const activeStandaloneRecord = useMemo(() => {
    if (!standaloneLayerOpen) return null;
    const records = listStandaloneStructuredRecords(allStructuredSessions);
    return (selectedStandaloneId ? records.find((entry) => entry.id === selectedStandaloneId) : null) ?? records[0] ?? null;
  }, [standaloneLayerOpen, allStructuredSessions, selectedStandaloneId]);
  const standaloneRootPath = activeStandaloneRecord?.cwd && activeStandaloneRecord.cwd !== '.'
    ? activeStandaloneRecord.cwd
    : null;
  const openProjectListChat = useStore(projectListChat);
  const projectListChatOpen = openProjectListChat !== null;
  const liveTerminalThreads = useStore(terminalThreadSessions);
  const activeTerminalThreadId = botsLayerOpen
    ? null
    : standaloneLayerOpen
      ? activeStandaloneRecord?.id ?? null
      : openProjectListChat?.recordId ?? null;
  const activeTerminalThreadLive = Boolean(
    activeTerminalThreadId
    && allStructuredSessions[activeTerminalThreadId]?.view === 'terminal'
    && liveTerminalThreads[activeTerminalThreadId] != null,
  );
  useEffect(() => {
    if (botsLayerOpen && get(standaloneChatOpen)) dismissStandaloneChat();
  }, [botsLayerOpen]);
  // Continue list and standalone chats when their usage limit resets, open or not.
  useEffect(() => startUsageContinue(), []);
  useEffect(() => startUsageAccountSwitch(), []);
  useEffect(() => startMessaging(), []);

  // Pre-warm the standalone chat agent shortly after shell mount so the first
  // prompt starts working immediately instead of waiting on CLI startup.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      prewarmStandaloneStructuredChat();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, []);
  // Resolve the overlay and its sidebar layout together before the first chat paint.
  useLayoutEffect(() => {
    if (standaloneLayerOpen && (get(botsOpen) || get(arenaOpen))) closeBots();
  }, [standaloneLayerOpen]);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  // Home is an overlay on top of the still-mounted workspace (see
  // `homeScreenOpen`). With no workspace open at all there is nothing behind it,
  // so it is the only thing rendered.
  const homeOpen = useStore(homeScreenOpen);
  // The title bar sits above Settings, Home and Chat, where the stage is hidden.
  const showLayoutControls = Boolean(workspaceId) && !homeOpen && !isSettingsOpen && currentInteractionMode !== 'chat';
    const project = useWorkspaceStore((s) => (s.activeProjectId ? s.projects.get(s.activeProjectId) ?? null : null));
  const currentAppearance = useStore(appearance);
  const projectSwitching = useWorkspaceStore((s) => s.isProjectSwitching);
  const switchingPhase = useWorkspaceStore((s) => s.switchingPhase);
  const openProjectIdList = useWorkspaceStore((s) => s.openProjectIds);
  const activeProjectIdValue = useWorkspaceStore((s) => s.activeProjectId);
  // The open flags are shared with Code. This only remembers which tool is
  // covering Chat; the return arrow dismisses that cover without closing it.
  const [chatPanelRoom, setChatPanelRoom] = useState<'tasks' | 'sketch' | 'library' | null>(null);
  // Remembers the last surface shown before opening Tasks, Sketch, or Library
  // so closing or minimizing them returns there instead of an empty stage.
  const stageToolReturnTargetRef = useRef<StageToolReturnTarget | null>(null);
  const activeChatPanel = currentInteractionMode === 'chat' && chatPanelRoom && layoutState[PANEL_VISIBILITY_KEYS[chatPanelRoom]]
    ? chatPanelRoom
    : null;
  useEffect(() => {
    setChatPanelRoom(null);
    stageToolReturnTargetRef.current = null;
  }, [activeProjectIdValue, workspaceId]);
  useEffect(() => {
    if (botsLayerOpen || standaloneLayerOpen || projectListChatOpen) {
      stageToolReturnTargetRef.current = null;
    }
  }, [botsLayerOpen, standaloneLayerOpen, projectListChatOpen]);
  useEffect(() => {
    hoveredStageRoom.set(null);
    return () => hoveredStageRoom.set(null);
  }, [activeProjectIdValue]);
  const shellProjectStates = useStore(projectTerminalStates);
  const devShellProjectStates = useStore(devProjectTerminalStates);
  // Every project that gets a (possibly parked) terminal panel: the open ones,
  // the active one even if `openProjectIds` hasn't caught up mid-switch, and any
  // project that still has a live shell. That last set is what keeps a project's
  // terminals mounted after you leave it through the Projects sidebar — that is
  // usually a workspace switch, which empties `openProjectIds`, and dropping the
  // panel there disposed every xterm so the way back replayed scrollback into
  // fresh ones. See `.spacron/memory/agent-pane-survival.md`.
  //
  // Order is sticky: a project keeps its slot for as long as it is listed, so a
  // panel never moves (and gets re-parented) when the open list is rebuilt.
  const terminalHostOrderRef = useRef<string[]>([]);
  // Projects other than the active one with a live personal shell, per room.
  const backgroundShellProjects = useMemo(() => {
    const collect = (states: Map<string, { sessions: TerminalSessionInfo[] }>) =>
      [...states]
        .filter(([pid, state]) =>
          pid !== activeProjectIdValue &&
          state.sessions.some((session) => session.isRunning && !session.hidden && !isAgentSession(session)),
        )
        .map(([pid]) => pid);
    return { terminal: collect(shellProjectStates), dev: collect(devShellProjectStates) };
  }, [shellProjectStates, devShellProjectStates, activeProjectIdValue]);
  const terminalHostProjectIds = useMemo(() => {
    const wanted = new Set(openProjectIdList);
    if (activeProjectIdValue) wanted.add(activeProjectIdValue);
    for (const pid of [...backgroundShellProjects.terminal, ...backgroundShellProjects.dev]) wanted.add(pid);
    const kept = terminalHostOrderRef.current.filter((pid) => wanted.has(pid));
    const next = [...kept, ...[...wanted].filter((pid) => !kept.includes(pid))];
    terminalHostOrderRef.current = next;
    return next;
  }, [openProjectIdList, activeProjectIdValue, backgroundShellProjects]);

  const nextAppearance = currentAppearance === 'light'
    ? 'dark'
    : currentAppearance === 'dark'
    ? 'system'
    : 'light';

  function cycleAppearance() {
    appearance.set(nextAppearance);
  }
  const shortcuts = useSettingsStore((s) => s.userShortcuts);
  const currentActiveSessionId = useStore(activeSessionId);
  const activeSessionIdRef = useRef(currentActiveSessionId);
  useEffect(() => {
    activeSessionIdRef.current = currentActiveSessionId;
  }, [currentActiveSessionId]);

  const currentDevActiveSessionId = useStore(devActiveSessionId);
  const devActiveSessionIdRef = useRef(currentDevActiveSessionId);
  useEffect(() => {
    devActiveSessionIdRef.current = currentDevActiveSessionId;
  }, [currentDevActiveSessionId]);
  // Agent CLI update checks: app-wide, a few registry requests every 6 hours.
  useEffect(() => startAgentUpdateChecks(), []);
  useEffect(() => startBotWatcher((message, tone, spoken, action) => {
    // No forced system notification: with Spacron in front the toast is enough,
    // and showToast already mirrors it to the OS whenever the app is hidden or
    // another window has focus.
    showToast(message, tone, 8000, false, action);
    if (spoken && get(speakAgentCompletions)) speakText(spoken);
  }), []);

  const zoom = useSettingsStore((s) => s.uiZoom);
  const showSnapshotsTab = useSettingsStore((s) => s.showSnapshotsTab);

  useEffect(() => {
    if (!showSnapshotsTab && layoutState.sidebarTab === 'snapshots') {
      toggleSidebarTab('files');
    }
  }, [showSnapshotsTab, layoutState.sidebarTab]);

  const activeFile = useEditorStore((s) => s.activeFile);
  const editorOpenFileCount = useEditorStore((s) => s.openFiles.length);
  const editorActiveFile = useEditorStore((s) => s.activeFile);
  const auxTabsRef = useAction<HTMLDivElement>(clampHorizontalScroll);
  const layoutCommand = useStore(layoutControlCommand);

  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [leftPanelResizing, setLeftPanelResizing] = useState(false);
  const [rightDrawerResizing, setRightDrawerResizing] = useState(false);
  /** Terminal-room close awaiting confirmation, because it will kill live shells. */
  const [pendingTerminalClose, setPendingTerminalClose] = useState<
    { room: 'terminal' | 'dev-terminal'; count: number; only?: { id: number; title: string } } | null
  >(null);
  const [auxResizing, setAuxResizing] = useState(false);
  const [auxRowResizing, setAuxRowResizing] = useState(false);
  const [auxPanelWidth, setAuxPanelWidth] = useState(layoutState.auxPanelWidth);
  const [auxEditorHeight, setAuxEditorHeight] = useState(layoutState.auxEditorHeight);
  const [focusedRoom, setFocusedRoom] = useState<RoomId | null>('terminal');
  const [expandedRoom, setExpandedRoom] = useState<RoomId | null>(null);
  const [stageExpansionMotion, setStageExpansionMotion] = useState<'expanding' | 'collapsing' | null>(null);
  const [minimizedRooms, setMinimizedRooms] = useState<Set<RoomId>>(() => new Set());
  const [minimizedDevTools, setMinimizedDevTools] = useState<Record<string, string>>({});
  useEffect(() => getElectronBridge()?.listen('browser:devtools-minimized', (raw) => {
    const { tabId, title, minimized } = raw as { tabId: string; title: string; minimized: boolean };
    setMinimizedDevTools((current) => {
      const next = { ...current };
      if (minimized) next[tabId] = title;
      else delete next[tabId];
      return next;
    });
  }), []);
  const [ambientLayout, setAmbientLayout] = useState<AmbientLayout>('gallery');
  // Each ambient layout keeps its own minimize/focus state so switching modes
  // never pollutes another mode's arrangement.
  const perLayoutState = useRef<Record<AmbientLayout, { focused: RoomId | null; minimized: Set<RoomId> }>>({
    focus: { focused: 'terminal', minimized: new Set() },
    development: { focused: 'terminal', minimized: new Set() },
    gallery: { focused: 'terminal', minimized: new Set() },
    vibe: { focused: null, minimized: new Set() },
    preview: { focused: 'preview', minimized: new Set(['terminal']) },
  });
  const [layoutSwitching, setLayoutSwitching] = useState(false);
  const terminalRoomOpen = useStore(terminalRoomOpenStore);
  const setTerminalRoomOpen = (val: boolean) => terminalRoomOpenStore.set(val);
  const [devTerminalRoomOpen, setDevTerminalRoomOpen] = useState(false);
  const [roomOrder, setRoomOrder] = useState<RoomId[]>(['workspace', 'terminal']);
  // Split (gallery) stage, in left→right / wrap order. Empty means "not yet
  // arranged" — `splitRooms` then falls back to the historical two-pane default
  // so entering Split still just works. Once the user arranges the stage this
  // list is authoritative, which is what stops the slot drift documented in
  // `.spacron/memory/split-room-slots.md`.
  const [splitSlots, setSplitSlots] = useState<RoomId[]>([]);
  const [splitPresets, setSplitPresets] = useState<Record<number, SplitPresetId>>({});
  const [draggingRoom, setDraggingRoom] = useState<RoomId | null>(null);
  const [dragOverRoom, setDragOverRoom] = useState<RoomId | null>(null);
  const roomDragRef = useRef<{
    id: RoomId;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    overRoom: RoomId | null;
  } | null>(null);
  const roomDragClickGuardRef = useRef(false);
  const lastActiveRoomRef = useRef<RoomId | null>(null);
  // The room the user last actually touched — a click or a focus anywhere inside
  // its pane, not just a title-bar "focus this room" press. In Split this is what
  // "the terminal I'm working in" means, and it is the pane a tab click must
  // never evict. `focusedRoom` alone cannot answer this: typing into the right
  // pane never moves it, so it would still be pointing at the left one.
  const lastInteractedRoomRef = useRef<RoomId | null>(null);

  const sidebarResizeRef = useRef({ startX: 0, startWidth: 0 });
  const leftPanelResizeRef = useRef({ startX: 0, startWidth: 0 });
  const rightDrawerResizeRef = useRef({ startX: 0, startWidth: 0, active: false });
  const auxResizeRef = useRef({ startX: 0, startWidth: 0 });
  const auxRowResizeRef = useRef({ startY: 0, startHeight: 0 });
  const layoutSwitchTimerRef = useRef<number | null>(null);
  const lastLayoutCommandNonce = useRef(0);

  const roomsTableRef = useRef<HTMLElement | null>(null);
  // The voice and layout controls render from here but live in the title bar.
  const titleBarSlots = useTitleBarSlots();
  const allTerminalSessions = useStore(terminalSessions);
  // A no-project chat covers the project it was opened from, which stays active
  // underneath. The sidebar terminal then belongs to that chat's placeholder
  // project, so no chat or project ever shows or creates another's shells.
  const noProjectTerminals = activeProjectIdValue == null || standaloneLayerOpen;
  const noProjectOwnerId = noProjectTerminalId(activeStandaloneRecord?.id);
  const noProjectTerminalState = shellProjectStates.get(noProjectOwnerId);
  // Every chat with shells keeps its panel mounted, so they survive moving away
  // and back. Sorted: a new one must not shift the mounted ones around.
  const noProjectHostIds = useMemo(() => {
    const ids = new Set([...shellProjectStates]
      .filter(([pid, state]) => isNoProjectTerminalId(pid) && state.sessions.some((s) => !s.hidden && !isAgentSession(s)))
      .map(([pid]) => pid));
    if (noProjectTerminals) ids.add(noProjectOwnerId);
    return [...ids].sort();
  }, [shellProjectStates, noProjectTerminals, noProjectOwnerId]);
  // With no project open the visible terminal state is a chat's: follow the chat.
  useEffect(() => {
    if (activeProjectIdValue != null) return;
    const current = getActiveTerminalProjectId();
    if (current !== noProjectOwnerId && isNoProjectTerminalId(current)) setActiveTerminalProject(noProjectOwnerId);
  }, [activeProjectIdValue, noProjectOwnerId]);
  const sidebarTerminalSessions = noProjectTerminals ? noProjectTerminalState?.sessions ?? [] : allTerminalSessions;
  const sidebarActiveSessionId = noProjectTerminals ? noProjectTerminalState?.activeSessionId ?? null : currentActiveSessionId;
  const terminalSplits = useStore(terminalSplitsStore);
  const deepSeekPlacementState = useStore(deepSeekPlacements);
  const allDevTerminalSessions = useStore(devTerminalSessions);
  // Sessions across EVERY project, not just the active one — the stage mounts
  // background projects' agent panes from this so switching projects hides them
  // instead of disposing their xterms.
  const crossProjectSessions = useStore(allProjectSessions);
  const terminalPaneAssignments = useStore(paneAssignments);
  const history = useStore(commandHistory);

  useEffect(() => () => {
    if (layoutSwitchTimerRef.current !== null) window.clearTimeout(layoutSwitchTimerRef.current);
  }, []);



  const visiblePanels = useMemo(
    () =>
      [
        // The editor is a right-sidebar tab, never a stage room.
        { id: 'editor' as const, visible: false },
        // A docked Preview lives in the right sidebar, not on the stage.
        { id: 'preview' as const, visible: layoutState.previewVisible && !layoutState.previewDocked },
        // Tasks, Sketch, and Library render as top-level overlays above all projects and chats.
        { id: 'tasks' as const, visible: false },
        { id: 'sketch' as const, visible: false },
        { id: 'library' as const, visible: false },
        { id: 'deepseek' as const, visible: layoutState.deepseekVisible },
        // Right utility drawer: review/fleet/toolbox/http/db/containers/env/mobile +
        // orchestrator. Left drawer: the nav tabs. None of those are rooms in
        // the ambient grid.
      ].filter((panel) => panel.visible),
    [layoutState],
  );

  const agentSessions = useMemo(
    () => allTerminalSessions.filter((session) => session.isRunning && !session.hidden && !session.threadHosted && isAgentSession(session)),
    [allTerminalSessions],
  );
  const agentRoomIds = useMemo<AgentRoomId[]>(
    () => agentSessions.map((session) => `agent:${session.id}` as AgentRoomId),
    [agentSessions],
  );

  // Agent rooms for every project, including the ones you are not currently in.
  // These are NOT user-facing rooms (they never reach the dock, the room stack or
  // `activeRoom`) — they exist purely so the stage can keep a background
  // project's agent pane mounted-but-hidden. Disposing it instead would tear
  // down its xterm, and rebuilding one replays the raw scrollback into a fresh
  // terminal, which is what leaves an agent TUI drawing garbage.
  // NOT bounded to the projects open in this workspace. Most project switches
  // from the Projects sidebar are workspace switches (a standalone project is
  // its own recents entry), and `openWorkspace` empties `openProjectIds` — so a
  // bound here unmounted every agent pane of the project you just left while
  // its agent kept running, and coming back replayed the TUI into a fresh
  // xterm, blank or garbled. A running agent is always mounted; closing its
  // project kills it, which is what takes the pane away.
  const mountedAgentRoomIds = useMemo<AgentRoomId[]>(
    () =>
      crossProjectSessions
        .filter((session) => session.isRunning && !session.hidden && !session.threadHosted && isAgentSession(session))
        .map((session) => `agent:${session.id}` as AgentRoomId),
    [crossProjectSessions],
  );

  // Auto-focus a freshly spawned agent so it opens in the focus screen. The
  // first run only records the current agents, so restored/pre-existing agents
  // on app startup don't steal focus from the default room.
  //
  // `agentRoomIds` follows the ACTIVE project, so switching projects swaps the
  // whole list and every agent of the project you land on looks "added". Those
  // are not spawns: focusing one overrode the arrangement the project is being
  // restored to and, in Focus, ran a view transition mid-switch — a bitmap of
  // the previous project cross-faded over the new one. Agents that appear while
  // a restore is in flight (a cold start relaunching them) are the same case.
  const prevAgentRoomIdsRef = useRef<AgentRoomId[]>([]);
  const agentFocusProjectRef = useRef(activeProjectIdValue);
  const agentFocusInitRef = useRef(false);
  useEffect(() => {
    if (!agentFocusInitRef.current) {
      agentFocusInitRef.current = true;
      prevAgentRoomIdsRef.current = agentRoomIds;
      return;
    }
    const prev = prevAgentRoomIdsRef.current;
    prevAgentRoomIdsRef.current = agentRoomIds;
    const projectChanged = agentFocusProjectRef.current !== activeProjectIdValue;
    agentFocusProjectRef.current = activeProjectIdValue;
    if (projectChanged || projectSwitching) return;
    const added = agentRoomIds.filter((id) => {
      if (prev.includes(id)) return false;
      const num = Number(id.slice('agent:'.length));
      // Subagents stay tucked inside their parent chat until clicked; never
      // yank focus into a new full-screen chat when one is spawned.
      return !Number.isFinite(num) || findSubagentByChildSessionId(num) === null;
    });
    if (added.length === 0) return;
    const spawned = added[added.length - 1];
    focusRoom(spawned);
    // A freshly opened agent fills the stage (expanded mode) instead of taking
    // a Split tile; the restore button still returns to the grid.
    setStageExpansion(spawned);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentRoomIds]);

  // Panes now survive a project switch hidden rather than being rebuilt, so
  // nothing repaints them on the way back: their size is unchanged (hidden with
  // visibility, so they stay laid out), and only the newly-active pane redraws
  // on its own. A canvas/WebGL glyph atlas can go stale while a pane sits
  // hidden, so kick the same refit+repaint pass a layout switch uses once the
  // switch settles.
  //
  // A switch is also not one state change but several, spread across backend
  // round-trips: the new project's agents appear under the old arrangement, then
  // every store is cleared, then the saved layout lands, then the panes refit.
  // Painting each of those is the flicker, the half-drawn panes and the "No open
  // panes" flash. So the stage is veiled for the whole restore (see
  // `.project-veiled` in AppShell.css), held a beat after it ends so the refit
  // and each TUI's SIGWINCH redraw land while still hidden, and then faded in —
  // the user only ever sees the finished stage.
  const [projectVeil, setProjectVeil] = useState<'none' | 'hold' | 'reveal'>('none');
  const prevProjectSwitchingRef = useRef(projectSwitching);
  useEffect(() => {
    const wasSwitching = prevProjectSwitchingRef.current;
    prevProjectSwitchingRef.current = projectSwitching;
    if (projectSwitching) {
      setProjectVeil('hold');
      return;
    }
    if (!wasSwitching) return;
    notifyPanesResized(true);
    let revealTimer = window.setTimeout(() => {
      setProjectVeil('reveal');
      revealTimer = window.setTimeout(() => setProjectVeil('none'), PROJECT_REVEAL_MS);
    }, PROJECT_SETTLE_MS);
    return () => window.clearTimeout(revealTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectSwitching]);
  // Read straight off the store as well as the state, so the veil is up on the
  // very render the switch starts rather than one commit later.
  const projectVeiled = projectSwitching || projectVeil === 'hold';

  const openRooms = useMemo<RoomId[]>(
    () => {
      const list = [
        // 'workspace' lives in the right sidebar, and normal shell 'terminal'
        // lives in a right-sidebar tab too; agent rooms stay on the main stage.
        ...(devTerminalRoomOpen ? (['dev-terminal'] as RoomId[]) : []),
        ...agentRoomIds,
        ...visiblePanels.map((panel) => panel.id),
      ];
      return list;
    },
    [agentRoomIds, devTerminalRoomOpen, visiblePanels, ambientLayout],
  );

  const visibleRooms = useMemo(
    () => openRooms.filter((room) => !minimizedRooms.has(room)),
    [minimizedRooms, openRooms],
  );

  const orderedVisibleRooms = useMemo(
    () => roomOrder.filter((room) => visibleRooms.includes(room)),
    [roomOrder, visibleRooms],
  );

  const activeRoom = focusedRoom && visibleRooms.includes(focusedRoom)
    ? focusedRoom
    : (visibleRooms[0] ?? null);
  if (activeRoom) {
    lastActiveRoomRef.current = activeRoom;
  }
  const sideRooms = activeRoom ? visibleRooms.filter((room) => room !== activeRoom) : visibleRooms;

  // The rooms Split tiles, in slot order. `activeRoom` is always on stage (it is
  // what Focus would show, and what the room dock highlights), so it is spliced
  // in at the front when an arrangement doesn't already include it.
  const splitRooms = useMemo<RoomId[]>(() => {
    if (!activeRoom) return [];
    // A full-stage-only room never takes a tile. It can still be `activeRoom`
    // (and is spliced in below), but then the stage renders it expanded and this
    // list is not read at all — so the filter only ever drops it from the
    // *other* slots, where it would have been tiled behind whatever is active.
    const arranged = splitSlots.filter(
      (room, index) =>
        visibleRooms.includes(room) &&
        splitSlots.indexOf(room) === index &&
        !isFullscreenRoom(room),
    );
    if (arranged.length === 0) {
      // Unarranged: today's default — the active room plus the next one open.
      return [activeRoom, ...sideRooms.filter((room) => !isFullscreenRoom(room)).slice(0, 1)];
    }
    const withActive = arranged.includes(activeRoom) ? arranged : [activeRoom, ...arranged];
    return withActive.slice(0, SPLIT_MAX_PANES);
  }, [activeRoom, sideRooms, splitSlots, visibleRooms]);

  /**
   * The pane the *user* zoomed to the full stage, or null.
   *
   * Same test four render paths were each spelling out for themselves — the
   * stage, the switcher, the prompt-bar Split button and the pane header. They
   * agreed, but nothing made them agree, and every new read of `expandedRoom`
   * was a chance to check it without the "is that room still on stage?" half.
   *
   * Read this only where the difference from a forced full-stage room matters
   * (dismissing, and carrying the zoom across a focus change). Everything that
   * just asks "is one pane filling the stage?" wants `stageExpandedRoom`.
   */
  const zoomedRoom =
    expandedRoom !== null && visibleRooms.includes(expandedRoom) ? expandedRoom : null;

  // Which room fills the stage, and whether it does so because the user zoomed
  // it or because of what it is (Tasks/Sketch). See `fullscreenRooms.ts` — the
  // distinction matters everywhere the expansion can be *left*.
  const stageExpansion = resolveStageExpansion(activeRoom, zoomedRoom);
  const stageExpandedRoom = stageExpansion.room as RoomId | null;
  const forcedFullscreenRoom = stageExpansion.forced ? stageExpandedRoom : null;

  /**
   * Every "zoom this pane / go back to the grid" path.
   *
   * Goes through `withStageRetile` for the same reason adding or removing a pane
   * does: expanding hides every other pane and stretches this one across the
   * whole stage, which is the largest geometry change the stage can make. The
   * bare `setExpandedRoom` this replaces left it to each xterm's debounced
   * ResizeObserver, and per the atlas note in TerminalPane's `onResizeEnd` that
   * fit re-renders straight from a stale glyph atlas — so expanding a terminal
   * and dropping it back into the grid painted garbled leftovers of the size it
   * used to be until something else happened to resize it.
   */
  function setStageExpansion(next: RoomId | null) {
    setStageExpansionMotion(next === null ? 'collapsing' : 'expanding');
    withStageRetile(() => setExpandedRoom(next));
  }

  // Let the short visual settle finish before removing its class. Keeping the
  // retile itself immediate preserves the terminal refit invariant above; the
  // motion is only a paint-layer treatment on the newly arranged stage.
  useEffect(() => {
    if (stageExpansionMotion === null) return;
    const timer = window.setTimeout(() => setStageExpansionMotion(null), 320);
    return () => window.clearTimeout(timer);
  }, [stageExpansionMotion]);

  // What the stage looked like before "Tile all agents" took it over, so a
  // second press puts it back instead of stranding the user in a tiling they
  // never arranged. A ref, not state: nothing renders from it, and writing it
  // on the way into the arrangement must not re-render the room subtree.
  const preFleetLayoutRef = useRef<{
    ambient: AmbientLayout;
    slots: RoomId[];
    focused: RoomId | null;
    // The right drawer is part of the arrangement now — tiling the agents opens
    // Agent Fleet beside them, so untiling has to put back whatever was there.
    drawer: RightTool | null;
  } | null>(null);

  // Whether the Split stage is currently exactly "every running agent" — what
  // the old Fleet layout showed. Drives the dock button's lit state now that
  // Fleet is an arrangement rather than a mode of its own.
  const fleetArrangementActive = useMemo(() => {
    if (ambientLayout !== 'gallery') return false;
    const agents = visibleRooms.filter(isAgentRoomId);
    return (
      agents.length > 0 &&
      agents.length === splitRooms.length &&
      splitRooms.every(isAgentRoomId)
    );
  }, [ambientLayout, splitRooms, visibleRooms]);

  // WebKitGTK (Linux) leaves stale compositor pixels — a "ghost" of the closed
  // room — behind when a room/panel closes and the grid re-tiles to fill the gap.
  // When a room is actually removed, force a genuine repaint of the rooms container
  // so those stale pixels are overwritten. A sub-1 opacity for a single frame forces
  // WebKitGTK to re-composite the subtree; it's visually imperceptible (≈1, no
  // movement) and leaves layout size unchanged, so the terminal panes never refit.
  // Linux-only; Windows/macOS repaint correctly on their own.
  const prevVisibleRoomsRef = useRef<RoomId[]>([]);
  useEffect(() => {
    if (expandedRoom && !projectSwitching && !visibleRooms.includes(expandedRoom)) {
      setExpandedRoom(null);
    }
  }, [expandedRoom, projectSwitching, visibleRooms]);

  useEffect(() => {
    const prev = prevVisibleRoomsRef.current;
    prevVisibleRoomsRef.current = visibleRooms;
    if (!isWebkitGtk()) return;
    const roomClosed = prev.some((room) => !visibleRooms.includes(room));
    if (!roomClosed) return;
    const el = roomsTableRef.current;
    if (!el) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      el.style.opacity = '0.999';
      raf2 = requestAnimationFrame(() => { el.style.opacity = ''; });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      el.style.opacity = '';
    };
  }, [visibleRooms]);

  // Apply layout commands from the orchestrator (or any other controller). The
  // nonce guard makes a repeated identical command (e.g. "focus terminal" twice)
  // still fire, while ensuring each command is applied exactly once.
  useEffect(() => {
    if (!layoutCommand || layoutCommand.nonce === lastLayoutCommandNonce.current) return;
    lastLayoutCommandNonce.current = layoutCommand.nonce;

    if (layoutCommand.type === 'ambient') {
      switchAmbientLayout(layoutCommand.mode);
      return;
    }

    if (layoutCommand.type === 'arrangement') {
      restoreRoomArrangement(
        layoutCommand.mode,
        layoutCommand.slots.filter(isKnownRoomId),
        isKnownRoomId(layoutCommand.focused) ? layoutCommand.focused : null,
        isKnownRoomId(layoutCommand.expanded) ? layoutCommand.expanded : null,
        layoutCommand.presets,
        layoutCommand.minimized?.filter(isKnownRoomId),
        layoutCommand.roomOrder?.filter(isKnownRoomId),
        layoutCommand.devTerminalOpen ?? false,
      );
      return;
    }

    // Title-bar Back/Forward stepping between expanded panels. A room that has
    // been closed since the history entry was made is skipped, not reopened.
    if (layoutCommand.type === 'expand') {
      const target = layoutCommand.room;
      if (target === null) {
        if (zoomedRoom !== null) setStageExpansion(null);
      } else if (isKnownRoomId(target) && visibleRooms.includes(target) && target !== zoomedRoom) {
        focusRoomMode(target);
      }
      return;
    }

    if (layoutCommand.type !== 'room') return;

    const wanted = layoutCommand.room.trim().toLowerCase();
    // A docked Preview is not a room, so the resolver below would not find it.
    // "Focus preview" (an agent, a terminal link, revealPreview) means "show it"
    // wherever it lives.
    if (wanted === 'preview' && layoutState.previewVisible && layoutState.previewDocked) {
      if (layoutCommand.op === 'close') togglePreviewVisible();
      else if (layoutCommand.op === 'focus' || layoutCommand.op === 'expand' || layoutCommand.op === 'restore') showDockedPreview();
      return;
    }
    const resolveRoom = (): RoomId | null => {
      if (!wanted) return null;
      if (['last', 'it', 'that', 'that one', 'focused', 'active', 'current'].includes(wanted)) {
        return activeRoom;
      }
      const isDevLayout = ambientLayout === 'development';
      const targetTerminalId: RoomId = isDevLayout ? 'dev-terminal' : 'terminal';

      const direct = openRooms.find((id) => id.toLowerCase() === wanted);
      if (direct) return direct;
      const synonyms: Record<string, RoomId> = {
        files: 'workspace', sidebar: 'workspace', explorer: 'workspace',
        console: targetTerminalId, shell: targetTerminalId, terminal: targetTerminalId,
      };
      if (synonyms[wanted]) return synonyms[wanted];
      return (
        openRooms.find((id) => {
          // The raw launch command too: `roomKind` shows the product name now,
          // and "focus claude" must still find the Claude Code room.
          const command = isAgentRoomId(id) ? getAgentSessionForRoom(id)?.agentPreset ?? '' : '';
          const labels = [roomTitle(id), roomKind(id), id, command].filter((label): label is string => Boolean(label)).map((label) => label.toLowerCase());
          return labels.some((label) => label === wanted || label.includes(wanted) || wanted.includes(label));
        }) ?? null
      );
    };

    const room = resolveRoom();
    if (!room) return;
    switch (layoutCommand.op) {
      case 'focus':
        // In gallery (split) mode with other rooms visible, append the preview
        // rather than focusing it, so it lands in a trailing pane and leaves the
        // rooms already on stage where they are — "agent on the left, preview on
        // the right".
        // Not while a pane is zoomed: `addRoomToSplit` clears the zoom, so the
        // stage fell back to the grid — `focusRoom` carries it instead, the
        // same as every other room.
        if (room === 'preview' && ambientLayout === 'gallery' && zoomedRoom === null) {
          const otherRooms = visibleRooms.filter((r) => r !== 'preview');
          if (otherRooms.length > 0) {
            addRoomToSplit('preview');
            break;
          }
        }
        focusRoom(room);
        break;
      case 'expand':
        setMinimizedRooms((current) => {
          if (!current.has(room)) return current;
          const next = new Set(current);
          next.delete(room);
          return next;
        });
        focusRoomMode(room);
        break;
      case 'collapse':
        if (zoomedRoom === room) setStageExpansion(null);
        break;
      case 'minimize': minimizeRoom(room); break;
      case 'restore': restoreRoom(room); break;
      case 'close': closeRoom(room); break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutCommand]);

  // Publish the live layout back so the orchestrator brain can see and reason
  // about the current arrangement (ambient mode + which rooms are open/focused).
  useEffect(() => {
    publishLayoutSnapshot({
      ambient: ambientLayout,
      rooms: openRooms.map((id) => ({
        id,
        title: roomTitle(id),
        focused: id === activeRoom,
        minimized: minimizedRooms.has(id),
      })),
      // The raw slot list, not the derived `splitRooms`: empty means the user
      // has not arranged the stage, and saving what happens to be tiled right
      // now would pin that accident as a deliberate arrangement.
      splitSlots,
      expandedRoom,
      splitPresets,
      minimizedRooms: Array.from(minimizedRooms),
      roomOrder,
      devTerminalOpen: devTerminalRoomOpen,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ambientLayout, openRooms, activeRoom, minimizedRooms, allTerminalSessions, splitSlots, expandedRoom, splitPresets, roomOrder, devTerminalRoomOpen]);

  // Preview mode is built around the preview browser; if it gets closed (its X),
  // the mode has nothing to show, so fall back to Focus.
  useEffect(() => {
    if (ambientLayout === 'preview' && !layoutState.previewVisible) {
      switchAmbientLayout('focus');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ambientLayout, layoutState.previewVisible]);

  const auxTabsNarrow = auxPanelWidth < 300;
  const resizing = sidebarResizing || leftPanelResizing || auxResizing || auxRowResizing || rightDrawerResizing;

  // Auto-refit the terminal on entering / switching a workspace. The terminal can
  // mount before the layout reaches its final size, which otherwise leaves an
  // empty band (a stale fit) until the next manual resize. Firing the existing
  // `pane-resize-end` signal a couple of times after settle fixes startup sizing.
  useEffect(() => {
    if (!workspaceId) return;
    const t1 = window.setTimeout(() => notifyPanesResized(), 120);
    const t2 = window.setTimeout(() => notifyPanesResized(), 500);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  // Home layers OVER the still-mounted workspace and hides it with `visibility`,
  // so closing it puts every pane back on screen without changing a single box —
  // no ResizeObserver fires, and nothing else in the layout effects below is
  // keyed on it. Panes skip their glyph-atlas flush while off screen (see
  // TerminalPane's visibilitychange handler), so this is the signal that repaints
  // them on the way back.
  useEffect(() => {
    if (homeOpen || !workspaceId) return;
    const t = window.setTimeout(() => notifyPanesResized(), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeOpen]);

  // Trailing refit after a layout/focus change settles. A room panel grows into
  // place via the ~0.32s grid transition; the immediate refit from
  // withRoomTransition fits the terminal to the mid-transition (smaller) size,
  // which leaves it too narrow with an empty band on the right. Re-fire once the
  // transition has finished so the terminal fills the final panel width.
  useEffect(() => {
    const t = window.setTimeout(() => notifyPanesResized(), 400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ambientLayout, activeRoom, visibleRooms]);

  function auxMaxWidth(width = window.innerWidth) {
    const sidebar = 48; // Sidebar is a pop-up and doesn't push panels anymore
    return width / (zoom / 100) - sidebar - 250 - 60;
  }

  useEffect(() => {
    setAuxPanelWidth(layoutState.auxPanelWidth);
    setAuxEditorHeight(layoutState.auxEditorHeight);
  }, [layoutState.auxEditorHeight, layoutState.auxPanelWidth]);


  useEffect(() => {
    if (focusedRoom && !openRooms.includes(focusedRoom)) {
      setFocusedRoom(ambientLayout === 'focus' ? null : (openRooms[0] ?? null));
    }

    setMinimizedRooms((current) => {
      const open = new Set(openRooms);
      const next = new Set(Array.from(current).filter((room) => open.has(room)));
      return next.size === current.size ? current : next;
    });

    // Drop closed rooms from the Split arrangement. Falling to empty is fine —
    // that is the "unarranged" sentinel and `splitRooms` re-derives the default.
    setSplitSlots((current) => {
      const next = current.filter((room) => openRooms.includes(room));
      return next.length === current.length ? current : next;
    });
  }, [ambientLayout, focusedRoom, openRooms]);

  // Backstop for the paths that make the editor visible without going through
  // `setActiveView('editor')` (a restored project layout, `toggleEditorVisible`).
  // The common "open this file" route now asks the room system directly, from
  // `setActiveView` — see the note there.
  //
  // Must be `focusRoom`, not a bare `setFocusedRoom`: a minimized editor is not
  // in `visibleRooms`, so `activeRoom` falls straight back to `visibleRooms[0]`
  // and the assignment is inert — while leaving `focusedRoom` pinned to a room
  // that never reaches the stage, which wedges every later attempt too.
  // `focusRoom` un-minimizes first, and routes through `claimSplitSlot` so this
  // cannot evict the pane being worked in (`.spacron/memory/split-room-slots.md`).
  useEffect(() => {
    setRoomOrder((current) => {
      const currentOpen = current.filter((room) => openRooms.includes(room));
      const additions = openRooms.filter((room) => !currentOpen.includes(room));
      const next = [...currentOpen, ...additions];
      return next.length === current.length && next.every((room, index) => room === current[index])
        ? current
        : next;
    });
  }, [openRooms]);





  useEffect(() => startAppUpdateChecks(), []);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      const scale = zoom / 100;
      if (sidebarResizing) {
        const delta = (event.clientX - sidebarResizeRef.current.startX) / scale;
        const maxAllowedWidth = Math.min(600, window.innerWidth / scale - 250 - 48);
        useLayoutStore.setState({
          sidebarWidth: Math.max(180, Math.min(maxAllowedWidth, sidebarResizeRef.current.startWidth + delta)),
        });
      } else if (leftPanelResizing) {
        const delta = (event.clientX - leftPanelResizeRef.current.startX) / scale;
        const maxAllowedWidth = Math.min(LEFT_PANEL_MAX_WIDTH, window.innerWidth / scale - 250 - 48);
        useLayoutStore.setState({
          leftPanelWidth: Math.max(
            LEFT_PANEL_MIN_WIDTH,
            Math.min(maxAllowedWidth, leftPanelResizeRef.current.startWidth + delta),
          ),
        });
      } else if (auxResizing) {
        const delta = (event.clientX - auxResizeRef.current.startX) / scale;
        const nextWidth = auxResizeRef.current.startWidth - delta;
        setAuxPanelWidth(Math.max(200, Math.min(auxMaxWidth(), nextWidth)));
      } else if (auxRowResizing) {
        const deltaY = (event.clientY - auxRowResizeRef.current.startY) / scale;
        const container = document.querySelector('.auxiliary-panel');
        if (!container) return;
        const totalHeight = container.clientHeight;
        if (totalHeight <= 0) return;
        const deltaPercent = (deltaY / totalHeight) * 100;
        setAuxEditorHeight(Math.max(10, Math.min(90, auxRowResizeRef.current.startHeight + deltaPercent)));
      }
    }

    function handleMouseUp() {
      const wasAuxResize = auxResizing || auxRowResizing;
      setSidebarResizing(false);
      setLeftPanelResizing(false);
      setAuxResizing(false);
      setAuxRowResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (wasAuxResize) {
        useLayoutStore.setState({ auxPanelWidth, auxEditorHeight });
      }
    }

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [auxEditorHeight, auxPanelWidth, auxResizing, auxRowResizing, sidebarResizing, leftPanelResizing, zoom]);

  const shortcutHandlerRef = useRef<(actionId: string, event: KeyboardEvent) => boolean>(() => false);
  shortcutHandlerRef.current = (actionId: string, event: KeyboardEvent) => {
    switch (actionId) {
      case 'toggleInteractionMode':
        // Same id so saved key bindings carry over; it now flips the focused
        // agent pane between Terminal and Chat instead of the whole window.
        if (!event.repeat) toggleActiveTerminalChatView();
        return true;
      case 'commandPalette':
        toggleCommandPalette();
        return true;
      case 'openSettings':
        openSettings();
        return true;
      case 'toggleSidebar':
        toggleSidebar();
        return true;
      case 'toggleRightSidebar':
        if (botsLayerOpen) return true;
        if (rightSidebarOpen) closeRightSidebar();
        else if (!activeProjectIdValue) {
          rightSidebarVisible.set(true);
          useLayoutStore.getState().setRightDrawerTool(null);
        } else openRightSidebar();
        return true;
      case 'newWorkspace':
        withTransition(() => {
          newFolderPromptOpen.set(true);
        });
        return true;
      case 'goToTerminal': {
        openTerminalTab();
        return true;
      }
      case 'goToEditor':
        closeBots();
        // setActiveView already asks the room system to focus the editor —
        // a bare setFocusedRoom on top of it would skip claimSplitSlot.
        setActiveView('editor');
        return true;
      case 'goToPreview':
        togglePanelRoom('preview');
        return true;
      case 'goToTasks':
        togglePanelRoom('tasks');
        return true;
      case 'goToSketch':
        togglePanelRoom('sketch');
        return true;
      case 'goToLibrary':
        togglePanelRoom('library');
        return true;
      case 'goToReview':
        toggleRightTool('review');
        return true;
      case 'goToHttp':
        toggleRightTool('http');
        return true;
      case 'goToFleet':
        toggleRightTool('fleet');
        return true;
      case 'goToDb':
        toggleRightTool('db');
        return true;
      case 'goToContainers':
        toggleRightTool('containers');
        return true;
      case 'goToToolbox':
        toggleRightTool('toolbox');
        return true;
      case 'openEnvManager':
        toggleRightTool('env');
        return true;
      case 'openSearch':
        toggleFloatingSearch();
        return true;
      case 'searchChats': {
        if (!leftDrawerOpen) toggleSidebar();
        requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('.projects-search-input');
          input?.focus();
          input?.select();
        });
        return true;
      }
      case 'newProjectChat': {
        if (botsLayerOpen) closeBots();
        if (standaloneLayerOpen) dismissStandaloneChat();
        if (project) {
          hideStageTools();
          const record = createProjectListChat(project.id, project.root_path);
          showProjectListChat(project.id, record.id);
        } else {
          newStandaloneStructuredChat();
        }
        return true;
      }
      case 'reopenClosedChat': {
        const reopened = reopenLatestClosedChat(project?.id ?? null);
        if (!reopened) {
          showToast('No recently closed chat to reopen.', 'info', 3000);
          return true;
        }
        if (botsLayerOpen) closeBots();
        if (reopened.standalone || !reopened.projectId) {
          showStandaloneStructuredChat(reopened.id);
        } else {
          if (standaloneLayerOpen) dismissStandaloneChat();
          hideStageTools();
          showProjectListChat(reopened.projectId, reopened.id);
        }
        showToast(`Reopened "${reopened.title || 'chat'}"`, 'info', 2500);
        return true;
      }
      case 'toggleStandaloneChat': {
        if (botsLayerOpen) closeBots();
        if (standaloneLayerOpen) {
          dismissStandaloneChat();
        } else {
          const selected = get(selectedStandaloneChatId);
          const existing = selected ? get(structuredSessions)[selected] : null;
          if (existing && !existing.listChat && !existing.archived) {
            showStandaloneStructuredChat(existing.id);
          } else {
            startStandaloneStructuredChat();
          }
        }
        return true;
      }
      case 'newStandaloneChat': {
        if (botsLayerOpen) closeBots();
        newStandaloneStructuredChat();
        return true;
      }
      case 'toggleBots': {
        if (showingBots) closeBots();
        else openBots(get(selectedBotId) ?? null);
        return true;
      }
      case 'goToFiles': {
        closeBots();
        if (rightSidebarOpen && activeRightTab?.surface === 'files') {
          closeRightTab(activeRightTab);
        } else {
          openRightSurfaceTab('files');
        }
        return true;
      }
      case 'goToMobile':
        toggleRightTool('mobile');
        return true;
      case 'saveFile':
        saveActiveFile();
        return true;
      case 'openFolder':
        void openProjectOnBlankThread(openProject).then((opened) => { if (opened) closeBots(); });
        return true;
      case 'newTerminal': {
        closeBots();
        const isDev = ambientLayout === 'development';
        if (isDev) {
          closeStandaloneChat();
          setDevTerminalRoomOpen(true);
          focusRoom('dev-terminal');
          void createTerminalSession(undefined, undefined, undefined, { isDev: true });
        } else {
          openTerminalTab(true);
        }
        return true;
      }
      case 'formatDocument':
        void formatActiveFile();
        return true;
      case 'spawnAgent':
        openAgentSpawn();
        return true;
      case 'cycleAmbientLayout':
        // Two reachable arrangements now that Fleet is an action rather than a
        // mode: Focus ↔ Split.
        switchAmbientLayout(ambientLayout === 'focus' ? 'gallery' : 'focus');
        return true;
      default:
        return false;
    }
  };

  useEffect(() => {
    function isRecordingShortcut(): boolean {
      const active = document.activeElement as HTMLElement | null;
      return active?.getAttribute?.('data-shortcut-recorder') === 'true';
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      // A modal dialog is open — its keys are the modal's, not the app's. A
      // shortcut firing behind Settings (e.g. Ctrl+` while choosing a shell)
      // is a real reported bug; the modal hook registers itself in the shared
      // counter so every global handler can stand down at once.
      if (isModalOpen() || isRecordingShortcut()) return;
      const matched = (shortcuts || []).find((shortcut) => shortcut && matchShortcut(event, shortcut.keys));
      if (!matched) return;

      // Built-in shortcuts dispatch by their own id; custom shortcuts point at an
      // app action via `action`, so we drive the same switch through that id.
      const actionId = matched.id.startsWith('custom_') ? matched.action : matched.id;
      if (!actionId) return;

      // Zoom is owned by App.tsx; dictation is handled in the capture-phase
      // listener below so it never double-fires or gets eaten here.
      if (actionId === 'zoomIn' || actionId === 'zoomOut' || actionId === 'resetZoom' || actionId === 'transcribeToTerminal') {
        return;
      }

      if (shortcutHandlerRef.current(actionId, event)) {
        event.preventDefault();
      }
    }

    /**
     * The transcription hotkey gets its own CAPTURE-phase listener.
     *
     * `handleKeyDown` below runs in the bubble phase, which is too late when a
     * terminal has focus: xterm sees the key first and forwards anything it
     * doesn't claim straight to the shell, so the dictation key would also be
     * typed into whatever is running. Capturing at the window means we see it
     * before xterm and can stop it there — the whole point of a dictation key
     * is that it works from anywhere in the app, terminals included.
     *
     * Only this one action is handled here; everything else keeps the bubble
     * path so panes can still claim their own keys first.
     *
     * It also deliberately does NOT stand down for `isModalOpen()`. Every other
     * shortcut should: a dialog owns its keys. But dictation is an input method,
     * not navigation, and the modals ARE text-entry surfaces — Task Editor,
     * Clone Repo, Create Project, Agent Spawn, Settings. Gating on the modal
     * counter made the key dead in exactly the places you most want to dictate
     * into, leaving the terminal as the only thing that ever worked.
     */
    function handleTranscriptionKeyDown(event: KeyboardEvent) {
      if (isRecordingShortcut()) return;
      // A held key repeats. Without this, holding the hotkey for a moment fires
      // keydown over and over and every repeat reads as another tap — start,
      // send, start, send — which is how a single deliberate press ended up
      // delivering nothing.
      if (event.repeat) return;
      const matchesTranscribe = (shortcuts || []).some((shortcut) => {
        if (!shortcut) return false;
        const actionId = shortcut.id.startsWith('custom_') ? shortcut.action : shortcut.id;
        return actionId === 'transcribeToTerminal' && matchShortcut(event, shortcut.keys);
      });
      if (!matchesTranscribe) return;
      event.preventDefault();
      event.stopPropagation();
      // The dictation hotkey is mode-routed: in conversational mode it must aim
      // at the chat composer (force-focusing it, so the capture can never fall
      // back to a hidden CLI terminal) — in CLI mode it goes to the caret's
      // field or the terminal the user is in.
      if (get(interactionMode) === 'chat') {
        toggleChatModeTranscription();
      } else {
        toggleTerminalTranscription();
      }
    }

    window.addEventListener('keydown', handleTranscriptionKeyDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleTranscriptionKeyDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [shortcuts]);

  function startSidebarResize(event: React.MouseEvent) {
    setSidebarResizing(true);
    sidebarResizeRef.current = { startX: event.clientX, startWidth: layoutState.sidebarWidth };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function startLeftPanelResize(event: React.MouseEvent) {
    event.preventDefault();
    setLeftPanelResizing(true);
    leftPanelResizeRef.current = { startX: event.clientX, startWidth: leftPanelWidthFit };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  // The right drawer's resize runs on POINTER events with pointer capture, not
  // on the shared window mouse handlers the other panels use. The width is only
  // written back to storage when the drag ends, and a `mouseup` released outside
  // the Tauri window never arrives — so the drawer would look resized for the
  // rest of the session and open at the old width next time. Capture guarantees
  // both the moves and the release land on the handle, wherever the pointer is.
  // The live flag is a ref, not the `rightDrawerResizing` state, so a move that
  // arrives before React re-renders is not dropped; the state only drives the
  // `.resizing` class.
  function startRightDrawerResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setRightDrawerResizing(true);
    rightDrawerResizeRef.current = {
      startX: event.clientX,
      startWidth: rightDrawerWidthFit,
      active: true,
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function moveRightDrawerResize(event: React.PointerEvent<HTMLDivElement>) {
    if (!rightDrawerResizeRef.current.active) return;
    const scale = zoom / 100;
    // Drawer is anchored to the right edge, so dragging its left handle
    // leftwards (negative deltaX) widens it.
    const delta = (rightDrawerResizeRef.current.startX - event.clientX) / scale;
    const maxCap = wideRightSidebar ? PREVIEW_DRAWER_MAX_WIDTH : RIGHT_DRAWER_MAX_WIDTH;
    const maxAllowedWidth = Math.min(maxCap, window.innerWidth / scale - 250 - 48);
    const raw = Math.min(maxAllowedWidth, rightDrawerResizeRef.current.startWidth + delta);
    const width = wideRightSidebar ? clampPreviewDrawerWidth(raw) : clampRightDrawerWidth(raw);
    useLayoutStore.setState(wideRightSidebar ? { previewDrawerWidth: width } : { rightDrawerWidth: width });
  }

  function endRightDrawerResize() {
    if (!rightDrawerResizeRef.current.active) return;
    rightDrawerResizeRef.current.active = false;
    setRightDrawerResizing(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // Persist the final width — the live drag wrote straight to the store, which
    // does not touch storage. This is the only place the new width is saved.
    const state = useLayoutStore.getState();
    if (wideRightSidebar) state.setPreviewDrawerWidth(state.previewDrawerWidth);
    else state.setRightDrawerWidth(state.rightDrawerWidth);
  }

  // --- LEFT workspace rail -------------------------------------------------
  // The left rail is deliberately limited to the project list and the two global
  // room launchers. File/navigation panels live in the right sidebar.
  const leftDrawerOpen = layoutState.sidebarVisible;
  useEffect(() => {
    if (!leftDrawerOpen) closeUsagePanel();
  }, [leftDrawerOpen]);
  const leftActiveTool: LeftDrawerTool | null = leftDrawerOpen ? 'projects' : null;
  const leftDrawerTools: readonly LeftDrawerTool[] = ['projects'];
  const rightSidebarTab = useStore(rightSidebarTabStore);
  const rightNavigatorTool: RightNavigatorTool = (RIGHT_NAVIGATOR_TOOLS as readonly string[]).includes(rightSidebarTab)
    ? rightSidebarTab as RightNavigatorTool
    : 'files';
  const rightNavigatorTools: readonly RightNavigatorTool[] = RIGHT_NAVIGATOR_TOOLS.filter(
    (tool) => tool !== 'snapshots' || showSnapshotsTab,
  );
  const rightSidebarOpen = useStore(rightSidebarVisible);
  const [expandRight, setExpandRight] = useState(false);
  const rightExpanded = expandRight && rightSidebarOpen && !botsLayerOpen;
  const chatReview = useStore(chatDiffReview);
  const standaloneTurnReview = chatReview?.kind === 'turn' && chatReview.standalone;
  // Preview can be docked in this sidebar instead of being a stage room. It
  // stays mounted while another tab is showing — hiding it is a visibility
  // change, so the page inside never reloads (the same rule the stage applies
  // through `isPersistentRoomId`).
  const previewDockedOpen = layoutState.previewVisible && layoutState.previewDocked;
  // The project's browser stays loaded while the sidebar is closed or on another
  // tab: an agent goes on in its page, and a chat that has the browser closed
  // does not make the page reload in the chat that has it open.
  const agentPageLive = useStore(previewTabs).some((tab) => tab.agentLive);
  const [browserStarted, setBrowserStarted] = useState(false);
  const keepBrowserLoaded = isElectronRuntime() && (previewDockedOpen || !layoutState.previewVisible || projectSwitching)
    && (agentPageLive || browserStarted);
  const showingDockedPreview =
    previewDockedOpen && rightSidebarTab === 'preview' && rightDrawerToolOf(layoutState) === null;
  useEffect(() => {
    if (agentPageLive || (showingDockedPreview && rightSidebarOpen)) setBrowserStarted(true);
  }, [agentPageLive, showingDockedPreview, rightSidebarOpen]);
  // Tabs are declared here (not with the rest of the tab code below) because
  // the sidebar's width depends on whether the Editor tab is showing.
  type RightSurfaceId = 'preview' | 'sidechat' | 'editor' | 'terminal' | RightNavigatorTool | RightTool;
  type RightSidebarTabItem = { id: string; surface: RightSurfaceId; previewTabId?: string; subagent?: boolean; sidePaneId?: number };
  // Kept per project: each one comes back with its own tabs, not the last one's.
  const [rightTabs, setRightTabs] = useProjectPanelState<RightSidebarTabItem[]>('rightSidebarTabs', []);
  const [activeRightTabId, setActiveRightTabId] = useProjectPanelState<string | null>('rightSidebarActiveTab', null);
  const activeRightTab = rightTabs.find((t) => t.id === activeRightTabId) ?? null;
  const showingBrowserTab = rightSidebarOpen && activeRightTab?.surface === 'preview';
  const showingEditorTab = rightSidebarOpen && activeRightTab?.surface === 'editor';
  const showingTerminalTab = rightSidebarOpen && activeRightTab?.surface === 'terminal';
  // The docked Preview, Editor, and Terminal tabs share a wider width. See `previewDrawerWidth`.
  // The tab can become visible before the drawer store catches up on a thread switch.
  /** The chat on screen, which the right sidebar belongs to. */
  const layoutChatId = botsLayerOpen
    ? null
    : standaloneLayerOpen
      ? activeStandaloneRecord?.id ?? null
      : openProjectListChat && openProjectListChat.projectId === activeProjectIdValue
        ? openProjectListChat.recordId
        : null;

  // While a project switch is still loading, the tabs are its last thread's:
  // go by the thread being opened, or the width jumps when the switch ends.
  const incomingLayout = projectSwitching && layoutChatId ? loadChatLayout(layoutChatId) : null;
  const incomingSurface = incomingLayout?.tabs.find((tab) => tab.id === incomingLayout.activeTabId)?.surface;
  const wideRightSidebar = incomingLayout
    ? incomingSurface === 'preview' || incomingSurface === 'editor' || incomingSurface === 'terminal'
    : showingBrowserTab || showingDockedPreview || showingEditorTab || showingTerminalTab;
  const rightSidebarWidth = wideRightSidebar ? layoutState.previewDrawerWidth : layoutState.rightDrawerWidth;

  function showDockedPreview() {
    chooseRightSurface();
    rightSidebarVisible.set(true);
    rightSidebarTabStore.set('preview');
    // `apply…`, not `setRightDrawerTool`: closing a utility to make room for
    // the Preview tab must not also move the stage.
    if (rightDrawerToolOf(useLayoutStore.getState()) !== null) {
      useLayoutStore.getState().applyRightDrawerTool(null);
    }
  }

  // Bring the sidebar up on the Preview tab whenever Preview newly opens there,
  // whichever path opened it (dock button, shortcut, an agent, a dev server).
  // Not when a project switch restored it: that project's own sidebar state
  // was restored with it, and forcing the sidebar open would override it. The
  // restore is async and lands across several renders, so the id check alone
  // misses it; `projectSwitching` covers the whole restore.
  const prevPreviewDockedOpenRef = useRef({ open: previewDockedOpen, projectId: activeProjectIdValue });
  useLayoutEffect(() => {
    // Switched on for an agent whose chat is not on screen: load it, show nothing.
    const behind = previewOpenedBehind.current;
    previewOpenedBehind.current = false;
    const was = prevPreviewDockedOpenRef.current;
    prevPreviewDockedOpenRef.current = { open: previewDockedOpen, projectId: activeProjectIdValue };
    if (projectSwitching || was.projectId !== activeProjectIdValue) return;
    if (previewDockedOpen && !was.open && !behind) showDockedPreview();
  }, [previewDockedOpen, activeProjectIdValue, projectSwitching]);

  // Beyond this width only the fluid stage grows. Keep the snapshot stable
  // so dragging the window doesn't re-render the entire shell on every pixel.
  const stageMinWidth = wideRightSidebar ? 320 : STAGE_MIN_WIDTH;
  // The frame has no gutters, only a hairline beside each open drawer.
  const gutters = (leftDrawerOpen ? 1 : 0) + (rightSidebarOpen ? 1 : 0);
  const fitWidth = Math.ceil((zoom / 100) * Math.max(
    640,
    gutters + stageMinWidth + (leftDrawerOpen ? layoutState.leftPanelWidth : 0)
      + (rightSidebarOpen ? rightSidebarWidth : 0),
    layoutState.leftPanelWidth + 298,
    visiblePanels.length ? auxPanelWidth + 358 : 0,
  ));
  const windowWidth = useSyncExternalStore(subscribeWindowSize, () => Math.min(window.innerWidth, Math.max(500, fitWidth)));

  // Keep the left navigator available at narrow widths. It is a user-owned
  // choice now: the close button/title-bar toggle can hide it, but resizing the
  // window must not silently change that choice underneath them.
  useEffect(() => {
    if (windowWidth < 500 || document.hidden) return;
    const effectiveWindowWidth = windowWidth / (zoom / 100);
    if (effectiveWindowWidth < 640) {
      return;
    }

    const maxAllowedWidth = Math.min(LEFT_PANEL_MAX_WIDTH, effectiveWindowWidth - 250 - 48);
    if (layoutState.leftPanelWidth > maxAllowedWidth) {
      useLayoutStore.setState({ leftPanelWidth: Math.max(LEFT_PANEL_MIN_WIDTH, maxAllowedWidth) });
    }
  }, [layoutState.leftPanelWidth, layoutState.sidebarVisible, windowWidth, zoom]);

  useEffect(() => {
    if (windowWidth < 500 || document.hidden) return;
    if (visiblePanels.length > 0 && auxPanelWidth > auxMaxWidth(windowWidth)) {
      setAuxPanelWidth(Math.max(200, auxMaxWidth(windowWidth)));
    }
  }, [auxPanelWidth, layoutState.sidebarVisible, layoutState.leftPanelWidth, visiblePanels.length, windowWidth, zoom]);

  // Drawer widths as rendered: the saved widths, squeezed only when the window
  // is too narrow to also give the stage a usable width.
  const { left: leftPanelWidthFit, right: rightDrawerWidthFit } = fitDrawerWidths({
    available: windowWidth / (zoom / 100) - gutters,
    left: layoutState.leftPanelWidth,
    right: rightSidebarWidth,
    leftOpen: leftDrawerOpen,
    rightOpen: rightSidebarOpen,
    stageMinWidth,
  });

  useEffect(() => {
    if (!showSnapshotsTab && rightNavigatorTool === 'snapshots') {
      rightSidebarTabStore.set('files');
    }
  }, [rightNavigatorTool, showSnapshotsTab]);

  function selectLeftTool(tool: LeftDrawerTool) {
    persistLayoutPatch({ sidebarVisible: true, sidebarTab: tool as SidebarTab });
  }
  function closeLeftDrawer() {
    closeUsagePanel();
    persistLayoutPatch({ sidebarVisible: false });
  }
  function toggleLeftTool(tool: LeftDrawerTool) {
    if (leftActiveTool === tool) closeLeftDrawer();
    else selectLeftTool(tool);
  }

  function renderLeftUtilityPanel() {
    if (!leftDrawerOpen) return null;

    return (
      <aside
        className="left-utility-panel left-sidebar bento-card"
        style={{
          width: 'var(--left-sidebar-width)',
          '--left-sidebar-width': `${leftPanelWidthFit}px`,
        } as React.CSSProperties}
        aria-label="Projects"
      >
        <PanelSnow />
        <div
          className="left-drawer-resize-handle"
          onMouseDown={startLeftPanelResize}
          role="separator"
          aria-orientation="vertical"
        />
        <header className="left-sidebar-header">
          <div className="left-sidebar-heading">
            <span className="left-sidebar-app-name" aria-label="Spacron">
              <span className="left-sidebar-app-logo" aria-hidden="true" />
              pacron
            </span>
          </div>
          <button
            className="left-sidebar-collapse-btn"
            onClick={() => closeLeftDrawer()}
            title="Hide left sidebar"
            aria-label="Hide left sidebar"
          >
            <Icon><path d="m15 18-6-6 6-6" /></Icon>
          </button>
        </header>

        <div className="drawer-body">
          <ProjectHUD tools={[tasksItem, sketchItem, libraryItem]} />
        </div>

        <UsagePanel />
        <footer className="left-sidebar-footer">
          <UsageCounter />
          <button
            type="button"
            className="left-sidebar-theme-btn"
            onClick={cycleAppearance}
            title={`Appearance: ${currentAppearance}. Click to switch.`}
            aria-label={`Appearance: ${currentAppearance}. Click to switch.`}
          >
            <Icon>
              {currentAppearance === 'system' ? (
                <>
                  <rect x="3" y="4" width="18" height="12" rx="2" />
                  <path d="M8 20h8M12 16v4" />
                </>
              ) : currentAppearance === 'light' ? (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </>
              ) : (
                <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3 6.7 6.7 0 0 0 21 12.8Z" />
              )}
            </Icon>
          </button>
          <button
            type="button"
            className="left-sidebar-settings-btn"
            onClick={() => openSettings()}
            title="Settings"
            aria-label="Settings"
          >
            <Icon><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></Icon>
          </button>
        </footer>
      </aside>
    );
  }

  // --- RIGHT workspace tools sidebar --------------------------------------
  // Files/search/source control/problems/snippets are the first group. The
  // existing layout-backed utilities follow them in the same sidebar.
  const rightActiveTool: RightTool | null = rightDrawerToolOf(layoutState);
  const rightDrawerOpen = rightActiveTool !== null;
  useLayoutEffect(() => {
    // Shortcuts and restored project state can open a utility without going
    // through this sidebar's tab button. Keep the shared last-tab memory in
    // sync with those paths too.
    if (rightActiveTool) rightSidebarTabStore.set(rightActiveTool);
  }, [rightActiveTool]);

  function selectRightNavigatorTool(tool: RightNavigatorTool) {
    chooseRightSurface();
    rightSidebarVisible.set(true);
    rightSidebarTabStore.set(tool);
    useLayoutStore.getState().setRightDrawerTool(null);
  }

  function selectRightTool(tool: RightTool) {
    chooseRightSurface();
    rightSidebarVisible.set(true);
    rightSidebarTabStore.set(tool);
    useLayoutStore.getState().setRightDrawerTool(tool);
  }
  function closeRightUtility() {
    useLayoutStore.getState().setRightDrawerTool(null);
  }
  function closeRightSidebar() {
    rightSidebarVisible.set(false);
    closeRightUtility();
  }
  function toggleRightTool(tool: RightTool) {
    const leavingBots = get(botsOpen) || get(arenaOpen);
    if (leavingBots) closeBots();
    if (!leavingBots && rightSidebarOpen && rightActiveTool === tool) {
      if (activeRightTab && activeRightTab.surface === tool) {
        closeRightTab(activeRightTab);
      } else {
        closeRightUtility();
        closeRightSidebar();
      }
    } else {
      hideStageToolsForRightSidebar();
      selectRightTool(tool);
    }
  }

  // --- Right sidebar tabs ----------------------------------------------------
  // The sidebar holds a row of tabs, each one an instance of a surface; the
  // same surface may be open in several tabs. "+" opens the surface menu, and
  // with no tabs the body shows the centred "Open a tool" list instead.
  // Tabs are the view; the layout stores still say which surface is showing,
  // so shortcuts, agents and project restores keep working: when the stores
  // move to a surface on their own, the matching tab is selected (or added).
  const [surfaceMenuAnchor, setSurfaceMenuAnchor] = useState<DOMRect | null>(null);
  const rightTabSeqRef = useRef(0);
  // Set when something opens a specific surface while the sidebar is closed,
  // so the open that follows shows that surface rather than the restored tab.
  const rightSurfaceChosenRef = useRef(false);
  const focusOnMount = useCallback((node: HTMLElement | null) => node?.focus({ preventScroll: true }), []);

  const storeRightSurface: RightSurfaceId = showingDockedPreview
    ? 'preview'
    : rightActiveTool ?? rightNavigatorTool;

  function chooseRightSurface() {
    if (!rightSidebarOpen) rightSurfaceChosenRef.current = true;
  }

  function newRightTab(surface: RightSurfaceId, previewTabId?: string): RightSidebarTabItem {
    rightTabSeqRef.current += 1;
    return { id: `rtab-${rightTabSeqRef.current}`, surface, previewTabId };
  }

  const PROJECT_FREE_RIGHT_SURFACES: ReadonlySet<RightSurfaceId> = new Set<RightSurfaceId>([
    'preview',
    'toolbox',
    'http',
    'db',
    'mobile',
    'terminal',
  ]);
  const isSurfaceBlockedWithoutProject = (surface: RightSurfaceId): boolean => {
    // Every surface opens with no project; the ones that need a project show
    // their own empty state. Side chats still open only from /side.
    return false;
  };
  const isProjectOnlySurface = (surface: RightSurfaceId): boolean =>
    !PROJECT_FREE_RIGHT_SURFACES.has(surface);

  /** Point the layout stores at a tab's surface. */
  function applyRightTab(tab: RightSidebarTabItem) {
    // Side chat, editor, and normal terminal tabs have no right-drawer tool store behind them.
    if (tab.surface === 'sidechat' || tab.surface === 'editor' || tab.surface === 'terminal') return;
    if (isSurfaceBlockedWithoutProject(tab.surface)) return;
    if (tab.surface === 'preview' && layoutState.previewVisible && !layoutState.previewDocked) return;
    if (tab.surface === 'preview') {
      if (tab.previewTabId && get(previewTabs).some((p) => p.id === tab.previewTabId)) {
        selectPreviewBrowserTab(tab.previewTabId);
      }
      if (previewDockedOpen) showDockedPreview();
      else setPreviewDocked(true);
    } else if ((RIGHT_NAVIGATOR_TOOLS as readonly string[]).includes(tab.surface)) {
      selectRightNavigatorTool(tab.surface as RightNavigatorTool);
    } else {
      selectRightTool(tab.surface as RightTool);
    }
  }

  function activateRightTab(tab: RightSidebarTabItem) {
    if (isProjectOnlySurface(tab.surface)) {
      closeBots();
    }
    setActiveRightTabId(tab.id);
    applyRightTab(tab);
  }

  /** "+" menu / picker: focus an already-open tab for `surface`, or open a new one. */
  function openRightSurfaceTab(surface: RightSurfaceId) {
    // Side chats open only from /side in an agent chat, which adds the tab.
    if (surface === 'sidechat') return;
    if (isSurfaceBlockedWithoutProject(surface)) return;
    if (surface === 'preview' && layoutState.previewVisible && !layoutState.previewDocked) return;
    setSurfaceMenuAnchor(null);
    if (surface === 'terminal') {
      openTerminalTab(rightTabs.some((t) => t.surface === 'terminal'));
      return;
    }
    hideStageToolsForRightSidebar();
    const existing = rightTabs.find((t) => t.surface === surface);
    if (existing) {
      activateRightTab(existing);
      return;
    }
    const previewTabId = surface === 'preview' ? get(activePreviewTabId) : undefined;
    const tab = newRightTab(surface, previewTabId);
    setRightTabs((tabs) => [...tabs, tab]);
    activateRightTab(tab);
  }

  const revealTerminalReq = useStore(terminalTabRevealRequest);
  useEffect(() => {
    if (!revealTerminalReq) return;
    terminalTabRevealRequest.set(null);
    if (ambientLayout === 'development') {
      closeBots();
      setDevTerminalRoomOpen(true);
      focusRoom('dev-terminal');
      return;
    }
    closeBots();
    hideStageToolsForRightSidebar();
    const existing = rightTabs.find((t) => t.surface === 'terminal');
    if (existing) setActiveRightTabId(existing.id);
    else {
      const tab = newRightTab('terminal');
      setRightTabs((tabs) => [...tabs, tab]);
      setActiveRightTabId(tab.id);
    }
    rightSidebarVisible.set(true);
    setTerminalRoomOpen(true);
  }, [revealTerminalReq]);

  /** Show normal shell terminals as a tab in this sidebar (one tab, reused). */
  function openTerminalTab(createNewShell = false) {
    closeBots();
    hideStageToolsForRightSidebar();
    const existing = rightTabs.find((t) => t.surface === 'terminal');
    if (existing) setActiveRightTabId(existing.id);
    else {
      const tab = newRightTab('terminal');
      setRightTabs((tabs) => [...tabs, tab]);
      setActiveRightTabId(tab.id);
    }
    rightSidebarVisible.set(true);
    setTerminalRoomOpen(true);
    // No project: a chat's terminals belong to its placeholder project so they can be
    // created and listed like any other, starting in the chat's own folder.
    const ownerId = noProjectTerminals ? noProjectOwnerId : activeProjectIdValue!;
    // Only when nothing is active: behind a no-project chat the real project
    // stays active, and agents and MCP must keep pointing at it.
    if (activeProjectIdValue == null) setActiveTerminalProject(noProjectOwnerId);
    const createShell = async () => {
      // Always name the folder: mid-switch the backend's fallback is still the
      // previous project's root.
      const cwd = noProjectTerminals
        ? await noProjectTerminalFolder(activeStandaloneRecord?.id ?? null)
        : workingRootFor(ownerId, project?.root_path);
      await createTerminalSession(cwd, undefined, ownerId);
    };
    const openShell = () => void createShell().catch((error) => {
      showToast(`Couldn't open a terminal: ${error instanceof Error ? error.message : String(error)}`, 'error');
    });
    // Judge by real shells, not pane slots: an agent session can occupy a pane
    // (or the startup claim can already be spent) and the tab must still open
    // a terminal of its own.
    const shellCount = () => (get(projectTerminalStates).get(ownerId)?.sessions ?? []).filter((s) => !isAgentSession(s) && !s.hidden && s.isRunning).length;
    if (shellCount() > 0) {
      if (createNewShell) openShell();
      return;
    }
    if (claimStartupShell(ownerId)) {
      openShell();
    } else {
      // Another opener holds the claim; if it produced no shell, make one.
      window.setTimeout(() => { if (shellCount() === 0) openShell(); }, 700);
    }
  }

  /** Show the editor as a tab in this sidebar (one tab, reused for every file). */
  function openEditorTab() {
    if (activeProjectIdValue == null && standaloneRootPath == null) return;
    closeBots();
    const existing = rightTabs.find((t) => t.surface === 'editor');
    if (existing) setActiveRightTabId(existing.id);
    else {
      const tab = newRightTab('editor');
      setRightTabs((tabs) => [...tabs, tab]);
      setActiveRightTabId(tab.id);
    }
    rightSidebarVisible.set(true);
  }

  // Everything that reveals the editor (file explorer, chat file links, the
  // palette, restored layouts) sets `editorVisible`; the editor lives in this
  // sidebar rather than on the stage, so turn that request into a tab before
  // paint for a seamless switch from Files.
  useLayoutEffect(() => {
    if (!layoutState.editorVisible || projectSwitching) return;
    openEditorTab();
    useLayoutStore.setState({ editorVisible: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutState.editorVisible, projectSwitching]);

  // Preload the EditorPanel chunk while browsing Files so opening the first
  // file switches straight into the editor without a loading flash.
  useEffect(() => {
    if (rightSidebarOpen && activeRightTab?.surface === 'files') {
      void import('$lib/components/editor/EditorPanel.tsx');
    }
  }, [rightSidebarOpen, activeRightTab?.surface]);

  // When the user closes the last open file in the editor, close the Editor
  // sidebar tab too (returning cleanly to Files or the previous tab).
  const prevEditorFileCountRef = useRef({ count: editorOpenFileCount, projectId: activeProjectIdValue });
  useEffect(() => {
    const prev = prevEditorFileCountRef.current;
    prevEditorFileCountRef.current = { count: editorOpenFileCount, projectId: activeProjectIdValue };
    if (projectSwitching || prev.projectId !== activeProjectIdValue) return;
    if (prev.count > 0 && editorOpenFileCount === 0) {
      const editorTab = rightTabs.find((t) => t.surface === 'editor');
      if (editorTab) closeRightTab(editorTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorOpenFileCount, activeProjectIdValue, projectSwitching]);

  // Refit xterm panes when the sidebar Terminal tab becomes visible or resizes.
  useEffect(() => {
    if (!showingTerminalTab) return;
    notifyPanesResized();
    const timer = window.setTimeout(() => notifyPanesResized(), 220);
    return () => window.clearTimeout(timer);
  }, [showingTerminalTab, rightDrawerWidthFit]);

  const mobileExplicitlyClosedRef = useRef(false);
  function removeRightTab(tab: RightSidebarTabItem) {
    const index = rightTabs.findIndex((t) => t.id === tab.id);
    const remaining = rightTabs.filter((t) => t.id !== tab.id);
    setRightTabs(remaining);
    // Closing the tab ends the side chat; the conversation stays in /history.
    if (tab.sidePaneId != null) {
      removeSideChat(tab.sidePaneId);
      if (!tab.subagent) void killSession(tab.sidePaneId);
    }
    if (tab.surface === 'preview' && tab.previewTabId && !pageInOtherLayout(tab.previewTabId, layoutChatId)) {
      // Release only this page. Other projects still own guests in the shared host.
      if (get(previewTabs).some((page) => page.id === tab.previewTabId)) closePreviewBrowserTab(tab.previewTabId);
    }
    if (activeRightTabId !== tab.id) return;
    const next = remaining[Math.max(0, index - 1)] ?? null;
    if (next) activateRightTab(next);
    else {
      setActiveRightTabId(null);
      closeRightSidebar();
    }
  }

  function closeRightTab(tab: RightSidebarTabItem) {
    if (tab.surface === 'review') chatDiffReview.set(null);
    if (tab.surface === 'mobile') {
      mobileExplicitlyClosedRef.current = true;
    }
    if (tab.surface === 'terminal') {
      const live = liveShellsOf('terminal');
      if (live.length > 0) {
        setPendingTerminalClose({ room: 'terminal', count: live.length });
        return;
      }
      setTerminalRoomOpen(false);
    }
    removeRightTab(tab);
  }

  /** The stores moved to `surface` on their own: select or add its tab. */
  function followStoreSurface(surface: RightSurfaceId) {
    if (isSurfaceBlockedWithoutProject(surface)) return;
    if (activeRightTab?.surface === surface) return;
    const previewId = surface === 'preview' ? get(activePreviewTabId) : undefined;
    const existing =
      (previewId ? rightTabs.find((t) => t.surface === 'preview' && t.previewTabId === previewId) : undefined)
      ?? rightTabs.find((t) => t.surface === surface);
    if (existing) {
      setActiveRightTabId(existing.id);
      return;
    }
    const tab = newRightTab(surface, previewId);
    setRightTabs((tabs) => [...tabs, tab]);
    setActiveRightTabId(tab.id);
  }

  // Every effect from here to the one that puts a chat's sidebar back runs
  // before paint, so a switch shows the new chat's sidebar in its first frame.
  // They share refs, so none may go back to a plain effect on its own.
  useLayoutEffect(() => {
    if (!chatReview) return;
    if (projectSwitching || botsLayerOpen || standaloneLayerOpen !== standaloneTurnReview) {
      chatDiffReview.set(null);
      return;
    }
    const existing = rightTabs.find((tab) => tab.surface === 'review');
    const reviewTab = existing ?? newRightTab('review');
    if (!existing) setRightTabs((tabs) => [...tabs, reviewTab]);
    setActiveRightTabId(reviewTab.id);
    chooseRightSurface();
    rightSidebarTabStore.set('review');
    useLayoutStore.getState().applyRightDrawerTool('review');
    rightSidebarVisible.set(true);
  }, [chatReview, projectSwitching, standaloneLayerOpen, botsLayerOpen]);

  useLayoutEffect(() => {
    chatOnScreen.set({ chatId: layoutChatId, projectId: activeProjectIdValue ?? null });
  }, [layoutChatId, activeProjectIdValue]);

  // Closing the drawer clears expansion. Switching chats restores it below.
  useLayoutEffect(() => {
    if (!layoutChatId || !rightSidebarOpen) setExpandRight(false);
  }, [layoutChatId, activeProjectIdValue, rightSidebarOpen, botsLayerOpen]);

  // --- Side chats: one tab each, in the chat they were opened from -----------
  const sideChatState = useStore(sideChats);
  const openingSideChatRef = useRef(false);
  const sideTabId = (paneId: number) => `rtab-side-${paneId}`;

  useEffect(() => {
    const activeVirtualPanes = get(structuredChatPanes);
    for (const chat of sideChatState.list) {
      const virtualAlive = isVirtualStructuredPane(chat.paneId) && Boolean(activeVirtualPanes[chat.paneId]);
      if (!virtualAlive && !crossProjectSessions.some((session) => session.id === chat.paneId)) removeSideChat(chat.paneId);
    }
  }, [crossProjectSessions, sideChatState.list]);

  const sideTabsOnScreen = (): RightSidebarTabItem[] => {
    const seen = new Set<number>();
    return sideChatState.list
      .filter((chat) => {
        if (seen.has(chat.paneId)) return false;
        const owner = sideChatOwner(chat, sideChatState.list, recordForPane);
        if (chat.subagent) {
          const tracked = findSubagentByChildSessionId(chat.paneId);
          const belongs = subagentSideChatBelongsTo({
            chat,
            hasTrackedSubagent: tracked !== null,
            trackedParentRecordId: tracked?.subagent.parentRecordId ?? null,
            ownerRecordId: owner?.id ?? null,
            activeLayoutChatId: layoutChatId,
            activeProjectId: activeProjectIdValue,
          });
          if (!belongs) return false;
          seen.add(chat.paneId);
          return true;
        }
        if (chat.projectId != null && chat.projectId !== activeProjectIdValue) return false;
        if (layoutChatId && owner && owner.id !== layoutChatId) return false;
        seen.add(chat.paneId);
        return true;
      })
      .map((chat) => ({ id: sideTabId(chat.paneId), surface: 'sidechat', sidePaneId: chat.paneId, subagent: chat.subagent }));
  };

  useLayoutEffect(() => {
    const mine = sideTabsOnScreen();
    const wanted = new Set(mine.map((tab) => tab.id));
    const kept = rightTabs.filter((tab) => tab.surface !== 'sidechat' || wanted.has(tab.id));
    const added = mine.filter((side) => !kept.some((tab) => tab.id === side.id));
    if (!added.length && kept.length === rightTabs.length) return;
    setRightTabs([...kept, ...added]);
    if (activeRightTabId && ![...kept, ...added].some((tab) => tab.id === activeRightTabId)) {
      setActiveRightTabId(kept.at(-1)?.id ?? null);
    }
  }, [sideChatState.list, activeProjectIdValue, layoutChatId]);

  useLayoutEffect(() => {
    const show = sideChatState.show;
    if (!show) return;
    const chat = sideChatState.list.find((entry) => entry.paneId === show.paneId);
    const owner = chat
      ? sideChatOwner(chat, sideChatState.list, recordForPane)
        ?? (chat.parentRecordId ? get(structuredSessions)[chat.parentRecordId] ?? null : null)
      : null;
    if (owner && owner.id !== layoutChatId) {
      // It belongs to another chat: leave it showing there, not over this one.
      const id = sideTabId(show.paneId);
      const theirs = loadChatLayout(owner.id) ?? newChatLayout();
      saveChatLayout(owner.id, {
        ...theirs,
        open: true,
        tabs: [...theirs.tabs.filter((tab) => tab.id !== id), { id, surface: 'sidechat', sidePaneId: show.paneId }],
        activeTabId: id,
      }, loadChatReview(owner.id));
      if (show.added) return;
      if (owner.standalone) showStandaloneStructuredChat(owner.id);
      else if (owner.projectId) showProjectListChat(owner.projectId, owner.id);
      return;
    }
    setActiveRightTabId(sideTabId(show.paneId));
    if (!rightSidebarOpen) {
      // Opening must not pull the sidebar back to its last tool.
      openingSideChatRef.current = true;
      rightSidebarVisible.set(true);
    }
  }, [sideChatState.show?.nonce]);

  const paneMemoryRef = useRef(new Map<string, RightSidebarTabItem>());
  const paneMemoryProjectRef = useRef<string | null | undefined>(undefined);
  const rightSyncRef = useRef({ open: rightSidebarOpen, surface: storeRightSurface });
  const rightSwitchedRef = useRef(false);
  useLayoutEffect(() => {
    // Mid-switch the stores are half the old project and half the new one, so
    // nothing here may add a tab or reopen one. Settle once, when it is done.
    if (projectSwitching) {
      rightSwitchedRef.current = true;
      rightSurfaceChosenRef.current = false;
      return;
    }
    if (rightSwitchedRef.current) {
      rightSwitchedRef.current = false;
      rightSyncRef.current = { open: rightSidebarOpen, surface: storeRightSurface };
      if (rightSidebarOpen) followStoreSurface(storeRightSurface);
      return;
    }
    const prev = rightSyncRef.current;
    rightSyncRef.current = { open: rightSidebarOpen, surface: storeRightSurface };
    if (!rightSidebarOpen) {
      rightSurfaceChosenRef.current = false;
      if (prev.open) chatDiffReview.set(null);
      // When right sidebar is closed while mobile device was open, auto-float it over chat
      if (prev.open && (activeRightTab?.surface === 'mobile' || prev.surface === 'mobile')) {
        const explicitlyClosed =
          sessionStorage.getItem('spacron:mobile:explicitly-closed') === '1' || mobileExplicitlyClosedRef.current;
        if (!explicitlyClosed) {
          localStorage.setItem('spacron.mobile.openDeviceOnMount', '1');
          window.dispatchEvent(new CustomEvent('spacron:mobile-float-device'));
        }
        sessionStorage.removeItem('spacron:mobile:explicitly-closed');
        mobileExplicitlyClosedRef.current = false;
      }
      return;
    }
    const opened = !prev.open;
    const chosen = rightSurfaceChosenRef.current;
    rightSurfaceChosenRef.current = false;
    if (opened && openingSideChatRef.current) {
      openingSideChatRef.current = false;
      return;
    }
    if (opened && !chosen && prev.surface === storeRightSurface) {
      // Opened by hand: bring back the tab that was showing (or the list).
      if (activeRightTab) applyRightTab(activeRightTab);
      return;
    }
    if (opened || prev.surface !== storeRightSurface) followStoreSurface(storeRightSurface);
  }, [rightSidebarOpen, storeRightSurface, projectSwitching]);

  // The page picked in the browser's own strip belongs to this thread's Browser
  // tab: remember it there, or coming back would select the page the tab was
  // opened with instead of the one left showing.
  const livePreviewPageId = useStore(activePreviewTabId);
  const lastPreviewPageRef = useRef(livePreviewPageId);
  useLayoutEffect(() => {
    const changed = lastPreviewPageRef.current !== livePreviewPageId;
    lastPreviewPageRef.current = livePreviewPageId;
    if (!changed || projectSwitching || !rightSidebarOpen) return;
    const tab = activeRightTab;
    if (!tab || tab.surface !== 'preview' || tab.previewTabId === livePreviewPageId) return;
    if (!get(previewTabs).some((page) => page.id === livePreviewPageId)) return;
    setRightTabs((tabs) => tabs.map((item) => (item.id === tab.id ? { ...item, previewTabId: livePreviewPageId } : item)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePreviewPageId, projectSwitching]);

  // --- Each chat keeps its own sidebar ---------------------------------------
  // Saved while a chat is on screen, put back when it returns. A chat seen for
  // the first time starts with it closed; only at launch does it keep what the
  // project restored. Must stay after the sync effect above, so its refs are
  // settled last.
  const layoutChatRef = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (projectSwitching) return;
    // Tabs live per project, so the same chat over another project is a new view.
    const view = layoutChatId ? `${activeProjectIdValue ?? ''}:${layoutChatId}` : null;
    const launched = layoutChatRef.current === undefined;
    const arrived = layoutChatRef.current !== view;
    layoutChatRef.current = view;
    if (!layoutChatId || rightDrawerResizing) return;
    const saved = arrived
      ? loadChatLayout(layoutChatId)
        ?? (launched ? null : newChatLayout())
      : null;
    if (!saved) {
      saveChatLayout(layoutChatId, {
        open: rightSidebarOpen,
        expanded: rightExpanded,
        tab: rightSidebarTab,
        tool: rightActiveTool,
        tabs: rightTabs,
        activeTabId: activeRightTabId,
        activeFile: editorActiveFile,
      }, chatReview);
      return;
    }

    const next = resolveChatLayout(saved, sideTabsOnScreen(), get(previewTabs).map((tab) => tab.id));
    setExpandRight(next.expanded);
    const active = next.tabs.find((tab) => tab.id === next.activeTabId) ?? null;
    // Saved ids can come from an earlier run, so new tabs must count past them.
    for (const tab of next.tabs) {
      rightTabSeqRef.current = Math.max(rightTabSeqRef.current, Number(/^rtab-(\d+)$/.exec(tab.id)?.[1] ?? 0));
    }
    // Tell the effects above this is already handled, so none of them adds a
    // tab or reopens the sidebar in answer to it.
    const showPreview = next.tab === 'preview' && next.tool === null;
    rightSyncRef.current = {
      open: next.open,
      surface: showPreview
        ? 'preview'
        : next.tool ?? ((RIGHT_NAVIGATOR_TOOLS as readonly string[]).includes(next.tab) ? next.tab as RightNavigatorTool : 'files'),
    };
    rightSurfaceChosenRef.current = false;
    if (showPreview) prevPreviewDockedOpenRef.current.open = true;

    setRightTabs(next.tabs as RightSidebarTabItem[]);
    setActiveRightTabId(next.activeTabId);
    // Preview is only ever switched on here: hiding it would unload its page.
    // Widths are shared by every chat, so the stage never jumps on a switch.
    if (showPreview) useLayoutStore.setState({ previewVisible: true, previewDocked: true });
    useLayoutStore.getState().applyRightDrawerTool(next.tool);
    rightSidebarTabStore.set(next.tab);
    rightSidebarVisible.set(next.open);
    if (active?.previewTabId) selectPreviewBrowserTab(active.previewTabId);
    if (next.tabs.some((tab) => tab.surface === 'terminal')) setTerminalRoomOpen(true);
    if (next.activeFile && useEditorStore.getState().openFiles.includes(next.activeFile)) {
      useEditorStore.setState({ activeFile: next.activeFile });
    }
    chatDiffReview.set(next.open && active?.surface === 'review' ? loadChatReview(layoutChatId) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    layoutChatId, activeProjectIdValue, projectSwitching, rightDrawerResizing, rightSidebarOpen, rightSidebarTab,
    rightActiveTool, rightTabs, activeRightTabId,
    editorActiveFile, chatReview, rightExpanded,
  ]);

  // A project switch first restores the sidebar its last thread had. Show the
  // thread being opened instead, or the stage jumps again when the switch ends.
  useLayoutEffect(() => {
    if (!projectSwitching || !layoutChatId) return;
    // As above: a new chat starts closed, except at launch.
    const launched = layoutChatRef.current === undefined;
    const saved = loadChatLayout(layoutChatId) ?? (launched ? null : newChatLayout());
    if (!saved) return;
    rightSidebarVisible.set(saved.open);
    setExpandRight(saved.open && saved.expanded);
  }, [projectSwitching, layoutChatId, rightSidebarOpen]);

  type RightSurface = {
    id: RightSurfaceId;
    title: string;
    icon: React.ReactNode;
    shortcut: string;
    needsProject: boolean;
  };
  const browserIcon = <Icon><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></Icon>;
  const editorIcon = <Icon><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></Icon>;
  const terminalIcon = <Icon><rect x="2" y="3" width="20" height="18" rx="3" /><polyline points="8,9 4,12 8,15" /><line x1="12" y1="15" x2="20" y2="15" /></Icon>;
  const NAVIGATOR_SHORTCUTS: Record<RightNavigatorTool, string> = {
    files: 'F', snapshots: 'N', snippets: 'I',
  };
  const TOOL_SHORTCUTS: Record<RightTool, string> = {
    review: 'D', fleet: 'A', toolbox: 'T', http: 'H', db: 'Q', containers: 'C', env: 'E', mobile: 'M',
  };
  const PROJECT_FREE_TOOLS: readonly RightTool[] = ['toolbox', 'http', 'db', 'mobile'];
  const rightSurfaces: RightSurface[] = [
    { id: 'sidechat', title: 'Side chat', icon: <Icon><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></Icon>, shortcut: 'S', needsProject: true },
    { id: 'preview', title: 'Browser', icon: browserIcon, shortcut: 'B', needsProject: false },
    { id: 'editor', title: 'Editor', icon: editorIcon, shortcut: 'O', needsProject: true },
    { id: 'terminal', title: 'Terminal', icon: terminalIcon, shortcut: 'K', needsProject: true },
    ...rightNavigatorTools.map((tool): RightSurface => ({
      id: tool,
      title: LEFT_TOOL_META[tool].title,
      icon: LEFT_TOOL_META[tool].icon,
      shortcut: NAVIGATOR_SHORTCUTS[tool],
      needsProject: true,
    })),
    ...RIGHT_TOOLS_ALL.map((tool): RightSurface => ({
      id: tool,
      title: RIGHT_TOOL_META[tool].title,
      icon: RIGHT_TOOL_META[tool].icon,
      shortcut: TOOL_SHORTCUTS[tool],
      needsProject: !PROJECT_FREE_TOOLS.includes(tool),
    })),
  ];
  const surfaceMeta = (id: RightSurfaceId): { title: string; icon: React.ReactNode } =>
    id === 'sidechat'
      ? { title: 'Side chat', icon: <Icon><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></Icon> }
      : id === 'preview'
      ? { title: 'Browser', icon: browserIcon }
      : id === 'editor'
      ? { title: 'Editor', icon: editorIcon }
      : id === 'terminal'
      ? { title: 'Terminal', icon: terminalIcon }
      : (RIGHT_NAVIGATOR_TOOLS as readonly string[]).includes(id)
      ? LEFT_TOOL_META[id as RightNavigatorTool]
      : RIGHT_TOOL_META[id as RightTool];
  const surfaceAvailable = (surface: RightSurface) =>
    surface.id !== 'sidechat' && !isSurfaceBlockedWithoutProject(surface.id);

  function handleSurfaceKey(event: React.KeyboardEvent) {
    if (event.key === 'Escape' && surfaceMenuAnchor) {
      event.preventDefault();
      event.stopPropagation();
      setSurfaceMenuAnchor(null);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    const surface = rightSurfaces.find((s) => s.shortcut === event.key.toUpperCase());
    if (!surface || !surfaceAvailable(surface)) return;
    event.preventDefault();
    event.stopPropagation();
    openRightSurfaceTab(surface.id);
  }

  function renderSurfaceList(itemClass: string) {
    return rightSurfaces.map((surface) => {
      const inRoom = surface.id === 'preview' && layoutState.previewVisible && !layoutState.previewDocked;
      const available = surfaceAvailable(surface) && !inRoom;
      const needsProjectBlocked = !available && surface.needsProject && surface.id !== 'sidechat';
      return (
        <li key={surface.id} role="none">
          <button
            type="button"
            role="menuitem"
            className={`${itemClass}${needsProjectBlocked ? ' is-project-only' : ''}`}
            onClick={() => openRightSurfaceTab(surface.id)}
            disabled={!available}
            title={inRoom ? 'Browser is open in the main room' : available ? `${surface.title} (${surface.shortcut})` : surface.id === 'sidechat' ? `${surface.title}: type /side in an agent chat` : `${surface.title} — open a project first`}
            aria-keyshortcuts={surface.shortcut}
          >
            <span className="right-surface-icon" aria-hidden="true">{surface.icon}</span>
            <span className="right-surface-label">{surface.title}</span>
            {needsProjectBlocked ? (
              <span className="right-surface-req" aria-hidden="true">Project</span>
            ) : (
              <kbd className="right-surface-key" aria-hidden="true">{surface.shortcut}</kbd>
            )}
          </button>
        </li>
      );
    });
  }

  function renderRightSurfacePicker() {
    return (
      <div className="right-surface-picker" tabIndex={-1} ref={focusOnMount} onKeyDown={handleSurfaceKey}>
        <div className="right-surface-picker-title" id="right-surface-picker-title">Open a tool</div>
        <ul className="right-surface-list" role="menu" aria-labelledby="right-surface-picker-title">
          {renderSurfaceList('right-surface-item')}
        </ul>
      </div>
    );
  }

  // The "+" menu portals to <body>: the sidebar is a backdrop-filtered card,
  // which would otherwise become the containing block of a fixed element.
  function renderSurfaceMenu() {
    if (!surfaceMenuAnchor) return null;
    const width = 240;
    const left = Math.max(8, Math.min(surfaceMenuAnchor.left, window.innerWidth - width - 8));
    return createPortal(
      <>
        <div className="right-surface-menu-scrim" onPointerDown={() => setSurfaceMenuAnchor(null)} />
        <ul
          className="right-surface-menu"
          role="menu"
          aria-label="Open a tool"
          tabIndex={-1}
          ref={focusOnMount}
          onKeyDown={handleSurfaceKey}
          style={{ top: surfaceMenuAnchor.bottom + 4, left, width, maxHeight: window.innerHeight - surfaceMenuAnchor.bottom - 16 }}
        >
          {renderSurfaceList('right-surface-item right-surface-menu-item')}
        </ul>
      </>,
      document.body,
    );
  }

  // Panes that belong to the project rather than to one tab (Files, Git, the
  // panels) are keyed by what they are, not by the tab that happens to hold them,
  // so moving to a thread whose sidebar has the same tool reuses the live pane.
  // Terminals, side chats and reviews are tied to their own tab and keep its id.
  function rightPaneKey(tab: RightSidebarTabItem, index: number): string {
    if (tab.surface === 'preview' || tab.surface === 'terminal' || tab.surface === 'review' || tab.sidePaneId != null) return tab.id;
    let nth = 0;
    for (let i = 0; i < index; i++) if (rightTabs[i].surface === tab.surface) nth++;
    return `${tab.surface}:${nth}`;
  }

  // A tool that was open in another thread stays mounted, only hidden, so coming
  // back to it never redraws. The memory is dropped when the project changes,
  // because these panes read the active project.
  const paneMemory = paneMemoryRef.current;
  if (paneMemoryProjectRef.current !== activeProjectIdValue) {
    paneMemoryProjectRef.current = activeProjectIdValue;
    paneMemory.clear();
  }

  function renderRightPanes() {
    const current = new Set<string>();
    const panes: ReactNode[] = [];
    rightTabs.forEach((tab, index) => {
      const key = rightPaneKey(tab, index);
      const tabBound = key === tab.id;
      current.add(key);
      if (tab.surface !== 'preview' && !tabBound) paneMemory.set(key, tab);
      // Closed sidebar: project tools stay mounted (hidden) so opening it again
      // never redraws; terminals and side chats belong to their tab and wait.
      if (!rightSidebarOpen && tabBound) return;
      panes.push(renderRightTabPane(tab, key, !rightSidebarOpen));
    });
    for (const [key, tab] of paneMemory) {
      if (!current.has(key)) panes.push(renderRightTabPane(tab, key, true));
    }
    if (rightSidebarOpen && rightTabs.length === 0 && !projectSwitching) {
      panes.unshift(<Fragment key="right-surface-picker">{renderRightSurfacePicker()}</Fragment>);
    }
    return panes;
  }

  function renderRightTabPane(tab: RightSidebarTabItem, paneKey: string = tab.id, forceHidden = false) {
    // The single docked PreviewPanel serves every Browser tab; each tab
    // points it at its own preview page.
    if (tab.surface === 'preview') return null;
    const isTerminal = tab.surface === 'terminal';
    const content = tab.sidePaneId != null
      ? <SideChatPane paneId={tab.sidePaneId} />
      : isTerminal
      ? (
        <div className="terminal-room-body">
          {/* The no-project panel below draws the placeholder's shells; a second
              copy here would put two xterms on each of them. */}
          {terminalHostProjectIds.filter((pid) => !isNoProjectTerminalId(pid)).map((pid) => {
            const live = pid === activeProjectIdValue && !noProjectTerminals;
            return (
              <div
                key={pid}
                className={`terminal-project-layer${live ? '' : ' parked'}`}
                inert={!live}
              >
                <TerminalPanel
                  projectId={pid}
                  isActiveProject={live && showingTerminalTab}
                  tabbed
                  onLastClosed={live ? () => removeRightTab(tab) : undefined}
                />
              </div>
            );
          })}
          {noProjectHostIds.map((pid) => {
            const live = noProjectTerminals && pid === noProjectOwnerId;
            return (
              <div key={pid} className={`terminal-project-layer${live ? '' : ' parked'}`} inert={!live}>
                <TerminalPanel
                  projectId={pid}
                  detached
                  resolveDetachedCwd={() => noProjectTerminalFolder(activeStandaloneRecord?.id ?? null)}
                  isActiveProject={live && showingTerminalTab}
                  tabbed
                  onLastClosed={live ? () => removeRightTab(tab) : undefined}
                />
              </div>
            );
          })}
        </div>
      )
      : (RIGHT_NAVIGATOR_TOOLS as readonly string[]).includes(tab.surface)
      ? <SidebarContent key={standaloneLayerOpen ? `standalone:${activeStandaloneRecord?.id ?? ''}:${standaloneRootPath ?? ''}` : activeProjectIdValue ?? 'no-project'} tab={tab.surface as RightNavigatorTool} onOpenIssues={openIssues} noProjectChat={standaloneLayerOpen ? { root: standaloneRootPath, workspaceId: activeStandaloneRecord?.standaloneWorkspaceId ?? null } : null} />
      : tab.surface === 'review' && standaloneTurnReview && chatReview
      ? <ChatDiffReview review={chatReview} />
      : <PanelHost id={tab.surface as RightTool | 'editor'} onClose={() => closeRightTab(tab)} onOpenIssues={openIssues} />;
    return (
      <div
        key={paneKey}
        className={`right-sidebar-tab-pane${isTerminal ? ' right-sidebar-terminal-pane' : ''}`}
        hidden={forceHidden || tab.id !== activeRightTabId || projectSwitching}
      >
        {content}
      </div>
    );
  }

  function renderRightUtilityPanel() {
    if (!rightSidebarOpen && !keepBrowserLoaded) return null;
    const outOfView = botsLayerOpen || !rightSidebarOpen;
    // Parked instead of hidden: a hidden page would stop drawing under its agent.
    const parked = outOfView && keepBrowserLoaded;
    const browserParked = !showingBrowserTab && keepBrowserLoaded;
    return (
      <aside
        className={`right-utility-panel right-sidebar bento-card${rightDrawerResizing ? ' resizing' : ''}${parked ? ' is-parked' : ''}`}
        style={{ width: rightExpanded ? 'auto' : rightDrawerWidthFit }}
        hidden={(outOfView && !parked) || undefined}
        inert={outOfView || undefined}
        aria-hidden={outOfView || undefined}
        aria-label="Project tools"
      >
        {rightSidebarOpen && activeRightTab?.surface !== 'terminal' && activeRightTab?.sidePaneId == null && <PanelSnow />}
        {rightSidebarOpen && !rightExpanded && <div
          className="right-drawer-resize-handle"
          onPointerDown={startRightDrawerResize}
          onPointerMove={moveRightDrawerResize}
          onPointerUp={endRightDrawerResize}
          onPointerCancel={endRightDrawerResize}
          onLostPointerCapture={endRightDrawerResize}
          role="separator"
          aria-orientation="vertical"
        />}
        {rightSidebarOpen && <header className={`drawer-header right-sidebar-header${rightTabs.length === 0 ? ' is-picker' : ''}`}>
          <div className="right-sidebar-tabs" role="tablist" aria-label="Open surfaces">
            {rightTabs.filter((tab) => !tab.subagent && (tab.surface !== 'preview' || !layoutState.previewVisible || layoutState.previewDocked)).flatMap((tab) => {
              if (tab.surface === 'terminal') {
                // One tab per shell — Terminal 1, Terminal 2 — instead of a
                // second tab strip inside the panel.
                const shells = sidebarTerminalSessions.filter((session) => !isAgentSession(session) && !session.hidden);
                if (shells.length > 0) {
                  // A split's extra terminals live in the panel's right-edge list, not here.
                  const shellIds = shells.map((session) => session.id);
                  const tabIds = (id: number) => splitOf(terminalSplits, id, shellIds)?.ids ?? [id];
                  const closeTab = (session: (typeof shells)[number], title: string) => {
                    if (terminalTabActions.current) terminalTabActions.current.close(session.id);
                    else if (shells.length === 1) closeRightTab(tab);
                    else if (session.isRunning) setPendingTerminalClose({ room: 'terminal', count: 1, only: { id: session.id, title } });
                    else void killSession(session.id);
                  };
                  return shells.map((session, i) => ({ session, i })).filter(({ session }) => tabIds(session.id)[0] === session.id).map(({ session, i }) => {
                    const title = `Terminal ${i + 1}`;
                    const active = tab.id === activeRightTabId && sidebarActiveSessionId != null
                      && tabIds(session.id).includes(sidebarActiveSessionId);
                    return (
                      <div key={`${tab.id}-${session.id}`} className={`right-sidebar-tab${active ? ' active' : ''}`}>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className="right-sidebar-tab-btn"
                          onClick={() => {
                            hideStageToolsForRightSidebar();
                            activateRightTab(tab);
                            if (terminalTabActions.current) terminalTabActions.current.select(session.id);
                            else setActiveSession(session.id);
                          }}
                          onAuxClick={(event) => { if (event.button === 1) closeTab(session, title); }}
                          title={title}
                        >
                          <span className="right-sidebar-tab-icon" aria-hidden="true">{surfaceMeta('terminal').icon}</span>
                          <span className="right-sidebar-tab-title">{title}</span>
                        </button>
                        <button
                          type="button"
                          className="right-sidebar-tab-close"
                          onClick={() => closeTab(session, title)}
                          title={`Close ${title}`}
                          aria-label={`Close ${title}`}
                        >
                          <XIcon />
                        </button>
                      </div>
                    );
                  });
                }
              }
              const sideNumber = tab.sidePaneId == null ? 0 : rightTabs.filter((t) => t.sidePaneId != null).indexOf(tab) + 1;
              const base = surfaceMeta(tab.surface);
              const meta = tab.subagent ? { ...base, title: crossProjectSessions.find((s) => s.id === tab.sidePaneId)?.title || 'Subagent' } : sideNumber > 1 ? { ...base, title: `${base.title} ${sideNumber}` } : base;
              const active = tab.id === activeRightTabId;
              return (
                <div
                  key={tab.id}
                  className={`right-sidebar-tab${active ? ' active' : ''}`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="right-sidebar-tab-btn"
                    onClick={() => {
                      hideStageToolsForRightSidebar();
                      activateRightTab(tab);
                    }}
                    onAuxClick={(event) => { if (event.button === 1) closeRightTab(tab); }}
                    title={meta.title}
                  >
                    <span className="right-sidebar-tab-icon" aria-hidden="true">{meta.icon}</span>
                    <span className="right-sidebar-tab-title">{meta.title}</span>
                  </button>
                  <button
                    type="button"
                    className="right-sidebar-tab-close"
                    onClick={() => closeRightTab(tab)}
                    title={`Close ${meta.title}`}
                    aria-label={`Close ${meta.title}`}
                  >
                    <XIcon />
                  </button>
                </div>
              );
            })}
            {(() => {
              const subTabs = rightTabs.filter((t) => t.subagent);
              if (subTabs.length === 0) return null;
              return (
                <SubagentSidebarSwitcher
                  items={subTabs.map((t) => {
                    const session = crossProjectSessions.find((s) => s.id === t.sidePaneId);
                    const sub = t.sidePaneId != null ? findSubagentByChildSessionId(t.sidePaneId)?.subagent : null;
                    const agent = sub?.agent ?? session?.agentPreset ?? session?.agentName ?? null;
                    const fallbackTitle = sub?.assignment ? deriveSubagentTitle(sub.assignment) : '';
                    return {
                      id: t.id,
                      title: sub?.title?.trim() || session?.title || fallbackTitle || 'Subagent',
                      agent,
                      status: sub?.status,
                      active: t.id === activeRightTabId,
                      startedAt: sub?.startedAt,
                      completedAt: sub?.completedAt,
                    };
                  })}
                  onSelect={(id) => {
                    const target = subTabs.find((t) => t.id === id);
                    if (!target) return;
                    hideStageToolsForRightSidebar();
                    activateRightTab(target);
                  }}
                  onClose={(id) => {
                    const target = subTabs.find((t) => t.id === id);
                    if (target) closeRightTab(target);
                  }}
                />
              );
            })()}
          </div>
          {rightTabs.length > 0 && (
            <button
              type="button"
              className="right-sidebar-add-tab"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setSurfaceMenuAnchor((current) => (current ? null : rect));
              }}
              title="Open a tool"
              aria-label="Open a tool"
              aria-haspopup="menu"
              aria-expanded={surfaceMenuAnchor !== null}
            >
              <Icon><path d="M12 5v14M5 12h14" /></Icon>
            </button>
          )}
          <button
            type="button"
            className="drawer-close-btn right-sidebar-expand"
            title={rightExpanded ? 'Restore right sidebar' : 'Expand right sidebar'}
            aria-label={rightExpanded ? 'Restore right sidebar' : 'Expand right sidebar'}
            onClick={() => setExpandRight((value) => !value)}
          >
            <Icon>{rightExpanded
              ? (
                <>
                  <polyline points="4 14 10 14 10 20" />
                  <polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </>
              )
              : (
                <>
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </>
              )}
            </Icon>
          </button>
          <button
            className="drawer-close-btn"
            onClick={() => closeRightSidebar()}
            title="Close right sidebar"
            aria-label="Close right sidebar"
          >
            <XIcon />
          </button>
        </header>}
        {rightSidebarOpen && renderSurfaceMenu()}
        <div className="drawer-body">
          {(previewDockedOpen || keepBrowserLoaded) && (
            <div
              className={`right-sidebar-preview${browserParked ? ' is-parked' : ''}`}
              hidden={!showingBrowserTab && !browserParked}
              inert={browserParked || undefined}
            >
              <PreviewPanel />
            </div>
          )}
          {/* The tab panes stay mounted through a project switch, only hidden:
              unmounting them for the spinner meant every tool was rebuilt on the
              way back. */}
          {rightSidebarOpen && projectSwitching && (
            <div className="right-sidebar-loading-tools" role="status">
              <div className="right-sidebar-loading-spinner" />
              <span>Loading project tools…</span>
            </div>
          )}
          {renderRightPanes()}
        </div>
      </aside>
    );
  }

  function startAuxResize(event: React.MouseEvent) {
    setAuxResizing(true);
    auxResizeRef.current = { startX: event.clientX, startWidth: auxPanelWidth };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function startAuxRowResize(event: React.MouseEvent) {
    setAuxRowResizing(true);
    auxRowResizeRef.current = { startY: event.clientY, startHeight: auxEditorHeight };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
  }

  function persistLayoutPatch(patch: Partial<ReturnType<typeof useLayoutStore.getState>>) {
    useLayoutStore.setState((state) => {
      const next = { ...state, ...patch };
      if (typeof window !== 'undefined') {
        localStorage.setItem('spacron_layout', JSON.stringify(next));
      }
      return next;
    });
  }

  function rememberStageToolReturnTarget() {
    stageToolReturnTargetRef.current = captureStageToolReturnTarget(stageToolReturnTargetRef.current, {
      botsOpen: get(botsOpen),
      selectedBotId: get(selectedBotId),
      standaloneChatOpen: get(standaloneChatOpen),
      selectedStandaloneChatId: get(selectedStandaloneChatId),
      projectListChat: get(projectListChat),
      activeRoom,
    });
  }

  /**
   * Return to whatever the user was viewing before opening Tasks, Sketch, or
   * Library. If nothing was saved (or the saved chat was deleted) and closing
   * would leave the stage empty, open the project's top chat or standalone chat
   * so the empty-stage "New chat" CTA never interrupts the flow.
   */
  function restoreAfterStageToolClose(closedId: RoomId, nextRoom: RoomId | null) {
    const target = stageToolReturnTargetRef.current;
    stageToolReturnTargetRef.current = null;

    if (target?.kind === 'bots') {
      openBots(target.botId ?? undefined);
      return;
    }
    if (target?.kind === 'standalone-chat') {
      const record = target.recordId ? get(structuredSessions)[target.recordId] : null;
      if (record && !record.archived) showStandaloneStructuredChat(record.id);
      else startStandaloneStructuredChat();
      return;
    }
    if (target?.kind === 'project-list-chat') {
      const record = get(structuredSessions)[target.recordId];
      if (record?.listChat && !record.archived) {
        showProjectListChat(target.projectId, target.recordId);
        return;
      }
    }
    if (target?.kind === 'room') {
      const targetRoom = target.roomId as RoomId;
      if (targetRoom !== closedId && openRooms.includes(targetRoom) && !minimizedRooms.has(targetRoom)) {
        setFocusedRoom(targetRoom);
        return;
      }
    }

    if (currentInteractionMode === 'chat' || nextRoom !== null) return;

    if (project) {
      const fallback = topProjectListChat(project.id, project.root_path)
        ?? emptyOrNewProjectListChat(project.id, project.root_path);
      showProjectListChat(project.id, fallback.id);
    } else {
      startStandaloneStructuredChat();
    }
  }

  /**
   * Tasks, Sketch and Library take the whole stage (or cover the chat), so
   * opening any other panel puts them away. `keep` is the panel being opened.
   * Only for what the user clicks: an agent revealing a page must not close a
   * sketch they are drawing.
   */
  function hideStageTools(keep?: RoomId) {
    if (!keep || !isFullscreenRoom(keep)) stageToolReturnTargetRef.current = null;
    setChatPanelRoom((current) => (current === keep ? current : null));
    const hidden = (['tasks', 'sketch', 'library'] as const).filter(
      (id) => id !== keep && layoutState[PANEL_VISIBILITY_KEYS[id]],
    );
    if (hidden.length === 0) return;
    persistLayoutPatch({
      ...Object.fromEntries(hidden.map((id) => [PANEL_VISIBILITY_KEYS[id], false])),
      ...(hidden.some((id) => id === layoutState.activeView) ? { activeView: 'terminal' as const } : {}),
    });
    if (hidden.some((id) => id === focusedRoom)) {
      setFocusedRoom(openRooms.find((room) => !isFullscreenRoom(room) && !minimizedRooms.has(room)) ?? null);
    }
  }

  function hideStageToolsForRightSidebar() {
    const target = stageToolReturnTargetRef.current;
    const stageToolOpen = target !== null || activeChatPanel !== null ||
      (['tasks', 'sketch', 'library'] as const).some((id) => layoutState[PANEL_VISIBILITY_KEYS[id]]);
    hideStageTools();
    if (!stageToolOpen || !project || get(projectListChat)?.projectId === project.id) return;
    const saved = target?.kind === 'project-list-chat' && target.projectId === project.id
      ? get(structuredSessions)[target.recordId]
      : null;
    const chat = saved?.listChat && !saved.archived
      ? saved
      : topProjectListChat(project.id, project.root_path);
    if (chat) showProjectListChat(project.id, chat.id);
  }

  const activeOverlayTool: 'tasks' | 'sketch' | 'library' | null =
    layoutState.tasksVisible ? 'tasks'
      : layoutState.sketchVisible ? 'sketch'
        : layoutState.libraryVisible ? 'library'
          : null;

  function setToolOverlay(tool: 'tasks' | 'sketch' | 'library' | null) {
    persistLayoutPatch({
      tasksVisible: tool === 'tasks',
      sketchVisible: tool === 'sketch',
      libraryVisible: tool === 'library',
    });
  }

  function setPanelRoomOpen(id: AuxPanelId, open: boolean, opts?: { preserveReturnTarget?: boolean }) {
    if (id === 'tasks' || id === 'sketch' || id === 'library') {
      setToolOverlay(open ? id : activeOverlayTool === id ? null : activeOverlayTool);
      return;
    }
    if (id === 'editor') {
      // The editor is a right-sidebar tab, not a stage room.
      if (open) {
        hideStageToolsForRightSidebar();
        openEditorTab();
      } else {
        const tab = rightTabs.find((t) => t.surface === 'editor');
        if (tab) closeRightTab(tab);
      }
      return;
    }
    if (open) {
      if (isFullscreenRoom(id) && !opts?.preserveReturnTarget) rememberStageToolReturnTarget();
      closeBots();
      closeStandaloneChat();
    }
    // Same rule as `focusRoom`: opening a panel that takes a new Split slot
    // re-tiles the stage, so it must not go through a view transition.
    // Opening a panel while a pane is zoomed carries the zoom onto it, as
    // `focusRoom` does — otherwise Preview/Editor opened from the Tools menu
    // took a Split slot hidden behind the zoomed pane, or came up small.
    const carryZoom = open && zoomedRoom !== null && zoomedRoom !== id;
    const run = open && (carryZoom || willRetileSplit(id)) ? withStageRetile : withRoomTransition;
    run(() => {
      if (open) hideStageTools(id);
      const key = PANEL_VISIBILITY_KEYS[id];
      persistLayoutPatch({
        [key]: open,
        // This action opens a stage room. A closed sidebar Preview may retain
        // its old docking flag after the preference changes to Room.
        ...(id === 'preview' && open ? { previewDocked: false } : {}),
        activeView: open ? id : 'terminal',
        lastAuxView: id,
        editorSplitPreview: false,
      });

      setMinimizedRooms((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });

      if (open) {
        // Same Split rule as a tab click: opening a panel must not evict the
        // pane you are working in.
        if (carryZoom) setExpandedRoom(id);
        if (claimSplitSlot(id) || carryZoom) setFocusedRoom(id);
      } else {
        const nextRoom = nextVisibleRoom(id);
        if (focusedRoom === id) setFocusedRoom(nextRoom);
        if (isFullscreenRoom(id)) restoreAfterStageToolClose(id, nextRoom);
      }
    });
  }

  function openIssues() {
    openIssuesRequest.set(true);
    setPanelRoomOpen('tasks', true);
  }

  function togglePanelRoom(id: AuxPanelId) {
    if (id === 'tasks' || id === 'sketch' || id === 'library') {
      setToolOverlay(activeOverlayTool === id ? null : id);
      return;
    }
    if (id === 'editor') {
      setPanelRoomOpen('editor', !(showingEditorTab && rightSidebarOpen));
      return;
    }
    if (id === 'review') {
      toggleRightTool('review');
      return;
    }
    // The first click on a room covered by Bots or a chat overlay should reveal it.
    const leavingBots = get(botsOpen) || get(arenaOpen);
    const leavingOverlay = leavingBots || get(standaloneChatOpen) || get(projectListChat) !== null;
    const isStageTool = isFullscreenRoom(id);
    const isOpen = Boolean(layoutState[PANEL_VISIBILITY_KEYS[id]]);
    const openingStageTool = isStageTool && (
      leavingOverlay || !isOpen || activeRoom !== id
    );
    if (openingStageTool) rememberStageToolReturnTarget();
    if (leavingBots) closeBots();
    if (id !== 'preview') closeStandaloneChat();
    if (id === 'preview') {
      if (previewDockedOpen) {
        // Showing → close it; open but hidden behind another tab → show it.
        if (!leavingBots && showingDockedPreview && rightSidebarOpen) {
          // Switching Preview off would unload a page an agent works in or another chat shows.
          if (!agentPageLive && !pageInOtherLayout(get(activePreviewTabId), layoutChatId)) togglePreviewVisible();
          closeRightSidebar();
        }
        else {
          hideStageToolsForRightSidebar();
          showDockedPreview();
        }
        return;
      }
      hideStageToolsForRightSidebar();
      setPreviewDocked(true);
      return;
    }
    if ((leavingBots || (isStageTool && leavingOverlay)) && isOpen && activeRoom === id) return;
    if (isOpen && activeRoom !== id) {
      hideStageTools(id);
      focusRoom(id);
      return;
    }
    setPanelRoomOpen(id, !isOpen, { preserveReturnTarget: openingStageTool });
  }

  function nextVisibleRoom(excluding: RoomId, minimized = minimizedRooms) {
    return openRooms.find((room) => room !== excluding && !minimized.has(room)) ?? null;
  }

  /**
   * Whether bringing `id` on stage will re-tile Split — i.e. it is about to take
   * a new slot rather than just take focus. Mirrors `claimSplitSlot`'s own guard;
   * keep the two in step.
   *
   * This is the difference between a change that moves every pane's box and one
   * that moves nothing, and it decides which wrapper a caller uses. A retile must
   * skip the View Transition API (see `withStageRetile`) — that is the case where
   * a frozen bitmap of the old tiling gets stretched over the new one.
   */
  function willRetileSplit(id: RoomId): boolean {
    // Bringing a full-stage-only room on stage is the largest geometry change
    // there is — every other pane goes hidden and this one stretches over the
    // whole stage — so it takes the retile path in every mode, not just Split.
    if (isFullscreenRoom(id) && id !== forcedFullscreenRoom) return true;
    return (
      ambientLayout === 'gallery' &&
      Boolean(activeRoom) &&
      id !== activeRoom &&
      !splitRooms.includes(id)
    );
  }

  function focusRoom(id: RoomId) {
    closeBots();
    closeStandaloneChat();
    // In Split, never a view transition — for either of the two things this can
    // do there:
    //
    //   • it takes a new slot, and every existing pane shrinks to make room. A
    //     freshly spawned agent lands here, which is why opening an agent panel
    //     used to ghost — the transition painted the previous tiling over the
    //     result while the terminals were still fitted to their old boxes.
    //   • the room is already tiled, and *nothing on the stage moves at all*.
    //     Every pane is on screen either way; the only thing that changes is
    //     which pill in the rail reads "primary". Snapshotting the whole
    //     document and cross-fading it against a near-identical copy for that
    //     is what made clicking a pane's pill flash — the frosted surfaces and
    //     the live terminals do not survive the round trip cleanly, so a change
    //     the user cannot see arrives as a flash they can.
    //
    // Focus mode is the only place where this genuinely swaps what the stage
    // shows, so it is the only place that still transitions.
    const run = ambientLayout === 'gallery' ? withStageRetile : withRoomTransition;
    run(() => {
      // In Chat view these three cover the conversation; uncover it.
      if (!isFullscreenRoom(id)) {
        setChatPanelRoom(null);
        stageToolReturnTargetRef.current = null;
      }
      setMinimizedRooms((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      if (id === 'terminal') setTerminalRoomOpen(true);
      if (id === 'dev-terminal') setDevTerminalRoomOpen(true);
      // While a pane is zoomed the stage shows exactly one room, so focusing a
      // different one used to change nothing you could see: the switcher pill
      // moved, a spawning agent took a slot, the orchestrator's "show me the
      // terminal" landed — and the stage kept the pane that was already there.
      // Carry the zoom to whatever just took focus instead; the way back to the
      // grid is the restore button, not a room that silently refuses to appear.
      //
      // `zoomedRoom`, not `stageExpandedRoom`: only a zoom the user asked for is
      // carried. Tasks/Sketch are full-stage because of what they are, and
      // handing that on would make leaving Sketch for the terminal silently
      // zoom the terminal too — a mode the user never entered and would then
      // have to find their own way out of.
      if (zoomedRoom !== null && zoomedRoom !== id) setExpandedRoom(id);
      if (claimSplitSlot(id)) setFocusedRoom(id);
    });
  }

  /**
   * Split-mode guard for every "bring this room on stage" path.
   *
   * Appends the incoming room to the stage rather than swapping it for one
   * that is already there. Returns whether the caller should still take room
   * focus — `false` means the pane the user is working in kept it on purpose,
   * so their typing target doesn't jump to the room that just appeared.
   *
   * Why appending matters: Split used to hold exactly two rooms, one of which
   * (`splitRoom`) was *derived* and moved the moment the primary changed, so
   * bringing a third room on stage replaced both panes at once and the terminal
   * you were typing in vanished. With N slots nothing is displaced below the
   * cap, so that drift cannot happen. At the cap the oldest slot gives way —
   * never the active room, and never the one being worked in.
   *
   * A no-op outside Split, and for a room that is already on stage.
   */
  function claimSplitSlot(id: RoomId): boolean {
    if (ambientLayout !== 'gallery') return true;
    // A full-stage-only room takes no slot — it takes the whole stage. Letting
    // it into `splitSlots` would also evict a real pane at the cap to make room
    // for a tile that never renders.
    if (isFullscreenRoom(id)) return true;
    if (!activeRoom || id === activeRoom || splitRooms.includes(id)) return true;

    const working = lastInteractedRoomRef.current;
    setSplitSlots(() => {
      const next = [...splitRooms, id];
      if (next.length <= SPLIT_MAX_PANES) return next;
      // Full: evict the earliest slot that is neither the active room nor the
      // pane being worked in, so the incoming room always finds space.
      const victim = next.find((room) => room !== activeRoom && room !== working && room !== id);
      return victim ? next.filter((room) => room !== victim) : next.slice(0, SPLIT_MAX_PANES);
    });

    // Keep focus on the pane the user is actually in, if it's one on stage.
    return !(working && working !== id && splitRooms.includes(working));
  }

  // Bring a room on stage without disturbing what is already there — the
  // switcher's "show this too" path. Outside Split it behaves as a plain focus.
  function addRoomToSplit(id: RoomId) {
    withStageRetile(() => {
      // "Show this too" is a request to see two panes, so it takes the stage
      // out of zoom. Without this the room joined the tiling underneath a pane
      // still filling the stage, and the button read as broken.
      setExpandedRoom(null);
      setMinimizedRooms((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      if (id === 'terminal') setTerminalRoomOpen(true);
      if (id === 'dev-terminal') setDevTerminalRoomOpen(true);
      // "Show this too" cannot be honoured for a full-stage-only room — there is
      // no second pane to show it beside. It degrades to a plain focus, which
      // puts it on the stage whole.
      if (isFullscreenRoom(id)) {
        setFocusedRoom(id);
        return;
      }
      if (ambientLayout !== 'gallery') {
        setFocusedRoom(id);
        return;
      }
      if (splitRooms.includes(id)) {
        setFocusedRoom(id);
        return;
      }
      setSplitSlots(() => [...splitRooms, id].slice(0, SPLIT_MAX_PANES));
    });
  }

  /**
   * Reconcile a remembered Split arrangement with rooms opened while another
   * layout was active. Focus and Agent/Fleet views can change the active room
   * without changing `splitSlots`, so restoring the old array alone can hide a
   * live agent that was opened in the meantime.
   */
  function reconcileSplitSlots(seed: RoomId[], focused: RoomId | null = focusedRoom): RoomId[] {
    const candidates = [
      ...(focused ? [focused] : []),
      ...openRooms.filter(isAgentRoomId),
      ...seed,
      ...openRooms,
    ];
    return Array.from(new Set(candidates))
      .filter((room) => openRooms.includes(room) && !isFullscreenRoom(room))
      .slice(0, SPLIT_MAX_PANES);
  }

  // Take a room off the Split stage. It stays open and reachable — only its
  // slot goes away. Removing the active room hands focus to a remaining pane so
  // `splitRooms` doesn't just splice it straight back in at the front.
  function removeRoomFromSplit(id: RoomId) {
    if (splitRooms.length <= 1) return;
    withStageRetile(() => {
      const remaining = splitRooms.filter((room) => room !== id);
      setSplitSlots(remaining);
      if (id === activeRoom) setFocusedRoom(remaining[0] ?? null);
    });
  }

  /**
   * Dock button: gather every running agent onto the stage, and put things back
   * on the second press.
   *
   * Only the button toggles. `switchAmbientLayout('vibe')` stays one-way,
   * because the orchestrator and restored workspace layouts also send it — a
   * command meaning "show me all agents" must not mean "hide them" on the next
   * call.
   */
  function toggleFleetArrangement() {
    if (!fleetArrangementActive) {
      preFleetLayoutRef.current = {
        ambient: ambientLayout,
        slots: splitSlots,
        focused: focusedRoom,
        drawer: rightActiveTool,
      };
      switchAmbientLayout('vibe');
      return;
    }

    const prev = preFleetLayoutRef.current;
    preFleetLayoutRef.current = null;
    // Agent Fleet came up with the tiling, so it goes away with it — unless the
    // user had it open beforehand, or has since switched the drawer to another
    // tool, in which case leave their choice alone.
    if (rightActiveTool === 'fleet' && prev?.drawer !== 'fleet') {
      useLayoutStore.getState().applyRightDrawerTool(prev?.drawer ?? null);
    }
    // Restore the old arrangement, but merge in rooms opened while Agent mode
    // was active. Otherwise a newly opened agent remains live yet disappears
    // as soon as the previous Split slots are put back.
    const restoredSlots = reconcileSplitSlots(prev?.slots ?? [], prev?.focused ?? focusedRoom);
    withStageRetile(() => setSplitSlots(restoredSlots));
    if (prev && prev.ambient !== ambientLayout) {
      // Changing mode is enough on its own: switchAmbientLayout restores that
      // mode's own saved focus, which is exactly the room it was showing.
      switchAmbientLayout(prev.ambient);
    } else if (prev?.focused) {
      setFocusedRoom(prev.focused);
    }
  }

  // Dock button: tile one more of the open rooms. Cycles back to the two-pane
  // default once every room is on stage (or the cap is reached), so the button
  // always does something visible rather than dead-ending.
  function addNextRoomToSplit() {
    const next = visibleRooms.find((room) => !splitRooms.includes(room));
    if (!next || splitRooms.length >= SPLIT_MAX_PANES) {
      withStageRetile(() => setSplitSlots([]));
      return;
    }
    addRoomToSplit(next);
  }

  // Shuffle a room one slot earlier / later in the tiling order.
  function moveSplitSlot(id: RoomId, dir: -1 | 1) {
    const from = splitRooms.indexOf(id);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= splitRooms.length) return;
    withStageRetile(() => {
      const next = [...splitRooms];
      [next[from], next[to]] = [next[to], next[from]];
      setSplitSlots(next);
    });
  }

  /**
   * Split room arrangement is intentionally pointer-driven rather than HTML5
   * drag-and-drop. Tauri's WebView2 file-drop bridge disables the browser DnD
   * pipeline, while pointer capture keeps a room header draggable even when the
   * cursor crosses another pane or leaves the stage.
   */
  function findStagePane(room: RoomId): HTMLElement | null {
    const stage = roomsTableRef.current;
    if (!stage) return null;
    return Array.from(stage.querySelectorAll<HTMLElement>('.stage-pane[data-room-id]'))
      .find((pane) => pane.dataset.roomId === room) ?? null;
  }

  function beginRoomDrag(id: RoomId, event: React.PointerEvent<HTMLElement>) {
    if (
      event.button !== 0 ||
      activeChatPanel !== null ||
      ambientLayout !== 'gallery' ||
      stageExpandedRoom !== null ||
      splitRooms.length < 2 ||
      (event.target as HTMLElement).closest('.room-actions, .standalone-structured-header-actions, .thread-place-btn') ||
      // React bubbles events from a portal through its React parent, so a press
      // in a menu portaled out of the header (the "+" agent menu) lands here
      // too. Capturing it would steal the pointerup and the item's click.
      !event.currentTarget.contains(event.target as Node)
    ) {
      return;
    }

    roomDragClickGuardRef.current = false;
    roomDragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      overRoom: null,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingRoom(id);
  }

  function moveRoomDrag(event: React.PointerEvent<HTMLElement>) {
    const drag = roomDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(deltaX, deltaY) < 6) return;
    drag.moved = true;
    event.preventDefault();

    const pane = findStagePane(drag.id);
    if (pane) {
      pane.style.transform = `translate3d(${deltaX}px, ${deltaY}px, 0)`;
      pane.style.zIndex = '20';
    }

    const candidate = document.elementsFromPoint(event.clientX, event.clientY)
      .map((element) => element.closest<HTMLElement>('.stage-pane[data-room-id]'))
      .find((pane) => pane && pane.dataset.roomId !== drag.id)
      ?.dataset.roomId;
    const nextOver = candidate && candidate !== drag.id && isKnownRoomId(candidate) && splitRooms.includes(candidate)
      ? candidate
      : null;
    if (drag.overRoom !== nextOver) {
      drag.overRoom = nextOver;
      setDragOverRoom(nextOver);
    }
  }

  function endRoomDrag(event: React.PointerEvent<HTMLElement>) {
    const drag = roomDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const pane = findStagePane(drag.id);
    if (pane) {
      pane.style.transform = '';
      pane.style.zIndex = '';
    }

    if (drag.moved) {
      roomDragClickGuardRef.current = true;
      window.setTimeout(() => {
        roomDragClickGuardRef.current = false;
      }, 320);
    }

    if (drag.moved && drag.overRoom) {
      const from = splitRooms.indexOf(drag.id);
      const to = splitRooms.indexOf(drag.overRoom);
      if (from >= 0 && to >= 0 && from !== to) {
        const next = [...splitRooms];
        [next[from], next[to]] = [next[to], next[from]];
        withStageRetile(() => setSplitSlots(next));
      }
    }

    roomDragRef.current = null;
    setDraggingRoom(null);
    setDragOverRoom(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }



  function minimizeRoom(id: RoomId) {
    if (activeChatPanel === id) {
      return;
    }
    withRoomTransition(() => {
      if (expandedRoom === id) {
        setExpandedRoom(null);
      }
      const nextMinimized = new Set(minimizedRooms);
      nextMinimized.add(id);
      setMinimizedRooms(nextMinimized);
      const nextRoom = nextVisibleRoom(id, nextMinimized);
      if (focusedRoom === id) {
        setFocusedRoom(nextRoom);
      }
      if (isFullscreenRoom(id)) {
        restoreAfterStageToolClose(id, nextRoom);
      }
    });
  }

  function restoreRoom(id: RoomId) {
    if (isFullscreenRoom(id)) {
      rememberStageToolReturnTarget();
      closeBots();
      closeStandaloneChat();
    }
    withRoomTransition(() => {
      setMinimizedRooms((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      setFocusedRoom(id);
    });
  }

  // Expand a room to 100% full stage on top of the split grid.
  function focusRoomMode(id: RoomId) {
    if (id === 'terminal') setTerminalRoomOpen(true);
    if (id === 'dev-terminal') setDevTerminalRoomOpen(true);
    setStageExpansion(id);
    setFocusedRoom(id);
  }

  /**
   * The shells a terminal room owns: the room's non-agent sessions that are
   * still running. Agent sessions have rooms of their own, so closing the
   * Terminal must never touch them.
   */
  function liveShellsOf(id: 'terminal' | 'dev-terminal') {
    const list = id === 'dev-terminal' ? allDevTerminalSessions : sidebarTerminalSessions;
    return list.filter((session) => session.isRunning && !isAgentSession(session));
  }

  /**
   * Close a terminal room for real: kill the shells it owns, then hide it.
   *
   * Closing used to only hide the room and leave its shells running, which is
   * the state behind "the Projects panel says a terminal is running but nothing
   * is open" — a live process with no window onto it. An agent room has always
   * closed by killing its session (below); this makes the terminal rooms agree,
   * with a confirmation in front of it because a shell may be holding a build.
   */
  function closeTerminalRoomForReal(id: 'terminal' | 'dev-terminal') {
    for (const session of liveShellsOf(id)) void killSession(session.id);
    // The shells this project's claim was covering are gone, so the next open
    // must be allowed to make one. Without this, closing and reopening inside
    // the 5s claim window would leave both auto-openers declining and the room
    // would come up empty.
    releaseStartupShellClaim(id === 'terminal' && noProjectTerminals ? noProjectOwnerId : activeProjectIdValue);
    if (id === 'terminal') {
      setTerminalRoomOpen(false);
      const tab = rightTabs.find((t) => t.surface === 'terminal');
      if (tab) removeRightTab(tab);
      return;
    }
    withRoomTransition(() => {
      if (expandedRoom === id) setExpandedRoom(null);
      setDevTerminalRoomOpen(false);
      if (focusedRoom === id) setFocusedRoom(nextVisibleRoom(id));
    });
  }

  function closeRoom(id: RoomId) {
    if (currentInteractionMode === 'chat' && isFullscreenRoom(id) && activeChatPanel !== id) return;
    // Ask before killing live shells. Cancelling leaves the room open rather
    // than hiding it: a hidden room whose processes are still running is the
    // ghost state this whole path exists to remove.
    if (id === 'terminal' || id === 'dev-terminal') {
      const live = liveShellsOf(id);
      if (live.length > 0) {
        setPendingTerminalClose({ room: id, count: live.length });
        return;
      }
    }
    withRoomTransition(() => {
      if (expandedRoom === id) {
        setExpandedRoom(null);
      }
      if (id === 'workspace') {
        toggleSidebar();
        if (focusedRoom === id) setFocusedRoom(nextVisibleRoom(id));
        return;
      }
      if (id === 'terminal') {
        setTerminalRoomOpen(false);
        if (focusedRoom === id) setFocusedRoom(nextVisibleRoom(id));
        return;
      }
      if (id === 'dev-terminal') {
        setDevTerminalRoomOpen(false);
        if (focusedRoom === id) setFocusedRoom(nextVisibleRoom(id));
        return;
      }

      if (isAgentRoomId(id)) {
        void killSession(getAgentRoomSessionId(id));
        if (focusedRoom === id) setFocusedRoom(nextVisibleRoom(id));
        return;
      }
      setPanelRoomOpen(id, false);
    });
  }

  useEffect(() => {
    if (!activeOverlayTool) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.tasks-modal-backdrop, .image-viewer-backdrop, .image-viewer')) return;
      event.preventDefault();
      setToolOverlay(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeOverlayTool]);

  // The left-bar nav launchers now come from `leftNavDockItems` (built from
  // LEFT_DRAWER_TOOLS); the center-room launchers live in `panelItems` below.
  const tasksItem: ActivityItem = {
    id: 'tasks',
    title: 'Tasks',
    active: activeOverlayTool === 'tasks',
    onClick: () => togglePanelRoom('tasks'),
    icon: <Icon><rect x="3" y="3" width="5" height="18" rx="1" /><rect x="10" y="3" width="5" height="12" rx="1" /><rect x="17" y="3" width="5" height="8" rx="1" /></Icon>,
  };

  const panelItems: ActivityItem[] = [
    {
      id: 'editor',
      title: 'Editor',
      active: showingEditorTab,
      onClick: () => togglePanelRoom('editor'),
      icon: <Icon><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Icon>,
    },
    {
      id: 'terminal',
      title: 'Terminal',
      active: showingTerminalTab,
      onClick: () => openTerminalTab(),
      icon: <Icon><rect x="2" y="3" width="20" height="18" rx="3" /><polyline points="8,9 4,12 8,15" /><line x1="12" y1="15" x2="20" y2="15" /></Icon>,
    },
    {
      id: 'preview',
      title: 'Browser',
      active: layoutState.previewVisible,
      onClick: () => togglePanelRoom('preview'),
      icon: <Icon><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></Icon>,
    },
    {
      id: 'http',
      title: 'HTTP Client',
      active: layoutState.httpVisible,
      onClick: () => toggleHttpVisible(),
      icon: <Icon><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></Icon>,
    },
    // No 'fleet' entry: Agent Fleet is a right-drawer tool now, so its launcher
    // is generated from RIGHT_TOOLS_ALL into the Utilities group below.
    {
      id: 'db',
      title: 'Database Explorer',
      active: layoutState.dbVisible,
      onClick: () => toggleDbVisible(),
      icon: <Icon><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" /></Icon>,
    },
    {
      id: 'containers',
      title: 'Containers',
      active: layoutState.containersVisible,
      onClick: () => toggleContainersVisible(),
      icon: <Icon><path d="M4 7.5 12 3l8 4.5-8 4.5-8-4.5Z" /><path d="M4 12.5 12 17l8-4.5" /><path d="M4 17.5 12 22l8-4.5" /></Icon>,
    },
    {
      id: 'toolbox',
      title: 'Dev Toolbox',
      active: layoutState.toolboxVisible,
      onClick: () => toggleToolboxVisible(),
      icon: <Icon><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></Icon>,
    },
  ];


  // The "+" launcher's quick items, above the agent list: open the Editor,
  // or add a shell to the Terminal room. (The full Spawn Agents picker stays
  // reachable from the command palette.)
  const launcherItems: LauncherItem[] = [
    {
      id: 'editor',
      label: 'Editor',
      icon: <Icon><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Icon>,
      onSelect: () => {
        hideStageToolsForRightSidebar();
        openEditorTab();
      },
    },
    {
      id: 'terminal',
      label: 'Terminal',
      icon: <Icon><rect x="2" y="3" width="20" height="18" rx="3" /><polyline points="8,9 4,12 8,15" /><line x1="12" y1="15" x2="20" y2="15" /></Icon>,
      onSelect: () => {
        openTerminalTab(true);
      },
    },
  ];

  // Opens the in-app Sketch room. It used to load excalidraw.com in a Preview
  // browser tab through the embedding proxy; the drawing canvas is native now,
  // so it is an ordinary room launcher like every other entry in this group.
  const sketchItem: ActivityItem = {
    id: 'sketch',
    title: 'Sketch',
    active: activeOverlayTool === 'sketch',
    onClick: () => togglePanelRoom('sketch'),
    icon: <Icon><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z" /></Icon>,
  };

  // All images across listed projects, editable through an image provider, chat, or agent.
  const libraryItem: ActivityItem = {
    id: 'library',
    title: 'Library',
    active: activeOverlayTool === 'library',
    onClick: () => togglePanelRoom('library'),
    icon: <Icon><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></Icon>,
  };

  // Command-palette launchers for the left project rail.
  const leftNavDockItems: ActivityItem[] = leftDrawerTools.map((tool) => ({
    id: tool,
    title: LEFT_TOOL_META[tool].title,
    active: leftActiveTool === tool,
    onClick: () => toggleLeftTool(tool),
    icon: LEFT_TOOL_META[tool].icon,
  }));
  const rightNavigatorItems: ActivityItem[] = rightNavigatorTools.map((tool) => ({
    id: tool,
    title: LEFT_TOOL_META[tool].title,
    active: !rightDrawerOpen && rightNavigatorTool === tool,
    onClick: () => {
      closeBots();
      hideStageToolsForRightSidebar();
      selectRightNavigatorTool(tool);
    },
    icon: LEFT_TOOL_META[tool].icon,
  }));

  // Launcher entries for the right utility drawer's tools (incl. Orchestrator) —
  // the palette's Utilities group.
  const drawerToolItems: ActivityItem[] = RIGHT_TOOLS_ALL.map((tool) => ({
    id: tool,
    title: RIGHT_TOOL_META[tool].title,
    active: rightActiveTool === tool,
    onClick: () => toggleRightTool(tool),
    icon: RIGHT_TOOL_META[tool].icon,
  }));
  const drawerToolIds = new Set<string>(RIGHT_DRAWER_TOOLS);
  // The remaining launchers open center rooms; the drawer tools are pulled out
  // into their own group.
  const roomLauncherItems = panelItems.filter((item) => !drawerToolIds.has(item.id));

  // Room and utility launchers, grouped for the command palette.
  const toolMenuGroups: ToolMenuGroup[] = [
    { id: 'rooms', label: 'Rooms', items: roomLauncherItems },
    {
      id: 'utilities',
      label: 'Utilities',
      items: [...rightNavigatorItems, ...drawerToolItems],
    },
  ].filter((group) => group.items.length > 0);
  // Keep Editor, Terminal and Preview available directly from the prompt bar.
  // Preview uses the saved opening destination; utilities stay in the sidebar.
  const paletteToolGroups: ToolMenuGroup[] = [
    { id: 'projects', label: 'Projects', items: leftNavDockItems },
    { id: 'workspace-tools', label: 'Project tools', items: rightNavigatorItems },
    ...toolMenuGroups,
  ];

  // Layout actions stay as bare icons in the prompt bar: they are pressed
  // constantly while arranging panes, so a popover round-trip would cost more
  // than the chrome they take up. Adding agents lives in the "+" launcher.
  const isExpanded = stageExpandedRoom !== null;
  const inSplit = ambientLayout === 'gallery';
  const layoutActionItems: ActivityItem[] = [
    {
      id: 'split',
      title: forcedFullscreenRoom
        ? `Leave ${roomTitle(forcedFullscreenRoom)} and go back to the panes`
        : isExpanded
          ? 'Restore split grid'
          : inSplit
            ? 'Split: add a pane'
            : 'Split: tile panels',
      active: inSplit && !isExpanded,
      onClick: () => {
        // Four states, and the button has to tell them apart. It used to
        // conflate the middle two: it only ever edited `splitSlots`, and Focus
        // renders the active room alone and ignores that list entirely — so
        // pressing Split outside Split re-tiled a stage nobody was looking at
        // and the screen did not move. Entering the mode is what makes it
        // "actually go to split", and it is what the old room dock did before
        // the Tools menu replaced it.
        //
        // The full-stage-only case has to be tested FIRST, and for the same
        // "screen did not move" reason. Tasks/Sketch are expanded by derivation,
        // so `setStageExpansion(null)` cannot dismiss them — it clears
        // `expandedRoom`, which they were never in. Leaving one of these rooms
        // means focusing a room that does tile.
        if (forcedFullscreenRoom) {
          const next = visibleRooms.find(
            (room) => room !== forcedFullscreenRoom && !isFullscreenRoom(room),
          );
          if (!next) {
            showToast('No other panes open', 'info');
            return;
          }
          focusRoom(next);
        } else if (isExpanded) {
          setStageExpansion(null);
        } else if (!inSplit) {
          switchAmbientLayout('gallery');
        } else {
          addNextRoomToSplit();
        }
      },
      icon: <Icon><rect x="3" y="4" width="7.5" height="16" rx="1.3" /><rect x="13.5" y="4" width="7.5" height="16" rx="1.3" /></Icon>,
    },
    {
      id: 'fleet',
      title: fleetArrangementActive
        ? 'Untile agents and go back to your layout'
        : 'Tile all agents',
      active: fleetArrangementActive && !isExpanded,
      onClick: () => {
        if (isExpanded) setStageExpansion(null);
        toggleFleetArrangement();
      },
      icon: <Icon><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></Icon>,
    },
  ];

  // Every Tools-menu entry and layout action is also a command-palette command,
  // so the palette can launch anything the menu can. The registered actions
  // delegate through a ref that the first effect below refreshes on *every*
  // render: several of these onClicks read "is it open" from render scope, so
  // invoking a command must always run the closure the current render produced,
  // never one captured at registration time.
  const paletteBridgeRef = useRef<Record<string, () => void>>({});

  useEffect(() => {
    const bridge = paletteBridgeRef.current;
    for (const group of paletteToolGroups) {
      for (const item of group.items) bridge[`tools.${group.id}.${item.id}`] = item.onClick;
    }
    for (const item of layoutActionItems) bridge[`layout.${item.id}`] = item.onClick;
    const fakeEvent = { repeat: false } as KeyboardEvent;
    bridge['chat.new_project'] = () => { shortcutHandlerRef.current('newProjectChat', fakeEvent); };
    bridge['chat.reopen_closed'] = () => { shortcutHandlerRef.current('reopenClosedChat', fakeEvent); };
    bridge['chat.toggle_standalone'] = () => { shortcutHandlerRef.current('toggleStandaloneChat', fakeEvent); };
    bridge['chat.new_standalone'] = () => { shortcutHandlerRef.current('newStandaloneChat', fakeEvent); };
    bridge['bots.toggle'] = () => { shortcutHandlerRef.current('toggleBots', fakeEvent); };
    bridge['chat.search'] = () => { shortcutHandlerRef.current('searchChats', fakeEvent); };
    bridge['agent.spawn'] = () => { shortcutHandlerRef.current('spawnAgent', fakeEvent); };
    bridge['sidebar.right_toggle'] = () => { shortcutHandlerRef.current('toggleRightSidebar', fakeEvent); };
  });

  // Re-register only when an id, title, or category actually changes — these
  // arrays are rebuilt every render, and rewriting the store each time would
  // churn every palette subscriber.
  const paletteShortcutSignature = (shortcuts || [])
    .map((s) => `${s?.id ?? ''}:${s?.keys ?? ''}`)
    .join(',');
  const paletteSignature = [
    ...paletteToolGroups.flatMap((g) => g.items.map((i) => `${g.id}.${i.id}:${i.title}`)),
    ...layoutActionItems.map((i) => `layout.${i.id}:${i.title}`),
    paletteShortcutSignature,
  ].join('|');

  useEffect(() => {
    const shortcutOf = (actionId: string) => findShortcutKeys(shortcuts, actionId) || undefined;
    const toolShortcutById: Record<string, string | undefined> = {
      editor: shortcutOf('goToEditor'),
      terminal: shortcutOf('goToTerminal'),
      preview: shortcutOf('goToPreview'),
      tasks: shortcutOf('goToTasks'),
      sketch: shortcutOf('goToSketch'),
      library: shortcutOf('goToLibrary'),
      files: shortcutOf('goToFiles'),
      review: shortcutOf('goToReview'),
      fleet: shortcutOf('goToFleet'),
      http: shortcutOf('goToHttp'),
      db: shortcutOf('goToDb'),
      containers: shortcutOf('goToContainers'),
      toolbox: shortcutOf('goToToolbox'),
      env: shortcutOf('openEnvManager'),
      mobile: shortcutOf('goToMobile'),
    };
    for (const group of paletteToolGroups) {
      for (const item of group.items) {
        registerCommand({
          id: `tools.${group.id}.${item.id}`,
          name: item.title,
          category: group.label,
          shortcut: toolShortcutById[item.id],
          action: () => paletteBridgeRef.current[`tools.${group.id}.${item.id}`]?.(),
        });
      }
    }
    for (const item of layoutActionItems) {
      registerCommand({
        id: `layout.${item.id}`,
        name: item.title,
        category: 'Layout',
        action: () => paletteBridgeRef.current[`layout.${item.id}`]?.(),
      });
    }
    const shellCommands: { id: string; name: string; category: string; shortcut?: string }[] = [
      { id: 'chat.new_project', name: 'New Project Chat', category: 'Chats & Bots', shortcut: shortcutOf('newProjectChat') },
      { id: 'chat.reopen_closed', name: 'Reopen Closed Chat', category: 'Chats & Bots', shortcut: shortcutOf('reopenClosedChat') },
      { id: 'chat.toggle_standalone', name: 'Toggle Standalone Chat', category: 'Chats & Bots', shortcut: shortcutOf('toggleStandaloneChat') },
      { id: 'chat.new_standalone', name: 'New Standalone Chat', category: 'Chats & Bots', shortcut: shortcutOf('newStandaloneChat') },
      { id: 'bots.toggle', name: 'Toggle Bots', category: 'Chats & Bots', shortcut: shortcutOf('toggleBots') },
      { id: 'chat.search', name: 'Search Projects & Chats', category: 'View', shortcut: shortcutOf('searchChats') },
      { id: 'agent.spawn', name: 'New Terminal Agent', category: 'Agents', shortcut: shortcutOf('spawnAgent') },
      { id: 'sidebar.right_toggle', name: 'Toggle Right Sidebar', category: 'View', shortcut: shortcutOf('toggleRightSidebar') },
    ];
    for (const cmd of shellCommands) {
      registerCommand({
        id: cmd.id,
        name: cmd.name,
        category: cmd.category,
        shortcut: cmd.shortcut,
        action: () => paletteBridgeRef.current[cmd.id]?.(),
      });
    }
    // Settings sections deep-link straight into their tab; no bridge needed —
    // openSettings is a pure store call.
    const settingsSections: { tab: SettingsTab; name: string }[] = [
      { tab: 'general', name: 'Settings: General' },
      { tab: 'appearance', name: 'Settings: Appearance' },
      { tab: 'browser', name: 'Settings: Browser' },
      { tab: 'models', name: 'Settings: AI Providers' },
      { tab: 'environments', name: 'Settings: Environments & access' },
      { tab: 'voice', name: 'Settings: Voice' },
      { tab: 'terminal', name: 'Settings: Terminal' },
      { tab: 'agents', name: 'Settings: Agents' },
      { tab: 'stats', name: 'Settings: Usage' },
      { tab: 'shortcuts', name: 'Settings: Shortcuts' },
      { tab: 'about', name: 'Settings: About' },
    ];
    for (const section of settingsSections) {
      registerCommand({
        id: `settings.${section.tab}`,
        name: section.name,
        category: 'Settings',
        action: () => openSettings(section.tab),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteSignature]);

  function renderAuxPanes() {
    if (visiblePanels.length === 3) {
      return (
        <>
          <div className="aux-pane split-pane-third" style={{ height: '33.3%', minHeight: '10%' }}>
            <PanelHost id={visiblePanels[0].id} onClose={() => closeRoom(visiblePanels[0].id)} />
          </div>
          <div className="aux-separator-line" />
          <div className="aux-pane split-pane-third" style={{ height: '33.3%', minHeight: '10%' }}>
            <PanelHost id={visiblePanels[1].id} onClose={() => closeRoom(visiblePanels[1].id)} />
          </div>
          <div className="aux-separator-line" />
          <div className="aux-pane split-pane-third" style={{ height: '33.4%', minHeight: '10%' }}>
            <PanelHost id={visiblePanels[2].id} onClose={() => closeRoom(visiblePanels[2].id)} />
          </div>
        </>
      );
    }

    if (visiblePanels.length === 2) {
      return (
        <>
          <div className="aux-pane split-pane-top" style={{ height: `${auxEditorHeight}%`, minHeight: '10%' }}>
            <PanelHost id={visiblePanels[0].id} onClose={() => closeRoom(visiblePanels[0].id)} />
          </div>
          <div
            className={`aux-row-resize-handle${auxRowResizing ? ' resizing' : ''}`}
            onMouseDown={startAuxRowResize}
            role="separator"
            aria-label="Resize panels"
          />
          <div className="aux-pane split-pane-bottom" style={{ height: `${100 - auxEditorHeight}%`, minHeight: '10%' }}>
            <PanelHost id={visiblePanels[1].id} onClose={() => closeRoom(visiblePanels[1].id)} />
          </div>
        </>
      );
    }

    if (visiblePanels.length === 1) {
      return (
        <div className="aux-pane full-pane">
          <PanelHost id={visiblePanels[0].id} onClose={() => closeRoom(visiblePanels[0].id)} />
        </div>
      );
    }

    return null;
  }

  // Falls back to the cross-project list so a background project's agent pane —
  // mounted but hidden — still resolves its title and preset instead of
  // rendering as a nameless "Agent".
  function getAgentSessionForRoom(id: AgentRoomId) {
    const sessionId = getAgentRoomSessionId(id);
    return (
      allTerminalSessions.find((session) => session.id === sessionId)
      ?? crossProjectSessions.find((session) => session.id === sessionId)
      ?? null
    );
  }

  function roomTitle(id: RoomId) {
    if (isAgentRoomId(id)) {
      const session = getAgentSessionForRoom(id);
      if (!session) return 'Agent';
      // Disambiguate against the session's OWN project's siblings.
      const siblings = allTerminalSessions.some((entry) => entry.id === session.id)
        ? allTerminalSessions
        : crossProjectSessions.filter((entry) => entry.projectId === session.projectId);
      return getSessionPromptTargetLabel(session, siblings);
    }
    if (id === 'dev-terminal') return 'Terminal';
    // The DeepSeek room reads like an agent room: its assistant name here,
    // the product in `roomKind` above it.
    if (id === 'deepseek' && project?.root_path) {
      return deepSeekAgentName(
        deepSeekPanelRoot(deepSeekPlacementState, project.id, project.root_path),
        allTerminalSessions.map((entry) => entry.agentName ?? '').filter(Boolean),
      );
    }
    if (id === 'workspace') {
      const tab = layoutState.sidebarTab;
      if (tab === 'git') return 'Changes';
      if (tab === 'files') return 'Explorer';
      if (tab === 'search') return 'Search';
      if (tab === 'snapshots') return 'Snapshots';
      if (tab === 'history') return 'History';
      if (tab === 'snippets') return 'Snippets';

      return 'Explorer';
    }
    return ROOM_TITLES[id];
  }

  function roomKind(id: RoomId) {
    if (isAgentRoomId(id)) {
      // The product ("Claude Code", "Codex"), not the raw launch command.
      const session = getAgentSessionForRoom(id);
      return getAgentDisplayName(session?.agentPreset) ?? 'agent';
    }
    if (id === 'terminal' || id === 'dev-terminal') return 'terminal';
    if (id === 'workspace') return layoutState.sidebarTab;
    if (id === 'deepseek') return 'DeepSeek Harness';
    return undefined;
  }

  function roomIcon(id: RoomId) {
    if (isAgentRoomId(id)) {
      // Each agent room shows its CLI's real logo (Claude, Codex, Cursor, …)
      // instead of a generic robot — matched by the session's launch command,
      // with a web-fetched or letter fallback for unknown agents.
      const session = getAgentSessionForRoom(id);
      return <AgentBrandMark command={session?.agentPreset ?? null} name={roomTitle(id)} />;
    }
    switch (id) {
      case 'workspace':
        return <Icon><path d="M3 7a2 2 0 0 1 2-2h3.586a2 2 0 0 1 1.414.586L11.414 7H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></Icon>;
      case 'terminal':
      case 'dev-terminal':
        return <Icon><rect x="2" y="3" width="20" height="18" rx="3" /><polyline points="8,9 4,12 8,15" /><line x1="12" y1="15" x2="20" y2="15" /></Icon>;
      case 'editor':
        return <Icon><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Icon>;
      case 'preview':
        return <Icon><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></Icon>;
      case 'review':
        return <Icon><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M11 18H8a2 2 0 0 1-2-2V9" /></Icon>;
      case 'http':
        return <Icon><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></Icon>;
      case 'tasks':
        return <Icon><rect x="3" y="3" width="5" height="18" rx="1" /><rect x="10" y="3" width="5" height="12" rx="1" /><rect x="17" y="3" width="5" height="8" rx="1" /></Icon>;
      case 'db':
        return <Icon><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" /></Icon>;
      case 'containers':
        return <Icon><path d="M4 7.5 12 3l8 4.5-8 4.5-8-4.5Z" /><path d="M4 12.5 12 17l8-4.5" /><path d="M4 17.5 12 22l8-4.5" /></Icon>;
      case 'sketch':
        return <Icon><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z" /></Icon>;
      case 'library':
        return <Icon><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></Icon>;
    case 'toolbox':
      return <Icon><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></Icon>;
    case 'fleet':
      return <Icon><path d="M14 2H6.5A1.5 1.5 0 0 0 5 3.5v17A1.5 1.5 0 0 0 6.5 22h11a1.5 1.5 0 0 0 1.5-1.5V7Z" /><path d="M14 2v5h5" /><path d="M12 11.5v4" /><path d="M10 13.5h4" /><path d="M10 18.5h4" /></Icon>;
    case 'mobile':
      return <Icon><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M10.5 18.5h3" /></Icon>;
    case 'env':
      return <Icon><path d="M12 2 4 6v6c0 5 3.4 8.3 8 10 4.6-1.7 8-5 8-10V6l-8-4z" /><path d="M9.5 12.2l1.8 1.8 3.4-3.6" /></Icon>;
    case 'deepseek':
      return <AgentBrandMark command="dsh" name="DeepSeek Harness" />;
    default:
      return null;
    }
  }

  // Stable per-session callbacks so a memoized TerminalPane can skip re-renders
  // when the shell re-renders for an unrelated reason. One memoized factory per
  // action — the sessionId is captured, so each pane gets a stable identity.
  const onActivateSession = useCallback(
    (sessionId: number) => () => setActiveSession(sessionId),
    [],
  );
  const onCloseSession = useCallback(
    (sessionId: number) => () => {
      void killSession(sessionId);
    },
    [],
  );
  const onFocusRoom = useCallback((id: RoomId) => () => focusRoom(id), []);

  function renderRoomContent(id: RoomId) {
    if (id === 'workspace') return <SidebarContent tab={layoutState.sidebarTab} onOpenIssues={openIssues} />;
    if (isAgentRoomId(id)) {
      const sessionId = getAgentRoomSessionId(id);
      // Cross-project lookup: a background project's agent stays mounted here
      // (hidden), and resolving only against the active project's sessions would
      // swap its TerminalPane for this placeholder — unmounting the xterm, which
      // is exactly what we keep the pane around to avoid.
      const session = getAgentSessionForRoom(id);
      if (!session) {
        return <div className="agent-panel-empty">Agent session closed</div>;
      }
      return (
        <div className="agent-terminal-room">
          <AgentPanelImages sessionId={sessionId} />
          <TerminalPane
            sessionId={sessionId}
            paneIndex={terminalPaneAssignments.indexOf(sessionId)}
            isActive={currentActiveSessionId === sessionId}
            embedded
            onActivate={onActivateSession(sessionId)}
            onClose={onCloseSession(sessionId)}
            onMaximize={onFocusRoom(id)}
          />
          <AgentRoomFooter sessionId={sessionId} />
        </div>
      );
    }
    if (id === 'terminal') {
      // The terminal room is the user's personal terminal only. Agents never
      // surface here — each runs in its own `agent:N` room (reachable from the
      // room dock / stack), keeping this grid free of agent panes and churn.
      //
      // One panel per OPEN PROJECT, with the inactive ones parked (hidden, but
      // mounted and laid out at full size). A single panel would have to re-map
      // its cells to the incoming project's sessions on every switch, which
      // unmounts each pane's xterm and rebuilds it from replayed scrollback.
      // Parked panels are display-only — see `isActiveProject` in TerminalPanel.
      return (
        <div className="terminal-room-body">
          {terminalHostProjectIds.length > 0 ? (
            terminalHostProjectIds.map((pid) => (
              <div
                key={pid}
                className={`terminal-project-layer${pid === activeProjectIdValue ? '' : ' parked'}`}
                inert={pid !== activeProjectIdValue}
              >
                {/* A room kept mounted only for OTHER projects' shells parks the
                    active project's panel too, so a closed room never auto-opens
                    a shell. */}
                <TerminalPanel
                  projectId={pid}
                  isActiveProject={pid === activeProjectIdValue && terminalRoomOpen}
                  onLastClosed={pid === activeProjectIdValue ? () => setTerminalRoomOpen(false) : undefined}
                />
              </div>
            ))
          ) : (
            <div className="terminal-project-layer">
              <TerminalPanel />
            </div>
          )}
        </div>
      );
    }
    if (id === 'dev-terminal') {
      return (
        <div className="terminal-room-body dev-terminal">
          {terminalHostProjectIds.length > 0 ? (
            terminalHostProjectIds.map((pid) => (
              <div
                key={pid}
                className={`terminal-project-layer${pid === activeProjectIdValue ? '' : ' parked'}`}
                inert={pid !== activeProjectIdValue}
              >
                <TerminalPanel
                  devMode={true}
                  projectId={pid}
                  isActiveProject={pid === activeProjectIdValue && devTerminalRoomOpen}
                />
              </div>
            ))
          ) : (
            <div className="terminal-project-layer">
              <TerminalPanel devMode={true} />
            </div>
          )}
        </div>
      );
    }
    return <PanelHost id={id} onClose={() => closeRoom(id)} />;
  }

  // Rendered as a plain function call (not <RoomFrame/>), so its identity never
  // changes between AppShell re-renders. Defining it as a component and using it
  // as a JSX element remounts the whole room subtree — including the xterm
  // terminal — on every store-driven re-render, which caused the click flicker
  // and terminal churn.
  //
  // `carded` marks a pane that is currently shrunk into a Focus rail card. It is
  // the same live panel, so it must keep rendering — but it stops being reachable:
  // `inert` keeps tab focus (and the terminal's hidden textarea, which would
  // otherwise swallow keystrokes aimed at the stage) out of a 200px-tall card.
  // The overlay button that opens the room is a SIBLING of this section, so it
  // stays clickable.
  function renderRoomFrame(id: RoomId, featured = false, onStage = true) {
    const title = roomTitle(id);
    const isThisExpanded = stageExpandedRoom === id || activeChatPanel === id;
    // Tasks and Sketch have no grid to restore to, so they get no zoom control
    // at all — a restore button that put the room back exactly where it already
    // was would read as broken. Minimize and Close still get you out.
    const isThisForcedFullscreen = forcedFullscreenRoom === id || activeChatPanel === id;
    // Agent rooms carry their CLI's real logo to the left of the title.
    const agentSession = isAgentRoomId(id) ? getAgentSessionForRoom(id) : null;
    // The same active-work light belongs to every place terminal work can run,
    // not only agent rooms. Agent sessions have their own rooms and are excluded
    // from the personal/dev terminal rooms just as renderRoomContent excludes
    // them, so each executing session lights exactly the room that owns it.
    const isWorking =
      agentSession?.isExecuting ||
      ((id === 'terminal' || id === 'dev-terminal') &&
        (id === 'dev-terminal' ? allDevTerminalSessions : allTerminalSessions).some(
          (session) => session.isRunning && !isAgentSession(session) && session.isExecuting,
        ));
    // Every other room gets its own glyph in that same slot — the one the dock,
    // the Split switcher and the minimized stack already use for it, so a room
    // is the same mark wherever you meet it. `roomIcon` returns null for an id
    // it has no glyph for, and the header falls back to text-only for those.
    const roomGlyph = agentSession ? null : roomIcon(id);
    return (
      <section
        key={id}
        className={`room-panel bento-card${agentSession ? ' agent-room-panel' : ''}${featured ? ' featured active-glow' : ''}${
          isWorking ? ' is-working' : ''
        }${draggingRoom === id ? ' room-dragging' : ''}`}
        data-room-id={id}
        style={{ viewTransitionName: `spacron-room-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}` } as React.CSSProperties}
        // Capture phase, and a ref rather than state: this fires on every click
        // and focus inside a pane (xterm included), so it must not re-render the
        // room subtree — remounting a live TerminalPane is the bug documented in
        // `.spacron/memory/terminal-pane-lifetime.md`.
        onMouseDownCapture={() => { lastInteractedRoomRef.current = id; }}
        onFocusCapture={() => { lastInteractedRoomRef.current = id; }}
        onPointerEnter={() => hoveredStageRoom.set(id)}
        onPointerLeave={() => hoveredStageRoom.update((current) => current === id ? null : current)}
      >
        {agentSession ? (
          <AgentRoomHeader
            session={agentSession}
            fallbackTitle={title}
            showBackToChat={activeChatPanel === id}
            onBackToChat={() => setChatPanelRoom(null)}
            onFocus={() => {
              if (roomDragClickGuardRef.current) {
                roomDragClickGuardRef.current = false;
                return;
              }
              if (activeChatPanel !== id) focusRoom(id);
            }}
            launcherItems={launcherItems}
            isExpanded={isThisExpanded}
            isForcedFullscreen={isThisForcedFullscreen}
            onToggleExpand={() => setStageExpansion(isThisExpanded ? null : id)}
            onClose={() => closeRoom(id)}
            onPointerDown={(event) => beginRoomDrag(id, event)}
            onPointerMove={moveRoomDrag}
            onPointerUp={endRoomDrag}
            onPointerCancel={endRoomDrag}
          />
        ) : (
        <header
          className="room-header"
          onPointerDown={(event) => beginRoomDrag(id, event)}
          onPointerMove={moveRoomDrag}
          onPointerUp={endRoomDrag}
          onPointerCancel={endRoomDrag}
        >
          {activeChatPanel === id && (
            <button
              type="button"
              className="room-action chat-panel-back"
              onClick={() => setChatPanelRoom(null)}
              title="Back to chat"
              aria-label="Back to chat"
            >
              <Icon><path d="m12 19-7-7 7-7" /><path d="M5 12h14" /></Icon>
            </button>
          )}
          <button
            className={`room-title${roomGlyph ? ' has-brand' : ''}`}
            onClick={() => {
              if (roomDragClickGuardRef.current) {
                roomDragClickGuardRef.current = false;
                return;
              }
              if (activeChatPanel !== id) focusRoom(id);
            }}
            title={
              isThisExpanded
                ? `${title} (expanded)`
                : `Make ${title} the primary pane`
            }
          >
            {roomGlyph && (
              <span className="room-title-brand room-title-glyph" aria-hidden="true">
                {roomGlyph}
              </span>
            )}
            {roomKind(id) && <span className="room-kind">{roomKind(id)}</span>}
            <span className="room-name">{title}</span>
          </button>
          <div className="room-actions">
            {/* DeepSeek Harness is an agent too, but its room is a web panel
                with no agent session behind it. */}
            {(id === 'deepseek' || id === 'terminal' || id === 'dev-terminal') && (
              <AgentQuickAdd
                className="room-action"
                title="New terminal agent"
                items={launcherItems}
              />
            )}
            {isThisForcedFullscreen ? null : isThisExpanded ? (
              <button
                className="room-action"
                onClick={() => setStageExpansion(null)}
                title={`Restore ${title} to the split grid`}
                aria-label={`Restore ${title} to the split grid`}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="4 14 10 14 10 20" />
                  <polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
            ) : (
              <button
                className="room-action"
                onClick={() => setStageExpansion(id)}
                title={`Expand ${title} to the full stage`}
                aria-label={`Expand ${title} to the full stage`}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
            )}
            <button className="room-action danger" onClick={() => closeRoom(id)} title="Close" aria-label={`Close ${title}`}>
              <XIcon />
            </button>
          </div>
        </header>
        )}
        <div className="room-content">{renderRoomContent(id)}</div>
        {onStage && !agentSession && id !== 'terminal' && id !== 'dev-terminal' && <PanelSnow />}
      </section>
    );
  }

  const handleMinimizedWheel = useCallback((e: WheelEvent) => {
    const target = e.currentTarget as HTMLElement | null;
    if (!target) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && target.scrollWidth > target.clientWidth) {
      e.preventDefault();
      target.scrollLeft += e.deltaY;
    }
  }, []);

  const minimizedStackRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.addEventListener('wheel', handleMinimizedWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleMinimizedWheel);
  }, [handleMinimizedWheel]);

  function renderMinimizedRooms() {
    const parkedTools = Object.entries(minimizedDevTools);
    if ((!showLayoutControls || minimizedRooms.size === 0) && parkedTools.length === 0) return null;
    const orderedMinimized = showLayoutControls ? [
      ...roomOrder.filter((room) => minimizedRooms.has(room)),
      ...Array.from(minimizedRooms).filter((room) => !roomOrder.includes(room)),
    ] : [];
    // A chip is just its icon; the name shows only where two would look alike
    // (two agents of the same CLI, or both terminals).
    const iconKey = (room: RoomId) => {
      if (isAgentRoomId(room)) return `agent:${getAgentSessionForRoom(room)?.agentPreset ?? ''}`;
      return room === 'dev-terminal' ? 'terminal' : room;
    };
    const shared = new Set(orderedMinimized.map(iconKey).filter((key, i, keys) => keys.indexOf(key) !== i));
    return (
      <div ref={minimizedStackRef} className="minimized-room-stack" role="group" aria-label="Minimized panels">
        {orderedMinimized.map((room) => (
          <button
            key={room}
            className="minimized-room"
            onClick={() => restoreRoom(room)}
            title={`Restore ${roomTitle(room)}`}
            aria-label={`Restore ${roomTitle(room)}`}
          >
            <span className="minimized-room-icon" aria-hidden="true">{roomIcon(room)}</span>
            {shared.has(iconKey(room)) && <span className="minimized-room-label">{roomTitle(room)}</span>}
          </button>
        ))}
        {parkedTools.map(([tabId, title]) => {
          const label = title ? `Restore Developer Tools for ${title}` : 'Restore Developer Tools';
          return (
            <button
              key={`devtools:${tabId}`}
              type="button"
              className="minimized-room"
              title={label}
              aria-label={label}
              onClick={() => {
                void getElectronBridge()?.browser.toggleDevTools(tabId).catch(() =>
                  showToast('Could not restore Developer Tools', 'error'),
                );
              }}
            >
              <span className="minimized-room-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" />
                </svg>
              </span>
              <span className="minimized-room-label">Developer Tools</span>
            </button>
          );
        })}
      </div>
    );
  }

  function finishLayoutSwitch() {
    if (layoutSwitchTimerRef.current !== null) {
      window.clearTimeout(layoutSwitchTimerRef.current);
      layoutSwitchTimerRef.current = null;
    }
    setLayoutSwitching(false);
    // The immediate switch signal already sends the PTY repaint kick. Keep
    // this trailing backstop refit-only so a 360 ms settle pass cannot make a
    // second visible SIGWINCH/flicker in a live agent TUI.
    notifyPanesResized();
  }

  /**
   * Put the stage back the way a project left it — mode, Split tiling and focus
   * in one go. Driven by `restoreProjectState` when you switch projects.
   *
   * Ordering is the whole reason this is one function rather than three calls.
   * `switchAmbientLayout` re-applies the target mode's own remembered focus on
   * the way in, so setting focus first would simply be overwritten (the same
   * trap `focusRoomMode` works around). Seed that per-mode entry first, then let
   * the switch consume it.
   */
  function restoreRoomArrangement(
    mode: AmbientLayout,
    slots: RoomId[],
    focused: RoomId | null,
    expanded: RoomId | null = null,
    presets?: Record<number, string>,
    minimized: RoomId[] = [],
    savedRoomOrder: RoomId[] = [],
    devTerminalOpen = false,
  ) {
    // Collapse to the two modes that actually exist, mirroring the rule inside
    // `switchAmbientLayout`. Seeding `perLayoutState` under a name it will not
    // read back (`development`, or `vibe`, which re-tiles with the whole fleet
    // and would discard the arrangement we were handed) loses the focus.
    const target: AmbientLayout = mode === 'gallery' || mode === 'vibe' ? 'gallery' : 'focus';

    perLayoutState.current[target] = {
      focused,
      minimized: new Set(minimized),
    };
    // Kept even when landing in Focus: it is this project's Split arrangement,
    // and it should still be there when they switch back to Split.
    setSplitSlots(slots);
    if (presets) {
      const validated: Record<number, SplitPresetId> = {};
      for (const [k, v] of Object.entries(presets)) {
        const count = Number(k);
        if (!isNaN(count)) {
          validated[count] = resolvePreset(v, count);
        }
      }
      setSplitPresets(validated);
    }
    setMinimizedRooms(new Set(minimized));
    setRoomOrder(savedRoomOrder.length > 0 ? savedRoomOrder : ['workspace', 'terminal']);
    setDevTerminalRoomOpen(devTerminalOpen);
    setFocusedRoom(focused);
    // Only when the mode is really changing — `switchAmbientLayout` early-returns
    // on an unchanged one, which would leave the two setters above as the whole
    // restore. That is exactly right in that case.
    if (target !== ambientLayout) switchAmbientLayout(target);
    // AFTER the switch, never before: a mode change drops whatever pane was
    // zoomed (see the note there), and this project's saved zoom is the one
    // thing in the arrangement that must survive it.
    setExpandedRoom(expanded);
  }

  function switchAmbientLayout(requested: AmbientLayout) {
    // One-window shell: only `focus` (the single terminal/agent screen) and
    // `gallery` (the Split view) are real modes. Any request for
    // development/preview collapses to focus. The right-drawer tools no longer
    // request a layout at all — the drawer is a side panel that works in every
    // layout, so opening Toolbox/HTTP/DB/Containers/Env can't pull you out of
    // Split. `gallery` is only ever requested by an explicit user action (the
    // Split toggle / cycle shortcut), so entering it always stays intentional.
    //
    // `vibe` (Fleet) is no longer a mode. Its only differences from Split were
    // that membership was automatic and the grid wrapped — Split now does both,
    // so Fleet resolves to "Split, tiled with every running agent". It stays
    // accepted here because persisted workspace layouts and orchestrator
    // `ambient` commands still send it.
    const fleetRequested = requested === 'vibe';
    const nextLayout: AmbientLayout = requested === 'gallery' || fleetRequested ? 'gallery' : 'focus';

    // Agents to tile for a Fleet request. Read from `openRooms` (not
    // `visibleRooms`) and un-minimized below: asking for every agent means every
    // agent, including ones minimized earlier.
    const fleetAgents = fleetRequested
      ? openRooms.filter(isAgentRoomId).slice(0, SPLIT_MAX_PANES)
      : [];
    if (fleetRequested && fleetAgents.length === 0) {
      showToast('No agents running', 'info');
      return;
    }
    // A Fleet request re-tiles the stage even when already in Split, so it must
    // not early-return on an unchanged mode the way a plain toggle does.
    if (nextLayout === ambientLayout && !fleetRequested) return;

    // A zoomed pane belongs to the arrangement it was zoomed out of. Leaving it
    // set across a mode change is what stranded the shell in the state this
    // whole path exists to avoid: Focus pinned to a room that was no longer
    // active, and coming back to Split landing full-screen on a pane instead of
    // the grid the user left. A Fleet re-tile clears it for the same reason —
    // it is a brand new arrangement, and it has panes to show.
    setExpandedRoom(null);

    // Save current mode's state before switching
    perLayoutState.current[ambientLayout] = { focused: focusedRoom, minimized: minimizedRooms };

    // Fleet keeps the terminal session open behind it so returning to the
    // workspace lands you back on a live terminal.
    if (fleetRequested) {
      setTerminalRoomOpen(true);
      // Agent Fleet rides along on the right, so the tiled agents and the state
      // of what each one changed are on screen at the same time.
      // `applyRightDrawerTool`, not `setRightDrawerTool`: the drawer must not
      // steal `activeView` from the agent this switch is about to focus.
      useLayoutStore.getState().applyRightDrawerTool('fleet');
    }

    // Restore target mode's own minimize/focus state (independent per layout)
    const saved = perLayoutState.current[nextLayout];
    if (fleetAgents.length > 0) {
      const minimized = new Set(saved.minimized);
      fleetAgents.forEach((room) => minimized.delete(room));
      setMinimizedRooms(minimized);
      setFocusedRoom(fleetAgents[0]);
      setSplitSlots(fleetAgents);
    } else {
      setFocusedRoom(saved.focused);
      setMinimizedRooms(saved.minimized);
      if (nextLayout === 'gallery') {
        // Focus/agent mode can change the active room without touching the
        // Split arrangement. Reconcile here so returning to Split never loses
        // a panel that was opened while the user was focused on another one.
        // Agents get priority because they are the live rooms the agent view
        // is expected to carry across; the existing slot order remains the
        // stable order for everything else.
        setSplitSlots(reconcileSplitSlots(splitSlots, saved.focused));
      }
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (layoutSwitchTimerRef.current !== null) window.clearTimeout(layoutSwitchTimerRef.current);

    // Animate the switch by letting the new (live) DOM settle in via the
    // `.layout-switching` CSS pass, NOT the View Transition API. View
    // transitions froze a bitmap of the previous layout; when a second switch
    // landed while one was mid-flight, that frozen snapshot of the old panels
    // stayed ghosting on screen. The settle pass only ever touches elements that
    // are actually in the new layout, so nothing from the former mode can linger.
    // Defer the flushSync update to a microtask if we are currently rendering to
    // avoid React lifecycle flushSync warnings.
    queueMicrotask(() => {
      flushSync(() => {
        setLayoutSwitching(!prefersReducedMotion);
        setAmbientLayout(nextLayout);
      });

      // Refit and repaint the terminals NOW, not when the settle window closes.
      // This is what "residue of the panels" actually was, and it is not a CSS
      // problem: the panes snap to their new geometry on this frame (grid track
      // counts change, so nothing about the box is interpolable — see the note
      // on `.rooms-table`'s transition in AppShell.css), but each xterm only
      // re-measures via its debounced ResizeObserver and only flushes its glyph
      // atlas on `pane-resize-end`. That event used to fire solely from
      // `finishLayoutSwitch`, 360 ms later, so for ~400 ms every pane painted
      // stale, wrongly-sized pixels from the PREVIOUS layout into its new box —
      // literal leftovers of the old panels. Worse, the debounced fit landed
      // first and, per the atlas note in TerminalPane's `onResizeEnd`, re-rendered
      // straight from the stale atlas, so the garbling was actively redrawn.
      //
      // `notifyPanesResized` already double-rAFs, so this measures after the
      // browser has laid the new grid out. Safe to run during the entrance: only
      // `opacity` animates, never geometry, so the box read here is final.
      notifyPanesResized(true);

      if (prefersReducedMotion) {
        setLayoutSwitching(false);
        return;
      }

      // Still fired again at the end of the settle window — that pass catches
      // anything that resolved late (a scrollbar appearing, fonts, a pane the
      // first fit raced). It is now a backstop, not the only fit.
      layoutSwitchTimerRef.current = window.setTimeout(finishLayoutSwitch, 360);
    });
  }

  function renderAmbientLayout() {
    const isSplit = ambientLayout === 'gallery';
    const isExpanded = activeChatPanel !== null || stageExpandedRoom !== null;

    // The dev terminal room also stays mounted (hidden, off the stage) while
    // another project still has a live shell in it: the room is per project, and
    // unmounting it because the project you switched TO has it closed would
    // dispose every other project's parked xterm with it. The normal terminal
    // must NOT: it lives in the right sidebar, and a hidden copy here would put a
    // second xterm, at another size, on every shell.
    const persistentStageRooms: RoomId[] = [
      ...(['terminal', 'dev-terminal', 'preview', 'sketch', 'deepseek'] as RoomId[]).filter((room) =>
        openRooms.includes(room) || activeChatPanel === room ||
        (room === 'dev-terminal' && backgroundShellProjects.dev.length > 0),
      ),
      ...Array.from(new Set([...openRooms.filter(isAgentRoomId), ...mountedAgentRoomIds])).sort(
        (a, b) => getAgentRoomSessionId(a) - getAgentRoomSessionId(b),
      ),
    ];

    const stageRooms: RoomId[] = activeChatPanel
      ? [activeChatPanel]
      : stageExpandedRoom
      ? [stageExpandedRoom]
      : isSplit
        ? splitRooms
        : activeRoom
          ? [activeRoom]
          : [];
    const stageRoomSet = new Set(stageRooms);
    const nonPersistentStageRooms = stageRooms.filter(
      (room) => !isPersistentRoomId(room),
    );

    // Agent startup belongs to the active project. A workspace can exist as a
    // collection before it has a project, and that view must remain blank.
    const emptyStageMessage = stageRooms.length === 0 && project && !projectSwitching ? 'No open panes' : null;
    const stageIsVacant = stageRooms.length === 0;

    const activePreset = resolvePreset(splitPresets[stageRooms.length], stageRooms.length);
    const { className: stagePresetClass, style: stagePresetStyle } =
      !isExpanded && isSplit
        ? getSplitStageStyle(activePreset, stageRooms.length)
        : { className: '', style: undefined };
    // A Browser tiled beside one other room opens at a roomy ~880px (capped to
    // 62% on small windows) instead of an equal split, so pages render at a
    // usable width every time.
    if (activePreset === '2-cols' && stagePresetStyle && stageRooms.length === 2) {
      const browserIndex = stageRooms.indexOf('preview');
      if (browserIndex !== -1) {
        const browserCol = 'min(880px, 62%)';
        stagePresetStyle.gridTemplateColumns =
          browserIndex === 1 ? `minmax(0, 1fr) ${browserCol}` : `${browserCol} minmax(0, 1fr)`;
      }
    }

    const stageModifier = isExpanded
      ? ' stage-expanded'
      : isSplit
        ? ` ${stagePresetClass}`
        : '';

    function stagePaneProps(room: RoomId) {
      const hidden = !stageRoomSet.has(room);
      const index = stageRooms.indexOf(room);
      const paneStyle =
        !hidden && !isExpanded && isSplit
          ? getSplitPaneStyle(activePreset, index, stageRooms.length)
          : undefined;
      return {
        className: `stage-pane${hidden ? ' stage-hidden' : ''}${draggingRoom === room ? ' room-dragging' : ''}${dragOverRoom === room ? ' room-drag-over' : ''}`,
        style: hidden ? undefined : paneStyle,
      };
    }

    return (
      <>
        <div
          className={`focused-room stage-layers${stageModifier}${stageExpansionMotion ? ` stage-${stageExpansionMotion}` : ''}${stageIsVacant ? ' empty-stage' : ''}`}
          style={!isExpanded && isSplit ? stagePresetStyle : undefined}
          aria-label={emptyStageMessage ?? undefined}
        >
          {projectVeiled && (
            <div className="project-switch-status" role="status">
              {switchingPhase ?? 'Opening project…'}
            </div>
          )}
          {/* Nothing on the stage: the app opens a chat by itself (the
              standalone chat, or a chat in the project); once it is closed,
              this offers a new one. */}
          {stageIsVacant && !projectVeiled && (
            <div className="stage-empty-cta">
              <EmptyStage project={project ? { id: project.id, name: project.name, root_path: project.root_path } : null} />
            </div>
          )}
          {persistentStageRooms.map((room) => {
            const { className, style } = stagePaneProps(room);
            return (
              <div key={room} className={className} style={style} data-room-id={room}>
                {renderRoomFrame(room, true, !className.includes('stage-hidden'))}
              </div>
            );
          })}
          {nonPersistentStageRooms.map((room) => {
            const { className, style } = stagePaneProps(room);
            return (
              <div key={room} className={className} style={style} data-room-id={room}>
                {renderRoomFrame(room, true, !className.includes('stage-hidden'))}
              </div>
            );
          })}
        </div>
      </>
    );
  }

  return (
    <div className={`app-shell${isChristmasSeason ? ' christmas-season' : ''}`}>
      <TitleBar />
      <MobilePanelFloatingHostLazy />

      <div className="zoom-wrapper">
        {/* The workspace stays MOUNTED whenever one is open — the Home screen
            below layers over it rather than replacing it. Unmounting this
            subtree disposes every xterm, so a trip home would kill each
            terminal's view and force a reattach-by-replay on return (which is
            what broke running agents' rendering). `home-hidden` hides it with
            visibility, never display, so the panes keep their measured size and
            are instantly correct when Home closes. */}
        {/* Keep every workspace pane mounted and measured while Settings covers
            it; inert prevents focus and interaction with the hidden workspace. */}
        <div className="zoom-content" inert={isSettingsOpen} aria-hidden={isSettingsOpen || undefined}>
        <div className={`workspace-layer${currentInteractionMode === 'chat' ? ' interaction-chat' : ''}`}>
            <div
              className={`app-body rooms-workspace${resizing ? ' resizing' : ''}`}
              style={{
                '--left-nav-space': `${leftDrawerOpen ? leftPanelWidthFit : 0}px`,
                '--right-drawer-space': `${
                  rightSidebarOpen && !botsLayerOpen ? rightDrawerWidthFit : 0
                }px`,
              } as React.CSSProperties}
            >
              {resizing && <div className={`resize-overlay${auxRowResizing ? ' row-resize' : ''}`} />}

              <div className={`rooms-content-horizontal${rightExpanded ? ' right-expanded' : ''}`}>
                {renderLeftUtilityPanel()}

                <main ref={roomsTableRef} className={`rooms-table ambient-${ambientLayout}${layoutSwitching ? ' layout-switching' : ''}${projectVeiled ? ' project-veiled' : projectVeil === 'reveal' ? ' project-revealing' : ''}${currentInteractionMode === 'chat' ? ' interaction-chat' : ''}${activeChatPanel ? ' chat-tool-open' : ''}${
                  (ambientLayout === 'preview' && visibleRooms.filter((room) => room === 'terminal' || isAgentRoomId(room)).length === 0) ||
                  (ambientLayout === 'development' && visibleRooms.filter((room) => room === 'dev-terminal' || isAgentRoomId(room)).length === 0)
                    ? ` ${ambientLayout}-solo`
                    : ''
                }`} inert={rightExpanded || undefined} aria-label="Spacron ambient layout">
                  <div className={`cli-mode-layer${botsLayerOpen || standaloneLayerOpen ? ' layer-covered' : ''}`} inert={botsLayerOpen || standaloneLayerOpen || (currentInteractionMode === 'chat' && !activeChatPanel)} aria-hidden={botsLayerOpen || standaloneLayerOpen || (currentInteractionMode === 'chat' && !activeChatPanel) || undefined}>
                    {renderAmbientLayout()}
                  </div>
                  {currentInteractionMode === 'chat' && (
                    <div className={`chat-mode-layer${botsLayerOpen || standaloneLayerOpen ? ' layer-covered' : ''}`} inert={botsLayerOpen || standaloneLayerOpen || Boolean(activeChatPanel)} aria-hidden={botsLayerOpen || standaloneLayerOpen || Boolean(activeChatPanel) || undefined}>
                      <ChatModePanel />
                    </div>
                  )}
                  {/* Bots live outside every project, so they cover the
                      workspace rather than a room; rooms stay mounted. */}
                  <Activity mode={showingArena ? 'visible' : 'hidden'}>
                    <div className="bots-layer">
                      <ArenaPanel key={draftId} projectId={project?.id} rootPath={project?.root_path} />
                    </div>
                  </Activity>
                  {showingBots && (
                    <div
                      className={`bots-layer${botBrowserVisible ? ' with-bot-browser' : ''}`}
                      style={
                        botBrowserVisible
                          ? ({ '--bot-browser-width': `${$botBrowserWidth}px` } as React.CSSProperties)
                          : undefined
                      }
                    >
                      <BotsPanel />
                    </div>
                  )}
                  {/* Dedicated Bot Browser side pane: stays mounted while bot tabs exist
                      so switching projects never unmounts a running bot's webview or
                      disturbs any project's own Browser room or tabs. */}
                  {botBrowserMounted && <BotBrowserPane visible={botBrowserVisible} />}
                  {standaloneLayerOpen && !activeTerminalThreadLive && (
                    <div className="standalone-chat-layer">
                      <StandaloneChatPanel />
                    </div>
                  )}
                  {/* A project list chat uses the same layer, in its project's folder. */}
                  {projectListChatOpen && !standaloneLayerOpen && !botsLayerOpen && !activeTerminalThreadLive && (
                    <div className="standalone-chat-layer project-list-chat-layer">
                      <ProjectListChatPanel />
                    </div>
                  )}
                  {/* Persistent live Terminal Threads: stay mounted (parked) across
                      thread, project, Bots, and Arena switches so xterm never resets. */}
                  <TerminalThreadHost activeRecordId={activeTerminalThreadId} />
                </main>

                {renderRightUtilityPanel()}
                <HolidaySnow driftOnly />
              </div>

              {activeOverlayTool && (() => {
                const overlayMeta =
                  activeOverlayTool === 'tasks'
                    ? { title: 'Tasks', icon: tasksItem.icon }
                    : activeOverlayTool === 'sketch'
                      ? { title: 'Sketch', icon: sketchItem.icon }
                      : { title: 'Library', icon: libraryItem.icon };
                return (
                  <div
                    className="tasks-overlay-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-label={overlayMeta.title}
                    onPointerDown={(event) => {
                      if (event.target === event.currentTarget) {
                        setToolOverlay(null);
                      }
                    }}
                  >
                    <div className="tasks-overlay-panel">
                      <PanelSnow />
                      <header className="tasks-overlay-header">
                        <div className="tasks-overlay-title">
                          <span className="tasks-overlay-icon" aria-hidden="true">
                            {overlayMeta.icon}
                          </span>
                          <span>{overlayMeta.title}</span>
                        </div>
                        <button
                          type="button"
                          className="tasks-overlay-close"
                          onClick={() => setToolOverlay(null)}
                          title={`Close ${overlayMeta.title} (Esc)`}
                          aria-label={`Close ${overlayMeta.title}`}
                        >
                          <XIcon />
                        </button>
                      </header>
                      <div className="tasks-overlay-body">
                        {activeOverlayTool === 'tasks' ? (
                          <TasksPanel />
                        ) : activeOverlayTool === 'sketch' ? (
                          <Suspense fallback={null}>
                            <SketchPanel onClose={() => setToolOverlay(null)} />
                          </Suspense>
                        ) : (
                          <Suspense fallback={null}>
                            <LibraryPanel />
                          </Suspense>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* The title bar also restores minimized Developer Tools windows. */}
              {(showLayoutControls || Object.keys(minimizedDevTools).length > 0) && titleBarSlots.parked &&
                createPortal(renderMinimizedRooms(), titleBarSlots.parked)}

              {titleBarSlots.voice && createPortal(<FloatingPromptBar />, titleBarSlots.voice)}
            </div>
          </div>
        </div>

        {/* Rendered conditionally, never mounted-and-null: `useModalFocus` inside
            it pins the app-wide modal count for as long as it is mounted. */}
        <CreateWorktreeDialog />
        {pendingTerminalClose && (
          <ConfirmDialog
            title={
              pendingTerminalClose.count === 1
                ? 'A shell is still running'
                : `${pendingTerminalClose.count} shells are still running`
            }
            body={pendingTerminalClose.only
              ? `Closing ${pendingTerminalClose.only.title} ends it and anything it is running. Your other terminals are not affected.`
              : <>
                Closing the {pendingTerminalClose.room === 'dev-terminal' ? 'Dev Terminal' : 'Terminal'}{' '}
                ends {pendingTerminalClose.count === 1 ? 'it' : 'them'} and anything{' '}
                {pendingTerminalClose.count === 1 ? 'it is' : 'they are'} running. Agent panes are not
                affected.
              </>
            }
            confirmLabel="Close and end"
            cancelLabel="Keep open"
            danger
            onConfirm={() => {
              const { room: target, only } = pendingTerminalClose;
              setPendingTerminalClose(null);
              if (only) void killSession(only.id);
              else closeTerminalRoomForReal(target);
            }}
            onCancel={() => setPendingTerminalClose(null)}
          />
        )}

      </div>
    </div>
  );
}
