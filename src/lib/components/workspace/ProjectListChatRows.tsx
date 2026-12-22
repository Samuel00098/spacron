import { chatAge, isEarlierChat } from './chatRecency';
import MoveChatPicker from './MoveChatPicker';
import { selectedStandaloneChatId, showStandaloneStructuredChat, standaloneChatOpen, startStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { listStandaloneStructuredRecords } from '$lib/services/structured-chat/session-store';
import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { closeProjectListChat, projectListChat } from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import {
  archiveStructuredRecord,
  findPaneForRecord,
  type StructuredSessionRecord,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import { listChatRowStatus, removeStandaloneStructuredChat, type ListChatRowStatus } from '$lib/services/structured-chat/standalone-structured';
import { usageContinueAt } from '$lib/services/structured-chat/usage-continue';
import { clearStructuredChatUnread, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import './StandaloneChats.css';
import './ProjectListChats.css';

export interface ChatRowsProps {
  searching: boolean;
  records: StructuredSessionRecord[];
  labels: Record<string, string>;
  onOpenProject: (projectId: string, recordId: string) => void;
  hideChat: (recordId: string) => void;
  /** Search results: the matching text to show under each chat. */
  snippets?: Record<string, string | null>;
  worktreeByRecordId: Record<string, string>;
}

export default function ProjectListChatRows({ searching, records, labels, onOpenProject, hideChat, worktreeByRecordId, snippets }: ChatRowsProps) {
  const [now, setNow] = useState(Date.now);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const selectedId = useStore(selectedStandaloneChatId);
  const standaloneOpen = useStore(standaloneChatOpen);
  const [moving, setMoving] = useState<string | null>(null);
  const open = useStore(projectListChat);
  const turns = useStore(agentTurnStates);
  const unread = useStore(structuredChatUnread);
  const continueAt = useStore(usageContinueAt);
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    if (!standaloneOpen || !selectedId) return;
    const pane = findPaneForRecord(selectedId);
    if (pane !== null && unread[pane]) clearStructuredChatUnread(pane);
  }, [standaloneOpen, selectedId, unread]);

  if (!records.length) return null;

  function leave(recordId: string) {
    if (open?.recordId !== recordId) return;
    void openNextProjectChat(open.projectId, recordId, records.find((r) => r.id === recordId)?.cwd ?? '').catch(() => closeProjectListChat());
  }

  const rows = records.map(record => {
    const title = record.title?.trim() || 'New chat';
    const active = record.standalone ? standaloneOpen && selectedId === record.id : open?.recordId === record.id;
    const paneId = findPaneForRecord(record.id);
    const status = listChatRowStatus({
      lifecycle: record.lifecycle,
      bound: paneId !== null,
      phase: paneId !== null ? turns[paneId]?.phase : null,
      unread: paneId !== null && !active && Boolean(unread[paneId]),
      continueAt: continueAt[record.id] ?? null,
    });
    return { record, title, active, status, earlier: isEarlierChat(record, now, active, !!status, searching) };
  });
  const earlier = rows.filter(row => row.earlier);
  function renderRow({ record, title, active, status, earlier }: typeof rows[number]) {
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    const preset = record.preset ?? commandForStructuredAgent(record.provider);
    const agent = getAgentDisplayName(preset) ?? record.provider;
    const wtName = worktreeByRecordId[record.id];
    return (
      <div key={record.id} className={`standalone-chat-row${earlier ? ' earlier' : ''}${active ? ' active' : ''}`}>
        <button
          type="button"
          className="standalone-chat-select"
          aria-current={active ? 'true' : undefined}
          draggable
          onDragStart={event => event.dataTransfer.setData('text/plain', 'spacron-thread://' + record.id)}
          onClick={() => record.standalone ? showStandaloneStructuredChat(record.id) : onOpenProject(record.projectId!, record.id)}
          title={wtName ? `${title} · ${agent} · Worktree: ${wtName}` : `${title} · ${agent}`}
        >
          {record.pinned && <span className="standalone-chat-pin" aria-label="Pinned">⌖</span>}
          <span className="project-list-chat-name">
            {title}
            <small>{labels[record.id]} &middot; {agent}</small>
          </span>
          {status ? (
            <span className={`project-list-chat-status ${status.kind}`}>
              {status.kind === 'working' && <span className="standalone-chat-working" aria-hidden="true" />}
              {status.kind === 'unread' && <span aria-hidden="true">&#10003;</span>}
              {statusLabel(status)}
            </span>
          ) : (
            <time title={new Date(record.updatedAt).toLocaleString()}>{chatAge(record.updatedAt, now)}</time>
          )}
          {wtName && (
            <span className="project-list-chat-worktree-icon" title={`Worktree: ${wtName}`} aria-label={`Worktree ${wtName}`}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="6" cy="6" r="2.5" />
                <circle cx="18" cy="18" r="2.5" />
                <path d="M6 8.5V19" />
                <path d="M6 12c0 3.5 3.5 6 9.5 6" />
              </svg>
            </span>
          )}
        </button>
        <div className="standalone-chat-row-actions">
          <button
            type="button"
            aria-label={`${record.pinned ? 'Unpin' : 'Pin'} ${title}`}
            title={record.pinned ? 'Unpin chat' : 'Pin chat'}
            onClick={() => updateStandaloneStructuredRecord(record.id, { pinned: !record.pinned })}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="m9 3 6 0-1 6 4 4v2H6v-2l4-4zM12 15v7" />
            </svg>
          </button>
          {record.standalone ? <>
            <button
              type="button"
              aria-label={`Hide ${title}`}
              title="Hide chat"
              onClick={() => hideChat(record.id)}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
                <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
                <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                <line x1="2" y1="2" x2="22" y2="22" />
              </svg>
            </button>
            <button
              type="button"
              disabled={working}
              aria-label={`Move ${title} to a project`}
              title={working ? 'Stop the response before moving' : 'Move to a project'}
              onClick={() => { setDeleting(null); setMoving(moving === record.id ? null : record.id); }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 7h6l2 2h10v10H3zM12 14h6M15 11l3 3-3 3" />
              </svg>
            </button>
          </> : (
            <button
              type="button"
              disabled={working}
              aria-label={`Archive ${title}`}
              title={working ? 'Stop the response before archiving' : 'Archive chat'}
              onClick={() => {
                leave(record.id);
                archiveStructuredRecord(record.id, true);
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="4" rx="1" />
                <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
              </svg>
            </button>
          )}
          <button
            type="button"
            disabled={working}
            aria-label={`Delete ${title}`}
            title={working ? 'Stop the response before deleting' : 'Delete chat'}
            onClick={() => setDeleting(record.id)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15" />
            </svg>
          </button>
        </div>
        {snippets?.[record.id] && <div className="project-list-chat-snippet">{snippets[record.id]}</div>}
        {moving === record.id && (
          <MoveChatPicker
            recordId={record.id}
            currentProjectId={null}
            onClose={() => setMoving(null)}
            onMoved={() => {
              // The chat is a project chat now: the standalone list selects another.
              const next = listStandaloneStructuredRecords()[0];
              selectedStandaloneChatId.set(next?.id ?? null);
            }}
          />
        )}
        {deleting === record.id && (
          <div className="standalone-chat-delete-confirm">
            <span>
              Delete this chat?
              {/* A chat never takes its worktree with it: its changes may not be brought in yet. */}
              {wtName && ` Worktree ${wtName} is kept.`}
            </span>
            <button type="button" onClick={() => setDeleting(null)}>Cancel</button>
            <button
              type="button"
              disabled={working}
              onClick={() => {
                leave(record.id);
                setDeleting(null);
                void removeStandaloneStructuredChat(record.id).then(() => {
                  if (!record.standalone || !active) return;
                  const next = listStandaloneStructuredRecords()[0];
                  if (next) showStandaloneStructuredChat(next.id);
                  else startStandaloneStructuredChat();
                });
              }}
            >
              Delete
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="project-list-chats" aria-label="Chats">
      {rows.filter(row => !row.earlier).map(renderRow)}
      {earlier.length > 0 && (
        <button type="button" className="earlier-chats-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="m6 4 4 4-4 4" />
          </svg>
          Earlier chats &middot; {earlier.length}
        </button>
      )}
      {expanded && earlier.map(renderRow)}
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
