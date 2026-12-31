import type { PointerEventHandler } from 'react';
import { useStore } from '$lib/react/useStore';
import { projects } from '$lib/stores/workspace';
import {
  allProjectSessions,
  getAgentDisplayName,
  setActiveSession,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import { chatShowWorkspace } from '$lib/stores/chatViewSettings';
import {
  canShowTerminalChat,
  setTerminalChatView,
  useTerminalChatView,
} from '$lib/services/terminal-chat';
import {
  canContinueInChat,
  continueInChat,
  continueInTerminal,
} from '$lib/services/structured-chat/switch';
import { useStructuredChatPane } from '$lib/services/structured-chat/panes';
import { useStructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import AgentQuickAdd, { type LauncherItem } from '$lib/components/shared/AgentQuickAdd';
import ChatMergeButton from '$lib/components/workspace/ChatMergeButton';
import ChatWorkspaceRow from '$lib/components/workspace/ChatWorkspaceRow';
import ThreadPlace from '$lib/components/workspace/ThreadPlace';
import ThreadTitle from '$lib/components/workspace/ThreadTitle';

function TerminalGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
    </svg>
  );
}

function ChatGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 12.5a7.5 7.5 0 0 1-11 6.6L4 20.5l1.4-4.6A7.5 7.5 0 1 1 20 12.5z" />
    </svg>
  );
}

function folderNameFromPath(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || path;
}

function useAgentRoomChatState(sessionId: number, agentPreset: string | null | undefined) {
  const structuredChat = useStructuredChatPane(sessionId);
  const chatViewOn = useTerminalChatView(sessionId);
  const chatCapable = canShowTerminalChat(agentPreset) || canContinueInChat(agentPreset) || Boolean(structuredChat);
  const showChat = !structuredChat && canShowTerminalChat(agentPreset) && chatViewOn && Boolean(agentPreset);
  const chatActive = showChat || Boolean(structuredChat);
  return { structuredChat, chatCapable, chatActive };
}

export interface AgentRoomHeaderProps {
  session: TerminalSessionInfo;
  fallbackTitle: string;
  showBackToChat?: boolean;
  onBackToChat?: () => void;
  onFocus?: () => void;
  launcherItems: LauncherItem[];
  isExpanded: boolean;
  isForcedFullscreen: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
  onPointerDown?: PointerEventHandler<HTMLElement>;
  onPointerMove?: PointerEventHandler<HTMLElement>;
  onPointerUp?: PointerEventHandler<HTMLElement>;
  onPointerCancel?: PointerEventHandler<HTMLElement>;
}

/**
 * Unified thread-style header for agent panes on the stage, matching
 * `TerminalThreadHost` and `ProjectListChatPanel` instead of the legacy
 * triple-header stack (`room-header` + `AgentWorktreeBadge` + `pane-titlebar`).
 */
export function AgentRoomHeader({
  session,
  fallbackTitle,
  showBackToChat = false,
  onBackToChat,
  onFocus,
  launcherItems,
  isExpanded,
  isForcedFullscreen,
  onToggleExpand,
  onClose,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: AgentRoomHeaderProps) {
  const allProjects = useStore(projects);
  const record = useStructuredSessionRecord(session.id);
  const { structuredChat, chatCapable, chatActive } = useAgentRoomChatState(session.id, session.agentPreset);

  const ownerProject = session.projectId ? allProjects.get(session.projectId) ?? null : null;
  const cwd = record?.cwd ?? session.worktree?.path ?? session.cwd ?? ownerProject?.root_path ?? '';
  const folderLabel = ownerProject?.name?.trim() || (cwd ? folderNameFromPath(cwd) : 'Workspace');
  const agentDisplayName = getAgentDisplayName(session.agentPreset) ?? session.agentPreset ?? 'Agent';
  const title = record?.title?.trim() || fallbackTitle.trim() || agentDisplayName;

  function switchToTerminal() {
    setActiveSession(session.id);
    if (structuredChat) void continueInTerminal(session.id);
    else setTerminalChatView(session.id, false);
  }

  function switchToChat() {
    setActiveSession(session.id);
    if (structuredChat) return;
    void continueInChat(session.id).then((handled) => {
      if (!handled) setTerminalChatView(session.id, true);
    });
  }

  return (
    <header
      className="standalone-structured-header project-list-chat-header agent-room-header"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={(event) => {
        if ((event.target as HTMLElement | null)?.closest('button, a, input, [role="menu"]')) return;
        onFocus?.();
      }}
    >
      <div className="project-list-chat-heading terminal-thread-heading" title={cwd || title}>
        {showBackToChat && onBackToChat && (
          <button
            type="button"
            className="terminal-thread-header-btn icon-only"
            onClick={onBackToChat}
            title="Back to chat"
            aria-label="Back to chat"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m12 19-7-7 7-7" />
              <path d="M5 12h14" />
            </svg>
          </button>
        )}
        <ThreadPlace name={folderLabel} projectId={ownerProject?.id ?? null} />
        <ThreadTitle title={title} />
        {!chatActive && (
          <span className="terminal-thread-pill" title={`Running ${agentDisplayName} in terminal`}>
            <TerminalGlyph />
            <span>Terminal</span>
          </span>
        )}
      </div>

      <div className="standalone-structured-header-actions">
        {ownerProject && cwd && (
          <ChatMergeButton
            key={`${session.id}:${cwd}`}
            projectId={ownerProject.id}
            projectRoot={ownerProject.root_path}
            cwd={cwd}
            busy={Boolean(session.isExecuting)}
          />
        )}
        {chatCapable && (
          chatActive ? (
            <button
              type="button"
              className="terminal-thread-header-btn icon-only"
              aria-label="Open in terminal"
              title={`Open ${agentDisplayName} in terminal`}
              onClick={switchToTerminal}
            >
              <TerminalGlyph />
            </button>
          ) : (
            <button
              type="button"
              className="terminal-thread-header-btn"
              title={`Switch ${agentDisplayName} to Chat view`}
              onClick={switchToChat}
            >
              <ChatGlyph />
              <span>Chat</span>
            </button>
          )
        )}
        <AgentQuickAdd
          className="terminal-thread-header-btn icon-only"
          title="New terminal agent"
          items={launcherItems}
          launchFrom={session.worktree?.path ?? session.cwd ?? null}
        />
        {!isForcedFullscreen && (
          <button
            type="button"
            className="terminal-thread-header-btn icon-only"
            onClick={onToggleExpand}
            title={isExpanded ? `Restore ${title} to the split grid` : `Expand ${title} to the full stage`}
            aria-label={isExpanded ? `Restore ${title} to the split grid` : `Expand ${title} to the full stage`}
          >
            {isExpanded ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>
        )}
        <button
          type="button"
          className="standalone-structured-close-btn"
          aria-label={`Close ${title}`}
          title="Close"
          onClick={onClose}
        >
          ×
        </button>
      </div>
    </header>
  );
}

/**
 * Workspace footer shown under raw terminal-view agent rooms (matching
 * `TerminalThreadHost`). In chat view `TerminalChatView` renders its own
 * workspace row below the composer.
 */
export function AgentRoomFooter({ sessionId }: { sessionId: number }) {
  const everySession = useStore(allProjectSessions);
  const allProjects = useStore(projects);
  const showWorkspace = useStore(chatShowWorkspace);
  const session = everySession.find((s) => s.id === sessionId) ?? null;
  const record = useStructuredSessionRecord(sessionId);
  const { chatActive } = useAgentRoomChatState(sessionId, session?.agentPreset);

  if (chatActive || !showWorkspace || !session?.projectId) return null;
  const ownerProject = allProjects.get(session.projectId) ?? null;
  if (!ownerProject) return null;
  const cwd = record?.cwd ?? session.worktree?.path ?? session.cwd ?? ownerProject.root_path;

  return (
    <div className="terminal-thread-footer">
      <ChatWorkspaceRow
        projectId={ownerProject.id}
        projectRoot={ownerProject.root_path}
        cwd={cwd}
        busy={Boolean(session.isExecuting)}
      />
    </div>
  );
}
