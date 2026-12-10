import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import {
  closeStandaloneChat,
  selectedStandaloneChatId,
  showStandaloneStructuredChat,
  standaloneChatOpen,
  startStandaloneStructuredChat,
} from '$lib/stores/chatNavigation';
import {
  listStandaloneStructuredRecords,
  structuredSessions,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import { migrateLegacyStandaloneChats, removeStandaloneStructuredChat } from '$lib/services/structured-chat/standalone-structured';
import { loadBoolean } from '$lib/utils/storage';
import MoveChatPicker from './MoveChatPicker';
import './StandaloneChats.css';
import './ProjectListChats.css';

const MENU_EDGE_MARGIN = 12;
const MENU_GAP = 6;
const MENU_MIN_WIDTH = 216;
const MENU_MAX_WIDTH = 276;
const MENU_MAX_HEIGHT = 280;

export default function StandaloneChatsSidebar() {
  const allSessions = useStore(structuredSessions);
  const open = useStore(standaloneChatOpen);
  const selectedId = useStore(selectedStandaloneChatId);

  useEffect(() => {
    migrateLegacyStandaloneChats();
  }, []);

  const allThreads = listStandaloneStructuredRecords(allSessions, { includeHidden: true });
  const visibleThreads = allThreads.filter((record) => !record.hidden);
  const hiddenThreads = allThreads.filter((record) => record.hidden);

  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => loadBoolean('spacron_chats_collapsed', true));
  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false);
  const [hiddenMenuDropUp, setHiddenMenuDropUp] = useState(false);
  const [hiddenMenuStyle, setHiddenMenuStyle] = useState<CSSProperties>({});

  const hiddenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const hiddenMenuRef = useRef<HTMLDivElement | null>(null);

  function expandSection() {
    setCollapsed(false);
    try { localStorage.setItem('spacron_chats_collapsed', 'false'); } catch { /* Live toggle still works. */ }
  }

  function toggleCollapsed() {
    setCollapsed((current) => {
      try { localStorage.setItem('spacron_chats_collapsed', String(!current)); } catch { /* Live toggle still works. */ }
      return !current;
    });
  }

  function hideChat(recordId: string) {
    const nextVisible = visibleThreads.find((entry) => entry.id !== recordId) ?? null;
    updateStandaloneStructuredRecord(recordId, { hidden: true });
    if (renaming === recordId) setRenaming(null);
    if (deleting === recordId) setDeleting(null);
    if (open && selectedId === recordId) {
      if (nextVisible) showStandaloneStructuredChat(nextVisible.id);
      else closeStandaloneChat();
    }
  }

  function unhideChat(recordId: string) {
    updateStandaloneStructuredRecord(recordId, { hidden: false });
    if (collapsed) expandSection();
    if (hiddenThreads.length <= 1) setHiddenMenuOpen(false);
  }

  function unhideAllChats() {
    for (const record of hiddenThreads) {
      updateStandaloneStructuredRecord(record.id, { hidden: false });
    }
    if (collapsed) expandSection();
    setHiddenMenuOpen(false);
  }

  const updateHiddenMenuPlacement = useCallback(() => {
    const trigger = hiddenTriggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width === 0) {
      setHiddenMenuOpen(false);
      return;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const menuWidth = Math.min(MENU_MAX_WIDTH, Math.max(MENU_MIN_WIDTH, Math.min(256, viewportW - MENU_EDGE_MARGIN * 2)));
    const left = Math.max(MENU_EDGE_MARGIN, Math.min(rect.right - menuWidth, viewportW - menuWidth - MENU_EDGE_MARGIN));

    const spaceBelow = viewportH - rect.bottom - MENU_EDGE_MARGIN - MENU_GAP;
    const spaceAbove = rect.top - MENU_EDGE_MARGIN - MENU_GAP;
    const measuredHeight = hiddenMenuRef.current?.scrollHeight ?? 0;
    const needed = measuredHeight > 0 ? Math.min(MENU_MAX_HEIGHT, measuredHeight) : 180;
    const openUp = spaceBelow < needed && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(110, Math.min(MENU_MAX_HEIGHT, Math.floor(available)));

    setHiddenMenuDropUp(openUp);
    setHiddenMenuStyle(
      openUp
        ? {
            position: 'fixed',
            left,
            bottom: viewportH - rect.top + MENU_GAP,
            width: menuWidth,
            maxHeight,
          }
        : {
            position: 'fixed',
            left,
            top: rect.bottom + MENU_GAP,
            width: menuWidth,
            maxHeight,
          },
    );
  }, []);

  useEffect(() => {
    if (hiddenThreads.length === 0 && hiddenMenuOpen) {
      setHiddenMenuOpen(false);
    }
  }, [hiddenThreads.length, hiddenMenuOpen]);

  useLayoutEffect(() => {
    if (!hiddenMenuOpen) return;
    updateHiddenMenuPlacement();
  }, [hiddenMenuOpen, hiddenThreads.length, updateHiddenMenuPlacement]);

  useEffect(() => {
    if (!hiddenMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (hiddenTriggerRef.current?.contains(target)) return;
      if (hiddenMenuRef.current?.contains(target)) return;
      setHiddenMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setHiddenMenuOpen(false);
      hiddenTriggerRef.current?.focus();
    };

    const handleViewportChange = (event: Event) => {
      if (event.type === 'scroll' && event.target instanceof Node && hiddenMenuRef.current?.contains(event.target)) {
        return;
      }
      updateHiddenMenuPlacement();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [hiddenMenuOpen, updateHiddenMenuPlacement]);

  const hiddenMenu = hiddenMenuOpen && hiddenThreads.length > 0 && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={hiddenMenuRef}
        className={`standalone-chats-hidden-menu${hiddenMenuDropUp ? ' drop-up' : ''}`}
        role="menu"
        aria-label="Hidden chats"
        style={hiddenMenuStyle}
      >
        <div className="standalone-chats-hidden-menu-header">
          <div className="standalone-chats-hidden-menu-title">
            <span>Hidden chats</span>
            <span className="standalone-chats-hidden-menu-badge">{hiddenThreads.length}</span>
          </div>
          {hiddenThreads.length > 1 && (
            <button
              type="button"
              className="standalone-chats-hidden-all-btn"
              role="menuitem"
              onClick={unhideAllChats}
            >
              Unhide all
            </button>
          )}
        </div>
        <div className="standalone-chats-hidden-menu-list">
          {hiddenThreads.map((record) => {
            const title = record.title?.trim() || 'New chat';
            const working = record.lifecycle === 'working';
            return (
              <button
                key={record.id}
                type="button"
                className="standalone-chats-hidden-item"
                role="menuitem"
                title={`Unhide ${title}`}
                onClick={() => unhideChat(record.id)}
              >
                <span className="standalone-chats-hidden-item-icon" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </span>
                {working && <span className="standalone-chat-working" aria-label="Thinking" />}
                {record.pinned && <span className="standalone-chat-pin" aria-label="Pinned">⌖</span>}
                <span className="standalone-chats-hidden-item-label">{title}</span>
              </button>
            );
          })}
        </div>
      </div>,
      document.body,
    )
    : null;

  return (
    <section className="standalone-chats-sidebar" aria-label="Chats">
      <div className="standalone-chats-heading">
        <button
          type="button"
          className="standalone-chats-toggle"
          aria-expanded={!collapsed}
          aria-controls="standalone-chats-list"
          onClick={toggleCollapsed}
          title={collapsed ? 'Expand Chats' : 'Collapse Chats'}
        >
          <svg className={collapsed ? '' : 'expanded'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="m9 5 7 7-7 7" />
          </svg>
          <span>Chats</span>
          {collapsed && visibleThreads.length > 0 && <span className="sidebar-fold-count">{visibleThreads.length}</span>}
        </button>
        <div className="standalone-chats-heading-actions">
          {hiddenThreads.length > 0 && (
            <button
              ref={hiddenTriggerRef}
              type="button"
              className={`standalone-chats-hidden-btn${hiddenMenuOpen ? ' open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={hiddenMenuOpen}
              aria-label={`Hidden chats (${hiddenThreads.length})`}
              title={hiddenThreads.length === 1 ? '1 hidden chat · Click to unhide' : `${hiddenThreads.length} hidden chats · Click to unhide`}
              onClick={() => setHiddenMenuOpen((prev) => !prev)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
                <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
                <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                <line x1="2" y1="2" x2="22" y2="22" />
              </svg>
              <span className="standalone-chats-hidden-count">{hiddenThreads.length}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              expandSection();
              startStandaloneStructuredChat();
            }}
            aria-label="New chat"
            title="New chat"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
      </div>
      <div id="standalone-chats-list" className="standalone-chats-list" hidden={collapsed}>
        {!visibleThreads.length && !hiddenThreads.length && (
          <p className="standalone-chats-empty">Start a conversation before opening a project.</p>
        )}
        {visibleThreads.map((record) => {
          const title = record.title?.trim() || 'New chat';
          const active = open && selectedId === record.id;
          const working = record.lifecycle === 'working';
          return (
            <div key={record.id} className={`standalone-chat-row${active ? ' active' : ''}`}>
              {renaming === record.id ? (
                <input
                  className="standalone-chat-rename"
                  autoFocus
                  aria-label="Chat name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onBlur={() => {
                    const clean = name.trim();
                    if (clean) updateStandaloneStructuredRecord(record.id, { title: clean, titleAuto: false });
                    setRenaming(null);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') {
                      const clean = name.trim();
                      if (clean) updateStandaloneStructuredRecord(record.id, { title: clean, titleAuto: false });
                      setRenaming(null);
                    }
                    if (event.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="standalone-chat-select"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => showStandaloneStructuredChat(record.id)}
                  title={title}
                >
                  {working && <span className="standalone-chat-working" aria-label="Thinking" />}
                  {record.pinned && <span className="standalone-chat-pin" aria-label="Pinned">⌖</span>}
                  <span>{title}</span>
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
                  <span>Delete this chat?</span>
                  <button type="button" onClick={() => setDeleting(null)}>Cancel</button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => {
                      void removeStandaloneStructuredChat(record.id).then(() => {
                        const remaining = listStandaloneStructuredRecords();
                        if (selectedId === record.id || !open || !remaining.length) {
                          const next = remaining[0];
                          if (next) showStandaloneStructuredChat(next.id);
                          else startStandaloneStructuredChat();
                        }
                      });
                      setDeleting(null);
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
      {hiddenMenu}
    </section>
  );
}
