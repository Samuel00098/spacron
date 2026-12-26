import { useCallback, useEffect, useLayoutEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import LongChatWarning from '$lib/components/terminal/LongChatWarning';
import TerminalChatView from '$lib/components/terminal/TerminalChatView';
import { TerminalThreadRelaunch } from '$lib/components/workspace/TerminalThreadHost';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { useStore } from '$lib/react/useStore';
import { dismissStandaloneChat, selectedStandaloneChatId, showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import ThreadPlace from './ThreadPlace';
import ThreadTitle from './ThreadTitle';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import { openStandaloneWorkspace } from '$lib/services/standalone-chat';
import {
  findPaneForRecord,
  hasStandaloneConversation,
  listStandaloneStructuredRecords,
  structuredSessions,
  updateStandaloneStructuredRecord,
  useStructuredSessionRecord,
} from '$lib/services/structured-chat/session-store';
import {
  beginProjectFromStructuredChat,
  createDraftStandaloneStructuredChat,
  ensureStandaloneRecordStarted,
  ensureStandaloneWorkspaceCwd,
  hydrateStandaloneVirtualPane,
  migrateLegacyStandaloneChats,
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
 * Outside-of-project ("No Project") multi-agent structured chat. Uses the
 * shared `TerminalChatView` and unified workspace tools sidebar (Files,
 * Editor, Terminal, Browser) backed by a scratch folder (`chat_workspace_open`).
 */
export default function StandaloneChatPanel() {
  const allSessions = useStore(structuredSessions);
  const selectedId = useStore(selectedStandaloneChatId);

  useEffect(() => {
    migrateLegacyStandaloneChats();
  }, []);

  const standaloneRecords = listStandaloneStructuredRecords(allSessions);
  const record = (selectedId ? standaloneRecords.find((entry) => entry.id === selectedId) : null)
    ?? standaloneRecords[0]
    ?? null;

  useEffect(() => {
    if (record) {
      if (selectedId !== record.id) selectedStandaloneChatId.set(record.id);
      return;
    }
    const draft = createDraftStandaloneStructuredChat();
    showStandaloneStructuredChat(draft.id);
  }, [record?.id, selectedId]);

  const activeId = record?.id ?? null;
  const isTerminal = record?.view === 'terminal';
  const liveTerminalId = useTerminalThreadSessionId(activeId);
  const virtualPaneId = activeId ? virtualPaneForStandaloneRecord(activeId) : null;
  const liveRecord = useStructuredSessionRecord(virtualPaneId ?? 0);
  const workspaceId = record?.standaloneWorkspaceId;
  const prepareFiles = useCallback(async () => {
    if (workspaceId) await openStandaloneWorkspace(workspaceId);
  }, [workspaceId]);

  // Before paint: messages already in memory are in the chat's first frame.
  useLayoutEffect(() => {
    if (activeId && !isTerminal) void hydrateStandaloneVirtualPane(activeId);
  }, [activeId, isTerminal, record?.provider]);

  useEffect(() => {
    if (!activeId || isTerminal) return;
    void ensureStandaloneWorkspaceCwd(activeId).catch(() => {});
    void ensureStandaloneRecordStarted(activeId).catch(() => {
      // The chat shows provider failures, and sending a prompt can retry startup.
    });
  }, [activeId, isTerminal, record?.provider]);

  if (!record || virtualPaneId === null) {
    return (
      <section className="chat-mode-panel empty" aria-label="Chat">
        <div className="chat-mode-empty">
          <h2 className="chat-mode-empty-heading">What are we working on?</h2>
          <p>Opening chat…</p>
        </div>
      </section>
    );
  }

  if (isTerminal) {
    if (liveTerminalId !== null) return null;
    return <TerminalThreadRelaunch record={record} projectName="No Project" onClose={dismissStandaloneChat} />;
  }

  const boundPane = findPaneForRecord(record.id);
  const isLive = boundPane !== null
    && (liveRecord?.lifecycle === 'ready' || liveRecord?.lifecycle === 'working');

  const preset = record.preset ?? commandForStructuredAgent(record.provider);
  const title = record.title?.trim() || 'New thread';
  const hasConversation = hasStandaloneConversation(record);
  const busy = liveRecord?.lifecycle === 'working';

  return (
    <section className="chat-mode-panel standalone-structured-panel project-list-chat-panel" aria-label={`Chat: ${title}`}>
      <div className="standalone-structured-header project-list-chat-header">
        <div className="project-list-chat-heading" title={record.cwd !== '.' ? record.cwd : undefined}>
          <ThreadPlace name="No Project" projectId={null} standalone />
          <ThreadTitle title={title} />
        </div>
        <div className="standalone-structured-header-actions">
          {hasConversation && (
            <button
              type="button"
              className="standalone-structured-promote-btn"
              disabled={busy}
              onClick={() => void beginProjectFromStructuredChat(record.id)}
            >
              Create project from chat
            </button>
          )}
          <button
            type="button"
            className="terminal-thread-header-btn icon-only"
            aria-label="Open in terminal"
            title={`Open ${getAgentDisplayName(preset) ?? preset} in terminal`}
            disabled={busy}
            onClick={() => void switchThreadToTerminal(record.id)}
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
            title="Back to workspace"
            onClick={dismissStandaloneChat}
          >
            ×
          </button>
        </div>
      </div>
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
        threadKey={record.id}
        sessionId={virtualPaneId}
        agentPreset={preset}
        cwd={record.cwd !== '.' ? record.cwd : null}
        standaloneFolderLabel={record.title?.trim()}
        onEnsureFileWorkspace={prepareFiles}
        onRevealFolder={() => {
          const wsId = record.standaloneWorkspaceId;
          if (wsId) void invoke('chat_workspace_reveal', { workspaceId: wsId }).catch((error) => showToast(String(error), 'error'));
        }}
        isRunning={isLive}
        structuredAgent={record.provider}
        onOpenTerminal={() => void switchThreadToTerminal(record.id)}
        openTerminalDisabled={busy}
        standalone
        useWorkspaceTools
        hideContextLine
        lazyStart={!isLive}
        pendingModel={record.model}
        pendingEffort={record.effort}
        pendingAccess={record.access ?? 'ask'}
        onPickAccess={(access) => updateStandaloneStructuredRecord(record.id, { access })}
        onSwitchAgent={(agent, model, effort) => switchStandaloneStructuredAgent(record.id, agent, { model, effort })}
        onSelectTerminalAgent={(command, model, effort) => { void switchThreadToTerminal(record.id, { command, model, effort }); }}
        savedThreadId={record.id}
        onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)}
      />
    </section>
  );
}
