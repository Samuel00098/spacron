import { useEffect, useState } from 'react';
import ChatMergeButton from '$lib/components/workspace/ChatMergeButton';
import ChatWorkspaceRow from '$lib/components/workspace/ChatWorkspaceRow';
import NewThreadWorkspaceBar from '$lib/components/workspace/NewThreadWorkspaceBar';
import { TerminalThreadRelaunch } from '$lib/components/workspace/TerminalThreadHost';
import { createThreadWorktree } from '$lib/services/thread-worktree';
import { showToast } from '$lib/stores/notification';
import LongChatWarning from '$lib/components/terminal/LongChatWarning';
import TerminalChatView from '$lib/components/terminal/TerminalChatView';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { useStore } from '$lib/react/useStore';
import { chatShowWorkspace } from '$lib/stores/chatViewSettings';
import { projects } from '$lib/stores/workspace';
import { closeProjectListChat, projectListChat } from '$lib/stores/chatNavigation';
import ThreadTitle from './ThreadTitle';
import { clearStructuredChatUnread, commandForStructuredAgent, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { structuredAccessFor } from '$lib/services/structured-chat/defaults';
import {
  findPaneForRecord,
  moveEmptyStructuredRecord,
  structuredSessions,
  updateStandaloneStructuredRecord,
  useStructuredSessionRecord,
} from '$lib/services/structured-chat/session-store';
import {
  busyChatsInFolder,
  ensureStandaloneRecordStarted,
  hydrateStandaloneVirtualPane,
  sendStandaloneStructuredMessage,
  switchStandaloneStructuredAgent,
  virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import {
  switchThreadToTerminal,
  useTerminalThreadSessionId,
} from '$lib/services/structured-chat/terminal-threads';
import './StandaloneChats.css';
import './ProjectListChats.css';

/**
 * A project list chat over the workspace: the standalone chat runtime (virtual
 * pane, no terminal, agent picker) running in the project's own folder.
 */
export default function ProjectListChatPanel() {
  const open = useStore(projectListChat);
  const allSessions = useStore(structuredSessions);
  const allProjects = useStore(projects);
  const showWorkspace = useStore(chatShowWorkspace);
  const record = open ? allSessions[open.recordId] ?? null : null;
  const activeId = record?.listChat ? record.id : null;
  const isTerminal = record?.view === 'terminal';
  const liveTerminalId = useTerminalThreadSessionId(activeId);
  const virtualPaneId = activeId ? virtualPaneForStandaloneRecord(activeId) : null;
  const liveRecord = useStructuredSessionRecord(virtualPaneId ?? 0);
  // New worktree mode (like T3 Code): the checkout is made on the first send.
  const [newWorktree, setNewWorktree] = useState(false);
  const [preparing, setPreparing] = useState(false);
  useEffect(() => { setNewWorktree(false); }, [activeId]);

  // The chat was deleted or archived elsewhere: nothing left to show.
  // Another chat of the project opens in its place.
  function leaveChat() {
    if (!open) return;
    const root = allProjects.get(open.projectId)?.root_path ?? record?.cwd ?? '';
    void openNextProjectChat(open.projectId, open.recordId, root).catch(() => closeProjectListChat());
  }

  useEffect(() => {
    if (open && (!record || !record.listChat || record.archived)) leaveChat();
  }, [open, record]);

  useEffect(() => {
    if (!activeId || isTerminal) return;
    void hydrateStandaloneVirtualPane(activeId);
    void ensureStandaloneRecordStarted(activeId).catch(() => {
      // The chat shows provider failures, and sending a prompt retries startup.
    });
  }, [activeId, isTerminal, record?.provider]);

  // Seeing the chat reads its new reply; one that arrives while it is open never marks it.
  const unreadMap = useStore(structuredChatUnread);
  const unreadHere = virtualPaneId !== null && Boolean(unreadMap[virtualPaneId]);
  useEffect(() => {
    if (unreadHere && virtualPaneId !== null) clearStructuredChatUnread(virtualPaneId);
  }, [unreadHere, virtualPaneId]);

  if (!record || !activeId || virtualPaneId === null) return null;

  const project = record.projectId ? allProjects.get(record.projectId) ?? null : null;
  const projectName = project?.name?.trim()
    || record.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop()
    || record.cwd;

  // Live Terminal Threads are hosted persistently by <TerminalThreadHost> in AppShell.
  if (isTerminal) {
    if (liveTerminalId !== null) return null;
    return <TerminalThreadRelaunch record={record} projectName={projectName} onClose={leaveChat} />;
  }

  const boundPane = findPaneForRecord(record.id);
  const isLive = boundPane !== null
    && (liveRecord?.lifecycle === 'ready' || liveRecord?.lifecycle === 'working');
  const preset = record.preset ?? commandForStructuredAgent(record.provider);
  const title = record.title?.trim() || 'New thread';
  const sharing = busyChatsInFolder(record.id, allSessions);
  const sharingNames = sharing.map((other) => `“${other.title?.trim() || 'New thread'}”`).join(', ');

  async function openInTerminal(command?: string, model?: string | null, effort?: string | null) {
    let cwd = record!.cwd;
    if (newWorktree && project) {
      setPreparing(true);
      try {
        const created = await createThreadWorktree({ projectId: project.id, threadId: record!.id, title: record!.title });
        await moveEmptyStructuredRecord(record!.id, created.path);
        cwd = created.path;
        setNewWorktree(false);
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error), 'error');
        return;
      } finally {
        setPreparing(false);
      }
    }
    await switchThreadToTerminal(record!.id, { command, model, effort, cwd });
  }

  return (
    <section className="chat-mode-panel standalone-structured-panel project-list-chat-panel" aria-label={`Chat: ${title}`}>
      <div className="standalone-structured-header project-list-chat-header">
        <div className="project-list-chat-heading" title={record.cwd}>
          <ThreadTitle recordId={record.id} title={title} />
          <span className="project-list-chat-sep" aria-hidden="true">/</span>
          <span className="project-list-chat-folder">{projectName}</span>
        </div>
        <div className="standalone-structured-header-actions">
          {project && (
            <ChatMergeButton
              key={record.id}
              projectId={project.id}
              projectRoot={project.root_path}
              cwd={record.cwd}
              busy={liveRecord?.lifecycle === 'working' || sharing.length > 0}
            />
          )}
          <button
            type="button"
            className="terminal-thread-header-btn icon-only"
            aria-label="Open in terminal"
            title={`Open ${getAgentDisplayName(preset) ?? preset} in terminal`}
            disabled={liveRecord?.lifecycle === 'working' || preparing}
            onClick={() => void openInTerminal()}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
            </svg>
          </button>
          <button
            type="button"
            className="standalone-structured-close-btn"
            aria-label="Close chat"
            title="Close chat"
            onClick={leaveChat}
          >
            ×
          </button>
        </div>
      </div>
      {sharing.length > 0 && (
        <div className="project-list-chat-warning" role="status">
          {sharingNames} {sharing.length === 1 ? 'is' : 'are'} also working in this folder. Changes from
          both chats can overwrite each other; start a chat in its own worktree to keep them apart.
        </div>
      )}
      <LongChatWarning
        key={`warning:${record.id}`}
        sessionId={virtualPaneId}
        agentName={getAgentDisplayName(preset) ?? preset}
        preset={preset}
        structuredAgent={record.provider}
        chatActive
        placement="standalone"
        recordId={record.id}
      />
      <TerminalChatView
        key={record.id}
        sessionId={virtualPaneId}
        agentPreset={preset}
        cwd={record.cwd}
        isRunning={isLive}
        structuredAgent={record.provider}
        agentPicker
        hideContextLine
        lazyStart={!isLive}
        pendingModel={record.model}
        pendingEffort={record.effort}
        pendingAccess={record.access ?? structuredAccessFor(preset)}
        onPickAccess={(access) => updateStandaloneStructuredRecord(record.id, { access })}
        onSwitchAgent={(agent, model, effort) => switchStandaloneStructuredAgent(record.id, agent, { model, effort })}
        onSelectTerminalAgent={(command, model, effort) => openInTerminal(command, model, effort)}
        savedThreadId={record.id}
        newThreadBar={project ? (
          <NewThreadWorkspaceBar
            selectedPath={record.cwd}
            project={project}
            newWorktree={newWorktree}
            onNewWorktreeChange={setNewWorktree}
            preparing={preparing}
            onSelectPath={(path) => {
              void moveEmptyStructuredRecord(record.id, path ?? project.root_path)
                .then((moved) => { if (moved) return ensureStandaloneRecordStarted(record.id); return undefined; })
                .catch(() => {});
            }}
          />
        ) : undefined}
        threadBar={showWorkspace && project ? (
          <ChatWorkspaceRow
            projectId={project.id}
            projectRoot={project.root_path}
            cwd={record.cwd}
            busy={liveRecord?.lifecycle === 'working'}
          />
        ) : undefined}
        onLazySend={async (text, images) => {
          if (newWorktree && project) {
            setPreparing(true);
            try {
              const created = await createThreadWorktree({ projectId: project.id, threadId: record.id, title: record.title });
              await moveEmptyStructuredRecord(record.id, created.path);
              setNewWorktree(false);
            } catch (error) {
              showToast(error instanceof Error ? error.message : String(error), 'error');
              throw error;
            } finally {
              setPreparing(false);
            }
          }
          await sendStandaloneStructuredMessage(record.id, text, images);
        }}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)}
      />
    </section>
  );
}
