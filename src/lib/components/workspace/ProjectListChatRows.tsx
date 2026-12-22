import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  chatAge,
  formatSnoozeUntil,
  partitionSidebarChats,
  snoozePresets,
} from './chatRecency';
import MoveChatPicker from './MoveChatPicker';
import { NO_PROJECT_SCOPE, NoProjectGlyph } from './ProjectsScopePopover';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import {
  closeProjectListChat,
  projectListChat,
  selectedStandaloneChatId,
  showStandaloneStructuredChat,
  standaloneChatOpen,
  startStandaloneStructuredChat,
} from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import {
  archiveStructuredRecord,
  findPaneForRecord,
  listStandaloneStructuredRecords,
  type StructuredSessionRecord,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import {
  listChatRowStatus,
  removeStandaloneStructuredChat,
  type ListChatRowStatus,
} from '$lib/services/structured-chat/standalone-structured';
import { usageContinueAt } from '$lib/services/structured-chat/usage-continue';
import { clearStructuredChatUnread, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import { arenaOpen, botsOpen } from '$lib/services/bots/bots';
import { useStore } from '$lib/react/useStore';
import './StandaloneChats.css';
import './ProjectListChats.css';

const SETTLED_PAGE_SIZE = 10;

export interface ChatRowsProps {
  searching: boolean;
  records: StructuredSessionRecord[];
  labels: Record<string, string>;
  projectIcons?: Record<string, string | null>;
  groupByProject?: boolean;
  onOpenProject: (projectId: string, recordId: string) => void;
  onCreateProjectChat?: (projectId: string) => void;
  hideChat: (recordId: string) => void;
  /** Search results: the matching text to show under each chat. */
  snippets?: Record<string, string | null>;
  worktreeByRecordId: Record<string, string>;
}

interface PreparedRow {
  record: StructuredSessionRecord;
  title: string;
  active: boolean;
  status: ListChatRowStatus | null;
  statusKind: ListChatRowStatus['kind'] | null;
}

function formatModelShort(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  const slash = trimmed.lastIndexOf('/');
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return base.length > 26 ? `${base.slice(0, 24)}…` : base;
}

export default function ProjectListChatRows({
  searching,
  records,
  labels,
  projectIcons = {},
  groupByProject = false,
  onOpenProject,
  onCreateProjectChat,
  hideChat,
  worktreeByRecordId,
  snippets,
}: ChatRowsProps) {
  const [now, setNow] = useState(Date.now);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const [settledLimit, setSettledLimit] = useState(SETTLED_PAGE_SIZE);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [snoozeMenuId, setSnoozeMenuId] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [hoveredSlim, setHoveredSlim] = useState<{
    recordId: string;
    mode: 'snoozed' | 'settled';
    left: number;
    top: number;
  } | null>(null);

  useEffect(() => {
    if (!hoveredSlim) return;
    const clear = () => setHoveredSlim(null);
    window.addEventListener('scroll', clear, true);
    return () => window.removeEventListener('scroll', clear, true);
  }, [hoveredSlim]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const selectedId = useStore(selectedStandaloneChatId);
  const standaloneOpen = useStore(standaloneChatOpen);
  const open = useStore(projectListChat);
  const isBotsOpen = useStore(botsOpen);
  const isArenaOpen = useStore(arenaOpen);
  const coveredByBots = isBotsOpen || isArenaOpen;
  const turns = useStore(agentTurnStates);
  const unread = useStore(structuredChatUnread);
  const continueAt = useStore(usageContinueAt);

  const activeRecordId = !coveredByBots
    ? (standaloneOpen ? selectedId : open?.recordId ?? null)
    : null;
  const prevActiveRecordRef = useRef<string | null>(activeRecordId);
  useEffect(() => {
    const prevId = prevActiveRecordRef.current;
    prevActiveRecordRef.current = activeRecordId;
    if (prevId && prevId !== activeRecordId) {
      const prevRecord = records.find((entry) => entry.id === prevId);
      if (prevRecord?.lastCompletedAt) {
        updateStandaloneStructuredRecord(prevId, { lastCompletedAt: null });
      }
      const prevPane = findPaneForRecord(prevId);
      if (prevPane !== null && unread[prevPane]) clearStructuredChatUnread(prevPane);
    }
  }, [activeRecordId, records, unread]);

  useEffect(() => {
    if (!snoozeMenuId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.chat-snooze-menu') || target?.closest('.chat-snooze-trigger')) return;
      setSnoozeMenuId(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [snoozeMenuId]);

  const preparedRows = useMemo<PreparedRow[]>(() => {
    return records.map((record) => {
      const title = record.title?.trim() || 'New trade';
      const active = !coveredByBots && (
        record.standalone
          ? standaloneOpen && selectedId === record.id
          : !standaloneOpen && open?.recordId === record.id
      );
      const paneId = findPaneForRecord(record.id);
      const status = listChatRowStatus({
        lifecycle: record.lifecycle,
        bound: paneId !== null,
        phase: paneId !== null ? turns[paneId]?.phase : null,
        unread: Boolean(record.lastCompletedAt) || (paneId !== null && !active && Boolean(unread[paneId])),
        continueAt: continueAt[record.id] ?? null,
      });
      return {
        record,
        title,
        active,
        status,
        statusKind: status?.kind ?? null,
      };
    });
  }, [records, coveredByBots, standaloneOpen, selectedId, open?.recordId, turns, unread, continueAt]);

  const { pinned, active: activeRows, snoozed, settled } = useMemo(
    () => partitionSidebarChats(preparedRows, now, searching),
    [preparedRows, now, searching],
  );

  const groupedActive = useMemo(() => {
    if (!groupByProject || searching) return null;
    const groups = new Map<string, { key: string; projectId: string | null; name: string; icon: string | null; rows: PreparedRow[] }>();
    for (const row of activeRows) {
      const key = row.record.standalone || !row.record.projectId ? NO_PROJECT_SCOPE : row.record.projectId;
      let group = groups.get(key);
      if (!group) {
        const pid = key === NO_PROJECT_SCOPE ? null : key;
        group = {
          key,
          projectId: pid,
          name: labels[row.record.id] || 'No Project',
          icon: pid ? projectIcons[pid] ?? null : null,
          rows: [],
        };
        groups.set(key, group);
      }
      group.rows.push(row);
    }
    return Array.from(groups.values());
  }, [groupByProject, searching, activeRows, labels, projectIcons]);

  if (!records.length) return null;

  function leave(recordId: string) {
    if (open?.recordId !== recordId) return;
    void openNextProjectChat(open.projectId, recordId, records.find((r) => r.id === recordId)?.cwd ?? '').catch(() => closeProjectListChat());
  }

  function openRow(record: StructuredSessionRecord) {
    updateStandaloneStructuredRecord(record.id, { lastVisitedAt: Date.now() });
    if (record.standalone) {
      showStandaloneStructuredChat(record.id);
    } else if (record.projectId) {
      onOpenProject(record.projectId, record.id);
    }
  }

  function toggleFolder(key: string) {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderProjectGlyph(record: StructuredSessionRecord, size = 13) {
    if (record.standalone || !record.projectId) {
      return (
        <span className="chat-card-project-glyph is-no-project" aria-hidden="true">
          <NoProjectGlyph size={size} />
        </span>
      );
    }
    return (
      <span className="chat-card-project-glyph" aria-hidden="true">
        <ProjectIconBadge icon={projectIcons[record.projectId] ?? null} size={size} />
      </span>
    );
  }

  function renderDeleteConfirm(record: StructuredSessionRecord, active: boolean, working: boolean, wtName?: string) {
    if (deleting !== record.id) return null;
    return (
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
    );
  }

  function renderCardRow({ record, title, active, status }: PreparedRow, hideProjectHeader = false) {
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    const preset = record.preset ?? commandForStructuredAgent(record.provider);
    const agent = getAgentDisplayName(preset) ?? record.provider;
    const model = formatModelShort(record.model);
    const agentTooltip = model ? `${agent} · ${model}` : agent;
    const wtName = worktreeByRecordId[record.id];
    const projectLabel = labels[record.id] || 'No Project';
    const showSnoozeMenu = snoozeMenuId === record.id;

    return (
      <div key={record.id} className={`standalone-chat-row chat-card-row${active ? ' active' : ''}${showSnoozeMenu ? ' menu-open' : ''}`}>
        <button
          type="button"
          className="standalone-chat-select chat-card-select"
          aria-current={active ? 'true' : undefined}
          draggable
          onDragStart={(event) => event.dataTransfer.setData('text/plain', 'spacron-thread://' + record.id)}
          onClick={() => openRow(record)}
          title={wtName ? `${title} · ${projectLabel} · ${agentTooltip} · Worktree: ${wtName}` : `${title} · ${projectLabel} · ${agentTooltip}`}
        >
          {!hideProjectHeader && (
            <div className="chat-card-meta-top">
              <span className="chat-card-project-wrap">
                {renderProjectGlyph(record, 14)}
                {record.pinned && <span className="standalone-chat-pin" aria-label="Pinned">⌖</span>}
                <span className="chat-card-project-name">{projectLabel}</span>
              </span>
              <span className="chat-card-right-slot">
                {status ? (
                  <span className={`project-list-chat-status ${status.kind}`}>
                    {status.kind === 'working' && <span className="standalone-chat-working" aria-hidden="true" />}
                    {status.kind === 'unread' && (
                      <svg className="chat-status-done-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm4.3 7.7-4.8 5a1 1 0 0 1-1.44 0l-2.36-2.4a1 1 0 1 1 1.44-1.4l1.64 1.68 4.08-4.26a1 1 0 1 1 1.44 1.38Z" />
                      </svg>
                    )}
                    {statusLabel(status)}
                  </span>
                ) : (
                  <time title={new Date(record.updatedAt).toLocaleString()}>{chatAge(record.updatedAt, now)}</time>
                )}
              </span>
            </div>
          )}

          <div className="chat-card-title-row">
            <span className="chat-card-title">{title}</span>
            {hideProjectHeader ? (
              <span className="chat-card-right-slot">
                {status ? (
                  <span className={`project-list-chat-status ${status.kind}`}>
                    {status.kind === 'working' && <span className="standalone-chat-working" aria-hidden="true" />}
                    {status.kind === 'unread' && (
                      <svg className="chat-status-done-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm4.3 7.7-4.8 5a1 1 0 0 1-1.44 0l-2.36-2.4a1 1 0 1 1 1.44-1.4l1.64 1.68 4.08-4.26a1 1 0 1 1 1.44 1.38Z" />
                      </svg>
                    )}
                    {statusLabel(status)}
                  </span>
                ) : (
                  <time title={new Date(record.updatedAt).toLocaleString()}>{chatAge(record.updatedAt, now)}</time>
                )}
              </span>
            ) : (
              <span className="chat-card-agent-badge" title={agentTooltip}>
                <AgentBrandMark command={preset} name={agent} className="chat-card-agent-icon" />
              </span>
            )}
          </div>

          {(wtName || hideProjectHeader) && (
            <div className="chat-card-meta-bottom">
              {wtName ? (
                <span className="project-list-chat-worktree-chip" title={`Worktree: ${wtName}`}>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="6" cy="6" r="2.5" />
                    <circle cx="18" cy="18" r="2.5" />
                    <path d="M6 8.5V19" />
                    <path d="M6 12c0 3.5 3.5 6 9.5 6" />
                  </svg>
                  <span>{wtName}</span>
                </span>
              ) : (
                <span />
              )}
              {hideProjectHeader && (
                <span className="chat-card-agent-badge" title={agentTooltip}>
                  <AgentBrandMark command={preset} name={agent} className="chat-card-agent-icon" />
                </span>
              )}
            </div>
          )}
        </button>

        <div className="standalone-chat-row-actions chat-card-actions">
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
          {!record.pinned && !working && (
            <>
              <button
                type="button"
                className="chat-snooze-trigger"
                aria-label={`Snooze ${title}`}
                aria-expanded={showSnoozeMenu}
                title="Snooze chat"
                onClick={() => {
                  setDeleting(null);
                  setMoving(null);
                  setSnoozeMenuId(showSnoozeMenu ? null : record.id);
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </button>
              <button
                type="button"
                aria-label={`Mark ${title} settled`}
                title="Mark settled"
                onClick={() => {
                  setSnoozeMenuId(null);
                  updateStandaloneStructuredRecord(record.id, { settledAt: Date.now(), snoozedUntil: null, lastCompletedAt: null });
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
            </>
          )}
          {record.standalone ? (
            <>
              <button
                type="button"
                disabled={working}
                aria-label={`Move ${title} to a project`}
                title={working ? 'Stop the response before moving' : 'Move to a project'}
                onClick={() => {
                  setDeleting(null);
                  setSnoozeMenuId(null);
                  setMoving(moving === record.id ? null : record.id);
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7h6l2 2h10v10H3zM12 14h6M15 11l3 3-3 3" />
                </svg>
              </button>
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
            </>
          ) : (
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
            onClick={() => {
              setSnoozeMenuId(null);
              setMoving(null);
              setDeleting(record.id);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15" />
            </svg>
          </button>
        </div>

        {showSnoozeMenu && (
          <div className="chat-snooze-menu" role="menu" aria-label={`Snooze ${title}`}>
            {snoozePresets(now).map((presetItem) => (
              <button
                key={presetItem.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  updateStandaloneStructuredRecord(record.id, { snoozedUntil: presetItem.until, settledAt: null });
                  setSnoozeMenuId(null);
                }}
              >
                {presetItem.label}
              </button>
            ))}
          </div>
        )}

        {snippets?.[record.id] && <div className="project-list-chat-snippet">{snippets[record.id]}</div>}

        {moving === record.id && (
          <MoveChatPicker
            recordId={record.id}
            currentProjectId={null}
            onClose={() => setMoving(null)}
            onMoved={() => {
              const next = listStandaloneStructuredRecords()[0];
              selectedStandaloneChatId.set(next?.id ?? null);
            }}
          />
        )}

        {renderDeleteConfirm(record, active, working, wtName)}
      </div>
    );
  }

  function showSlimHover(el: HTMLElement, recordId: string, mode: 'snoozed' | 'settled') {
    const rect = el.getBoundingClientRect();
    const sidebarEl = el.closest('.left-sidebar, .left-utility-panel');
    const anchorRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
    const cardWidth = 264;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const left = anchorRight + 10 + cardWidth <= viewportW - 12
      ? anchorRight + 10
      : Math.max(12, rect.left - cardWidth - 10);
    const top = Math.max(12, Math.min(rect.top, viewportH - 176));
    setHoveredSlim({ recordId, mode, left, top });
  }

  function renderSlimRow({ record, title, active, status }: PreparedRow, mode: 'snoozed' | 'settled') {
    const working = status?.kind === 'working' || status?.kind === 'needs-input';
    const wtName = worktreeByRecordId[record.id];
    const rightText = mode === 'snoozed' && record.snoozedUntil
      ? formatSnoozeUntil(record.snoozedUntil, now)
      : chatAge(record.updatedAt, now);

    return (
      <div
        key={record.id}
        className={`standalone-chat-row chat-slim-row${active ? ' active' : ''}`}
        onMouseEnter={(event) => showSlimHover(event.currentTarget, record.id, mode)}
        onMouseLeave={() => setHoveredSlim((cur) => (cur?.recordId === record.id ? null : cur))}
      >
        <button
          type="button"
          className="standalone-chat-select chat-slim-select"
          aria-current={active ? 'true' : undefined}
          onClick={() => {
            setHoveredSlim(null);
            openRow(record);
          }}
        >
          {renderProjectGlyph(record, 13)}
          <span className="chat-slim-title">{title}</span>
          <time className="chat-slim-time">{rightText}</time>
        </button>

        <div className="standalone-chat-row-actions chat-slim-actions">
          <button
            type="button"
            aria-label={mode === 'snoozed' ? `Wake ${title}` : `Move ${title} back to active`}
            title={mode === 'snoozed' ? 'Wake now' : 'Return to active'}
            onClick={() => {
              setHoveredSlim(null);
              updateStandaloneStructuredRecord(record.id, {
                settledAt: null,
                snoozedUntil: null,
              });
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="1 4 1 10 7 10" />
              <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
            </svg>
          </button>
          <button
            type="button"
            disabled={working}
            aria-label={`Delete ${title}`}
            title="Delete chat"
            onClick={() => {
              setHoveredSlim(null);
              setDeleting(record.id);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15" />
            </svg>
          </button>
        </div>

        {renderDeleteConfirm(record, active, working, wtName)}
      </div>
    );
  }

  const hoveredSlimEntry = hoveredSlim
    ? preparedRows.find((entry) => entry.record.id === hoveredSlim.recordId) ?? null
    : null;
  const slimHoverCard = hoveredSlim && hoveredSlimEntry && typeof document !== 'undefined'
    ? (() => {
        const { record, title } = hoveredSlimEntry;
        const projectLabel = labels[record.id] || 'No Project';
        const preset = record.preset ?? commandForStructuredAgent(record.provider);
        const agent = getAgentDisplayName(preset) ?? record.provider;
        const model = formatModelShort(record.model);
        const wtName = worktreeByRecordId[record.id];
        const accessLabel = record.access === 'full-access'
          ? 'Full access'
          : record.access === 'auto'
            ? 'Auto'
            : record.access === 'ask'
              ? 'Ask'
              : null;
        const timeLabel = hoveredSlim.mode === 'snoozed' && record.snoozedUntil
          ? `Wakes in ${formatSnoozeUntil(record.snoozedUntil, now)}`
          : `Updated ${chatAge(record.updatedAt, now)}`;
        return createPortal(
          <div
            className="chat-slim-hover-card"
            role="tooltip"
            style={{ left: hoveredSlim.left, top: hoveredSlim.top }}
          >
            <div className="chat-slim-hover-title">{title}</div>
            <div className="chat-slim-hover-meta">
              <div className="chat-slim-hover-row is-primary">
                <span className="chat-slim-hover-icon">{renderProjectGlyph(record, 14)}</span>
                <span>{projectLabel}</span>
              </div>
              <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon">
                  <AgentBrandMark command={preset} name={agent} className="chat-slim-hover-agent-icon" />
                </span>
                <span>{agent}{model ? ` · ${model}` : ''}</span>
              </div>
              {wtName && (
                <div className="chat-slim-hover-row">
                  <span className="chat-slim-hover-icon" aria-hidden="true">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="6" cy="6" r="2.5" />
                      <circle cx="18" cy="18" r="2.5" />
                      <path d="M6 8.5V19" />
                      <path d="M6 12c0 3.5 3.5 6 9.5 6" />
                    </svg>
                  </span>
                  <span>{wtName}</span>
                </div>
              )}
              {accessLabel && (
                <div className="chat-slim-hover-row">
                  <span className="chat-slim-hover-icon" aria-hidden="true">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 3 5 6v6c0 5 3.4 8.2 7 9 3.6-.8 7-4 7-9V6l-7-3Z" />
                    </svg>
                  </span>
                  <span>{accessLabel}</span>
                </div>
              )}
              <div className="chat-slim-hover-row">
                <span className="chat-slim-hover-icon" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v5l3 2" />
                  </svg>
                </span>
                <span>{timeLabel}</span>
              </div>
            </div>
          </div>,
          document.body,
        );
      })()
    : null;

  const visibleSettled = settled.slice(0, settledLimit);
  const remainingSettled = settled.length - visibleSettled.length;

  return (
    <div className="project-list-chats" aria-label="Chats">
      {pinned.length > 0 && (
        <div className="chat-bucket-group chat-bucket-pinned">
          {pinned.map((row) => renderCardRow(row, false))}
        </div>
      )}

      {pinned.length > 0 && activeRows.length > 0 && <div className="chat-bucket-divider" aria-hidden="true" />}

      {groupedActive ? (
        <div className="chat-grouped-folders">
          {groupedActive.map((group) => {
            const isCollapsed = collapsedFolders.has(group.key);
            const attentionStatus = group.rows.find((row) =>
              row.statusKind === 'needs-input' || row.statusKind === 'failed' || row.statusKind === 'working' || row.statusKind === 'unread',
            )?.statusKind ?? null;
            return (
              <div key={group.key} className="chat-project-folder">
                <div className="chat-project-folder-header">
                  <button
                    type="button"
                    className="chat-project-folder-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleFolder(group.key)}
                  >
                    <svg className={isCollapsed ? '' : 'expanded'} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                      <polyline points="9 6 15 12 9 18" />
                    </svg>
                    <span className="chat-card-project-glyph" aria-hidden="true">
                      {group.projectId ? (
                        <ProjectIconBadge icon={group.icon} size={13} />
                      ) : (
                        <NoProjectGlyph size={13} />
                      )}
                    </span>
                    <span className="chat-project-folder-name">{group.name}</span>
                    {isCollapsed && attentionStatus && (
                      <span className={`chat-folder-attention-dot ${attentionStatus}`} aria-label={attentionStatus} />
                    )}
                    <span className="chat-project-folder-count">{group.rows.length}</span>
                  </button>
                  <button
                    type="button"
                    className="chat-project-folder-new"
                    title={`New trade in ${group.name}`}
                    aria-label={`New trade in ${group.name}`}
                    onClick={() => {
                      if (group.projectId && onCreateProjectChat) {
                        onCreateProjectChat(group.projectId);
                      } else {
                        startStandaloneStructuredChat();
                      }
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                </div>
                {!isCollapsed && (
                  <div className="chat-project-folder-rows">
                    {group.rows.map((row) => renderCardRow(row, true))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        activeRows.map((row) => renderCardRow(row, false))
      )}

      {(snoozed.length > 0 || settled.length > 0) && (
        <div className="chat-bottom-buckets">
          {snoozed.length > 0 && (
            <div className="chat-collapsible-bucket">
              <button
                type="button"
                className="earlier-chats-toggle"
                aria-expanded={snoozedOpen}
                onClick={() => {
                  setHoveredSlim(null);
                  setSnoozedOpen((value) => !value);
                }}
              >
                <span className="chat-bucket-label">Snoozed</span>
                <span className="chat-bucket-count">{snoozed.length}</span>
                <svg className="chat-bucket-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </button>
              {snoozedOpen && (
                <div className="chat-slim-list">
                  {snoozed.map((row) => renderSlimRow(row, 'snoozed'))}
                </div>
              )}
            </div>
          )}

          {settled.length > 0 && (
            <div className="chat-collapsible-bucket">
              <button
                type="button"
                className="earlier-chats-toggle"
                aria-expanded={settledOpen}
                onClick={() => {
                  setHoveredSlim(null);
                  setSettledOpen((value) => !value);
                }}
              >
                <span className="chat-bucket-label">Settled</span>
                <span className="chat-bucket-count">{settled.length}</span>
                <svg className="chat-bucket-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </button>
              {settledOpen && (
                <div className="chat-slim-list">
                  {visibleSettled.map((row) => renderSlimRow(row, 'settled'))}
                  {remainingSettled > 0 && (
                    <button
                      type="button"
                      className="chat-settled-more-btn"
                      onClick={() => setSettledLimit((limit) => limit + 25)}
                    >
                      Show more ({remainingSettled})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {slimHoverCard}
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
