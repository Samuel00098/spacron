import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import LongChatWarning from '$lib/components/terminal/LongChatWarning';
import TerminalChatView from '$lib/components/terminal/TerminalChatView';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { useStore } from '$lib/react/useStore';
import { dismissStandaloneChat, selectedStandaloneChatId, showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import {
  openOrFocusStandaloneBrowserUrl,
  openOrShowStandaloneBrowser,
  setStandaloneBrowserOpen,
  STANDALONE_CHAT_PARTITION_PREFIX,
  standaloneBrowserOpen,
  standaloneBrowserTabs,
} from '$lib/stores/standaloneBrowser';
import { isElectronRuntime } from '$lib/platform/bridge';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import { openStandaloneWorkspace } from '$lib/services/standalone-chat';
import {
  findPaneForRecord,
  listStandaloneStructuredRecords,
  structuredSessions,
  updateStandaloneStructuredRecord,
  useStructuredSessionRecord,
} from '$lib/services/structured-chat/session-store';
import {
  beginProjectFromStructuredChat,
  createDraftStandaloneStructuredChat,
  ensureStandaloneRecordStarted,
  hydrateStandaloneVirtualPane,
  migrateLegacyStandaloneChats,
  sendStandaloneStructuredMessage,
  switchStandaloneStructuredAgent,
  virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import './StandaloneChats.css';

/**
 * Outside-of-project multi-agent structured chat. Uses the shared `TerminalChatView`
 * and unified Agent -> Model -> Reasoning picker backed by an isolated scratch
 * workspace (`chat_workspace_open`) and starts the selected agent on open.
 */
export default function StandaloneChatPanel() {
  const allSessions = useStore(structuredSessions);
  const selectedId = useStore(selectedStandaloneChatId);
  const chatBrowserTabs = useStore(standaloneBrowserTabs);
  const chatBrowserOpen = useStore(standaloneBrowserOpen);
  const [filesHost, setFilesHost] = useState<HTMLDivElement | null>(null);
  const [closeFilesNonce, setCloseFilesNonce] = useState(0);
  const closeBrowserOnFilesOpen = useCallback(() => {
    setStandaloneBrowserOpen(false);
  }, []);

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
  const virtualPaneId = activeId ? virtualPaneForStandaloneRecord(activeId) : null;
  const liveRecord = useStructuredSessionRecord(virtualPaneId ?? 0);
  const workspaceId = record?.standaloneWorkspaceId;
  const prepareFiles = useCallback(async () => {
    if (workspaceId) await openStandaloneWorkspace(workspaceId);
  }, [workspaceId]);
  useEffect(() => {
    if (!activeId) return;
    void hydrateStandaloneVirtualPane(activeId);
    void ensureStandaloneRecordStarted(activeId).catch(() => {
      // The chat shows provider failures, and sending a prompt can retry startup.
    });
  }, [activeId, record?.provider]);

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

  const boundPane = findPaneForRecord(record.id);
  const isLive = boundPane !== null
    && (liveRecord?.lifecycle === 'ready' || liveRecord?.lifecycle === 'working');

  const preset = record.preset ?? commandForStructuredAgent(record.provider);
  const browserOwnerId = (record.standaloneWorkspaceId || record.id)
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .slice(0, 64);
  const browserPartition = `${STANDALONE_CHAT_PARTITION_PREFIX}${browserOwnerId || 'default'}`;
  const browserChatName = record.title?.trim() || 'Chat';

  return (
    <>
      <section className="chat-mode-panel standalone-structured-panel" aria-label="Chat">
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
          cwd={record.cwd !== '.' ? record.cwd : null}
          standaloneFolderLabel={record.title?.trim()}
          onEnsureFileWorkspace={prepareFiles}
          onRevealFolder={() => {
            const workspaceId = record.standaloneWorkspaceId;
            if (workspaceId) void invoke('chat_workspace_reveal', { workspaceId }).catch((error) => showToast(String(error), 'error'));
          }}
          isRunning={isLive}
          structuredAgent={record.provider}
          standalone
          lazyStart={!isLive}
          pendingModel={record.model}
          pendingEffort={record.effort}
          pendingAccess={record.access ?? 'ask'}
          onPickAccess={(access) => updateStandaloneStructuredRecord(record.id, { access })}
          onSwitchAgent={(agent, model, effort) => switchStandaloneStructuredAgent(record.id, agent, { model, effort })}
          savedThreadId={record.id}
          onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
          onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)}
          onCreateProjectFromChat={() => beginProjectFromStructuredChat(record.id)}
          onCloseStandalone={dismissStandaloneChat}
          filePaneHost={filesHost}
          onFilesPaneOpen={closeBrowserOnFilesOpen}
          closeFilesNonce={closeFilesNonce}
          standaloneBrowserCount={chatBrowserTabs.length}
          standaloneBrowserOpen={chatBrowserOpen && chatBrowserTabs.length > 0}
          onToggleStandaloneBrowser={
            isElectronRuntime()
              ? () => {
                  if (chatBrowserOpen && chatBrowserTabs.length > 0) {
                    setStandaloneBrowserOpen(false);
                  } else {
                    setCloseFilesNonce((n) => n + 1);
                    openOrShowStandaloneBrowser({
                      partition: browserPartition,
                    chatName: browserChatName,
                  });
                }
              }
            : undefined
        }
        onOpenUrl={
          isElectronRuntime()
            ? (url) => {
                openOrFocusStandaloneBrowserUrl(url, {
                  partition: browserPartition,
                  chatName: browserChatName,
                });
              }
            : undefined
        }
      />
      </section>
      <div ref={setFilesHost} className="side-files-dock-host" />
    </>
  );
}
