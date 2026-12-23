import { useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { projects } from '$lib/stores/workspace';
import { allProjectSessions, getAgentDisplayName } from '$lib/stores/terminal';
import { chatShowWorkspace } from '$lib/stores/chatViewSettings';
import { closeProjectListChat, dismissStandaloneChat } from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import TerminalPane from '$lib/components/terminal/TerminalPane';
import ChatMergeButton from '$lib/components/workspace/ChatMergeButton';
import ChatWorkspaceRow from '$lib/components/workspace/ChatWorkspaceRow';
import ThreadTitle from './ThreadTitle';
import { structuredSessions, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { busyChatsInFolder } from '$lib/services/structured-chat/standalone-structured';
import {
  canSwitchTerminalThreadToChat,
  launchTerminalThread,
  stopTerminalThread,
  switchTerminalThreadToChat,
  terminalThreadSessions,
  terminalThreadStarting,
} from '$lib/services/structured-chat/terminal-threads';
import './TerminalThreadHost.css';

const NOOP = () => {};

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

/**
 * Persistent host for all live Terminal Threads. Each running terminal thread
 * stays mounted (parked with `visibility: hidden` when inactive, matching
 * `.terminal-project-layer.parked`) so switching between chats, projects, Bots,
 * or Arena never unmounts xterm or loses live TUI output.
 */
export default function TerminalThreadHost({ activeRecordId }: { activeRecordId: string | null }) {
  const liveMap = useStore(terminalThreadSessions);
  const allRecords = useStore(structuredSessions);
  const allProjects = useStore(projects);
  const everySession = useStore(allProjectSessions);
  const showWorkspace = useStore(chatShowWorkspace);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [restartingId, setRestartingId] = useState<string | null>(null);

  const entries = Object.entries(liveMap);
  if (entries.length === 0) return null;

  return (
    <>
      {entries.map(([recordId, ptySessionId]) => {
        const record = allRecords[recordId];
        if (!record || record.view !== 'terminal') return null;

        const isVisible = recordId === activeRecordId;
        const preset = record.preset ?? record.provider;
        const agentName = getAgentDisplayName(preset) ?? preset;
        const title = record.title?.trim() || agentName;
        const project = record.projectId && !record.standalone
          ? allProjects.get(record.projectId) ?? null
          : null;
        const folderLabel = record.standalone
          ? 'No Project'
          : project?.name?.trim()
            || record.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop()
            || record.cwd;
        const sessionInfo = everySession.find((s) => s.id === ptySessionId) ?? null;
        const sharing = record.listChat ? busyChatsInFolder(record.id, allRecords) : [];
        const sharingNames = sharing.map((other) => `“${other.title?.trim() || 'New thread'}”`).join(', ');
        const canChat = canSwitchTerminalThreadToChat(record);

        function closeThread() {
          if (record.standalone) {
            dismissStandaloneChat();
          } else if (record.projectId) {
            const root = project?.root_path ?? record.cwd ?? '';
            void openNextProjectChat(record.projectId, record.id, root).catch(() => closeProjectListChat());
          } else {
            closeProjectListChat();
          }
        }

        return (
          <section
            key={recordId}
            className={`chat-mode-panel standalone-structured-panel project-list-chat-panel terminal-thread-layer${isVisible ? '' : ' parked'}`}
            aria-label={`Terminal thread: ${title}`}
            aria-hidden={!isVisible || undefined}
            inert={!isVisible || undefined}
          >
            <div className="standalone-structured-header project-list-chat-header">
              <div className="project-list-chat-heading terminal-thread-heading" title={record.cwd}>
                <ThreadTitle recordId={record.id} title={title} />
                <span className="project-list-chat-sep" aria-hidden="true">/</span>
                <span className="project-list-chat-folder">{folderLabel}</span>
                <span className="terminal-thread-pill" title={`Running ${preset} in terminal`}>
                  <TerminalGlyph />
                  <span>Terminal</span>
                </span>
              </div>
              <div className="standalone-structured-header-actions">
                {project && (
                  <ChatMergeButton
                    key={record.id}
                    projectId={project.id}
                    projectRoot={project.root_path}
                    cwd={record.cwd}
                    busy={Boolean(sessionInfo?.isExecuting) || sharing.length > 0}
                  />
                )}
                {canChat && (
                  <button
                    type="button"
                    className="terminal-thread-header-btn"
                    disabled={switchingId === record.id}
                    title={`Switch ${agentName} to Chat view`}
                    onClick={() => {
                      setSwitchingId(record.id);
                      void switchTerminalThreadToChat(record.id).finally(() => setSwitchingId(null));
                    }}
                  >
                    <ChatGlyph />
                    <span>{switchingId === record.id ? 'Switching…' : 'Chat'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="terminal-thread-header-btn icon-only"
                  disabled={restartingId === record.id}
                  title={`Restart ${agentName}`}
                  aria-label={`Restart ${agentName}`}
                  onClick={() => {
                    setRestartingId(record.id);
                    void launchTerminalThread(record.id, { restart: true }).finally(() => setRestartingId(null));
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="standalone-structured-close-btn"
                  aria-label="Close thread"
                  title="Close thread"
                  onClick={closeThread}
                >
                  ×
                </button>
              </div>
            </div>

            {sharing.length > 0 && (
              <div className="project-list-chat-warning" role="status">
                {sharingNames} {sharing.length === 1 ? 'is' : 'are'} also working in this folder. Changes from
                both threads can overwrite each other; start a thread in its own worktree to keep them apart.
              </div>
            )}

            <div className="terminal-thread-body">
              <TerminalPane
                key={ptySessionId}
                sessionId={ptySessionId}
                paneIndex={0}
                isActive={isVisible}
                embedded
                onActivate={NOOP}
                onClose={() => void stopTerminalThread(record.id)}
              />
            </div>

            {showWorkspace && project && (
              <div className="terminal-thread-footer">
                <ChatWorkspaceRow
                  projectId={project.id}
                  projectRoot={project.root_path}
                  cwd={record.cwd}
                  busy={Boolean(sessionInfo?.isExecuting)}
                />
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

/**
 * Shown inside `ProjectListChatPanel` or `StandaloneChatPanel` when a Terminal
 * Thread's PTY is not currently running (for instance after an app restart or
 * once the CLI exits), giving a crisp one-click relaunch without an empty pane.
 */
export function TerminalThreadRelaunch({
  record,
  projectName,
  onClose,
}: {
  record: StructuredSessionRecord;
  projectName: string;
  onClose: () => void;
}) {
  const startingMap = useStore(terminalThreadStarting);
  const allProjects = useStore(projects);
  const showWorkspace = useStore(chatShowWorkspace);
  const starting = Boolean(startingMap[record.id]);
  const [switching, setSwitching] = useState(false);

  const preset = record.preset ?? record.provider;
  const agentName = getAgentDisplayName(preset) ?? preset;
  const title = record.title?.trim() || agentName;
  const project = record.projectId && !record.standalone
    ? allProjects.get(record.projectId) ?? null
    : null;
  const canChat = canSwitchTerminalThreadToChat(record);

  return (
    <section className="chat-mode-panel standalone-structured-panel project-list-chat-panel" aria-label={`Terminal thread: ${title}`}>
      <div className="standalone-structured-header project-list-chat-header">
        <div className="project-list-chat-heading terminal-thread-heading" title={record.cwd}>
          <ThreadTitle recordId={record.id} title={title} />
          <span className="project-list-chat-sep" aria-hidden="true">/</span>
          <span className="project-list-chat-folder">{projectName}</span>
          <span className="terminal-thread-pill">
            <TerminalGlyph />
            <span>Terminal</span>
          </span>
        </div>
        <div className="standalone-structured-header-actions">
          {project && (
            <ChatMergeButton
              key={record.id}
              projectId={project.id}
              projectRoot={project.root_path}
              cwd={record.cwd}
              busy={false}
            />
          )}
          <button
            type="button"
            className="standalone-structured-close-btn"
            aria-label="Close thread"
            title="Close thread"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className="terminal-thread-relaunch">
        <div className="terminal-thread-relaunch-card">
          <div className="terminal-thread-relaunch-brand">
            <AgentBrandMark command={preset} name={agentName} className="terminal-thread-relaunch-icon" />
          </div>
          <h3 className="terminal-thread-relaunch-title">
            {starting ? `Starting ${agentName}…` : `${agentName} terminal ended`}
          </h3>
          <p className="terminal-thread-relaunch-copy">
            {starting
              ? 'Opening the agent CLI in this thread’s workspace.'
              : 'Terminal sessions stop when the CLI exits or the app restarts. Relaunch to pick back up in this folder.'}
          </p>
          <div className="terminal-thread-relaunch-meta">
            <code>{preset}</code>
            {record.model && <span>{record.model}</span>}
          </div>
          <div className="terminal-thread-relaunch-actions">
            <button
              type="button"
              className="terminal-thread-relaunch-primary"
              disabled={starting || switching}
              onClick={() => void launchTerminalThread(record.id, { restart: true, resumeId: record.nativeSessionId })}
            >
              <TerminalGlyph />
              <span>{starting ? 'Starting…' : `Relaunch ${agentName}`}</span>
            </button>
            {canChat && (
              <button
                type="button"
                className="terminal-thread-relaunch-secondary"
                disabled={starting || switching}
                onClick={() => {
                  setSwitching(true);
                  void switchTerminalThreadToChat(record.id).finally(() => setSwitching(false));
                }}
              >
                <ChatGlyph />
                <span>{switching ? 'Switching…' : 'Open in Chat'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {showWorkspace && project && (
        <div className="terminal-thread-footer">
          <ChatWorkspaceRow
            projectId={project.id}
            projectRoot={project.root_path}
            cwd={record.cwd}
            busy={false}
          />
        </div>
      )}
    </section>
  );
}
