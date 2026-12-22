import { useEffect } from 'react';
import LongChatWarning from '$lib/components/terminal/LongChatWarning';
import TerminalChatView from '$lib/components/terminal/TerminalChatView';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { useStore } from '$lib/react/useStore';
import { projects } from '$lib/stores/workspace';
import { closeProjectListChat, projectListChat } from '$lib/stores/chatNavigation';
import { clearStructuredChatUnread, commandForStructuredAgent, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { structuredAccessFor } from '$lib/services/structured-chat/defaults';
import {
  findPaneForRecord,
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
  const record = open ? allSessions[open.recordId] ?? null : null;
  const activeId = record?.listChat ? record.id : null;
  const virtualPaneId = activeId ? virtualPaneForStandaloneRecord(activeId) : null;
  const liveRecord = useStructuredSessionRecord(virtualPaneId ?? 0);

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
    if (!activeId) return;
    void hydrateStandaloneVirtualPane(activeId);
    void ensureStandaloneRecordStarted(activeId).catch(() => {
      // The chat shows provider failures, and sending a prompt retries startup.
    });
  }, [activeId, record?.provider]);

  // Seeing the chat reads its new reply; one that arrives while it is open never marks it.
  const unreadMap = useStore(structuredChatUnread);
  const unreadHere = virtualPaneId !== null && Boolean(unreadMap[virtualPaneId]);
  useEffect(() => {
    if (unreadHere && virtualPaneId !== null) clearStructuredChatUnread(virtualPaneId);
  }, [unreadHere, virtualPaneId]);

  if (!record || !activeId || virtualPaneId === null) return null;

  const boundPane = findPaneForRecord(record.id);
  const isLive = boundPane !== null
    && (liveRecord?.lifecycle === 'ready' || liveRecord?.lifecycle === 'working');
  const preset = record.preset ?? commandForStructuredAgent(record.provider);
  const title = record.title?.trim() || 'New thread';
  const project = record.projectId ? allProjects.get(record.projectId) ?? null : null;
  const projectName = project?.name?.trim()
    || record.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop()
    || record.cwd;
  const sharing = busyChatsInFolder(record.id, allSessions);
  const sharingNames = sharing.map((other) => `“${other.title?.trim() || 'New thread'}”`).join(', ');

  return (
    <section className="chat-mode-panel standalone-structured-panel project-list-chat-panel" aria-label={`Chat: ${title}`}>
      <div className="standalone-structured-header project-list-chat-header">
        <div className="project-list-chat-heading" title={record.cwd}>
          <span className="project-list-chat-title">{title}</span>
          <span className="project-list-chat-sep" aria-hidden="true">/</span>
          <span className="project-list-chat-folder">{projectName}</span>
        </div>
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
        savedThreadId={record.id}
        onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)}
      />
    </section>
  );
}
