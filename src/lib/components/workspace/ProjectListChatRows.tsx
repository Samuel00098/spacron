import { useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { closeProjectListChat, projectListChat } from '$lib/stores/chatNavigation';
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
import { structuredChatUnread } from '$lib/services/structured-chat/panes';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import MoveChatPicker from './MoveChatPicker';
import './StandaloneChats.css';
import './ProjectListChats.css';

/**
 * The chats in a project's chat list, drawn under the worktree they work in.
 * `onOpen` shows a chat (and makes its project the active one).
 */
export default function ProjectListChatRows({ records, onOpen, worktreeName = null, snippets }: {
  records: StructuredSessionRecord[];
  onOpen: (recordId: string) => void;
  /** Search results: the matching text to show under each chat. */
  snippets?: Record<string, string | null>;
  /** The worktree these chats work in; null for the project folder. */
  worktreeName?: string | null;
}) {
  const open = useStore(projectListChat);
  const turns = useStore(agentTurnStates);
  const unread = useStore(structuredChatUnread);
  const continueAt = useStore(usageContinueAt);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);

  if (!records.length) return null;

  function commitRename(recordId: string) {
    const clean = name.trim();
    if (clean) updateStandaloneStructuredRecord(recordId, { title: clean, titleAuto: false });
    setRenaming(null);
  }

  function leave(recordId: string) {
    if (open?.recordId === recordId) closeProjectListChat();
  }

  return (
    <div className="project-list-chats" aria-label="Chats">
      {records.map((record) => {
        const title = record.title?.trim() || 'New chat';
        const active = open?.recordId === record.id;
        const paneId = findPaneForRecord(record.id);
        const status = listChatRowStatus({
          lifecycle: record.lifecycle,
          bound: paneId !== null,
          phase: paneId !== null ? turns[paneId]?.phase : null,
          unread: paneId !== null && !active && Boolean(unread[paneId]),
          continueAt: continueAt[record.id] ?? null,
        });
        const working = status?.kind === 'working' || status?.kind === 'needs-input';
        const preset = record.preset ?? commandForStructuredAgent(record.provider);
        const agent = getAgentDisplayName(preset) ?? record.provider;
        return (
          <div key={record.id} className={`standalone-chat-row${active ? ' active' : ''}`}>
            {renaming === record.id ? (
              <input
                className="standalone-chat-rename"
                autoFocus
                aria-label="Chat name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => commitRename(record.id)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') commitRename(record.id);
                  if (event.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <button
                type="button"
                className="standalone-chat-select"
                aria-current={active ? 'true' : undefined}
                onClick={() => onOpen(record.id)}
                title={`${title} · ${agent}`}
              >
                <svg className="project-list-chat-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                {status?.kind === 'working' && <span className="standalone-chat-working" aria-label="Working" />}
                {record.pinned && <span className="standalone-chat-pin" aria-label="Pinned">⌖</span>}
                <span className="project-list-chat-name">{title}</span>
                {status && status.kind !== 'working'
                  ? <span className={`project-list-chat-status ${status.kind}`}>{statusLabel(status)}</span>
                  : <span className="project-list-chat-agent">{agent}</span>}
              </button>
            )}
            <div className="standalone-chat-row-actions">
              <button
                type="button"
                aria-label={`Rename ${title}`}
                title="Rename chat"
                onClick={() => { setName(title); setRenaming(record.id); }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="m16 3 5 5-12 12H4v-5zM14 5l5 5" />
                </svg>
              </button>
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
              <button
                type="button"
                disabled={working}
                aria-label={`Move ${title} to another project`}
                title={working ? 'Stop the response before moving' : 'Move to another project'}
                onClick={() => { setDeleting(null); setMoving(moving === record.id ? null : record.id); }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7h6l2 2h10v10H3zM12 14h6M15 11l3 3-3 3" />
                </svg>
              </button>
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
              <button
                type="button"
                disabled={working}
                aria-label={`Delete ${title}`}
                title={working ? 'Stop the response before deleting' : 'Delete chat'}
                onClick={() => { setMoving(null); setDeleting(record.id); }}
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
                currentProjectId={record.projectId ?? null}
                onClose={() => setMoving(null)}
              />
            )}
            {deleting === record.id && (
              <div className="standalone-chat-delete-confirm">
                <span>
                  Delete this chat?
                  {/* A chat never takes its worktree with it: its changes may not be brought in yet. */}
                  {worktreeName && ` Worktree ${worktreeName} is kept.`}
                </span>
                <button type="button" onClick={() => setDeleting(null)}>Cancel</button>
                <button
                  type="button"
                  disabled={working}
                  onClick={() => {
                    leave(record.id);
                    setDeleting(null);
                    void removeStandaloneStructuredChat(record.id);
                  }}
                >
                  Delete
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function statusLabel(status: ListChatRowStatus): string {
  switch (status.kind) {
    case 'needs-input': return 'Needs you';
    case 'failed': return 'Failed';
    case 'unread': return 'New reply';
    case 'waiting': return `Continues ${new Date(status.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    default: return '';
  }
}
