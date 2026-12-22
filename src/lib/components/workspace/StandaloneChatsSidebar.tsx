import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import {
  dismissStandaloneChat,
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
import { migrateLegacyStandaloneChats } from '$lib/services/structured-chat/standalone-structured';
import { loadBoolean } from '$lib/utils/storage';
import { useSettingsStore } from '$lib/stores/zustand/settings';
import { findShortcutKeys } from '$lib/stores/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import ProjectListChatRows, { type ChatRowsProps } from './ProjectListChatRows';
import './StandaloneChats.css';
import './ProjectListChats.css';

const MENU_EDGE_MARGIN = 12;
const MENU_GAP = 6;
const MENU_MIN_WIDTH = 216;
const MENU_MAX_WIDTH = 276;
const MENU_MAX_HEIGHT = 280;

export interface StandaloneChatsSidebarProps extends Omit<ChatRowsProps, 'hideChat'> {
  onToggleGroupByProject?: () => void;
  scopedProjectId?: string | null;
  scopedProjectName?: string | null;
}

export default function StandaloneChatsSidebar({
  searching,
  onToggleGroupByProject,
  scopedProjectId,
  scopedProjectName,
  ...rows
}: StandaloneChatsSidebarProps) {
  const allSessions = useStore(structuredSessions);
  const open = useStore(standaloneChatOpen);
  const selectedId = useStore(selectedStandaloneChatId);
  const shortcuts = useSettingsStore((s) => s.userShortcuts);
  const newStandaloneKey = formatShortcutLabel(findShortcutKeys(shortcuts, 'newStandaloneChat'));

  useEffect(() => {
    migrateLegacyStandaloneChats();
  }, []);

  const allThreads = listStandaloneStructuredRecords(allSessions, { includeHidden: true });
  const visibleThreads = allThreads.filter((record) => !record.hidden);
  const hiddenThreads = allThreads.filter((record) => record.hidden);

  const [folded, setCollapsed] = useState(() => loadBoolean('spacron_chats_collapsed', false));
  const collapsed = !searching && folded;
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
    if (open && selectedId === recordId) {
      if (nextVisible) showStandaloneStructuredChat(nextVisible.id);
      else dismissStandaloneChat();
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
          className="standalone-chats-toggle standalone-chats-toggle-full"
          aria-expanded={!collapsed}
          aria-controls="standalone-chats-list"
          disabled={searching}
          onClick={toggleCollapsed}
          title={searching ? 'Matching chats' : collapsed ? 'Expand Chats' : 'Collapse Chats'}
        >
          <span>Chats</span>
          {collapsed && rows.records.length > 0 && <span className="sidebar-fold-count">{rows.records.length}</span>}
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
          {onToggleGroupByProject && (
            <button
              type="button"
              className={`standalone-chats-group-btn${rows.groupByProject ? ' active' : ''}`}
              aria-pressed={Boolean(rows.groupByProject)}
              aria-label={rows.groupByProject ? 'Ungroup chats by project' : 'Group chats by project'}
              title={rows.groupByProject ? 'Flat inbox view' : 'Group by project'}
              onClick={onToggleGroupByProject}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
              </svg>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              expandSection();
              if (scopedProjectId && rows.onCreateProjectChat) {
                rows.onCreateProjectChat(scopedProjectId);
              } else {
                startStandaloneStructuredChat();
              }
            }}
            aria-label={scopedProjectName ? `New chat in ${scopedProjectName}` : 'New chat'}
            title={
              scopedProjectName
                ? `New chat in ${scopedProjectName}`
                : newStandaloneKey
                  ? `New No Project chat (${newStandaloneKey})`
                  : 'New No Project chat'
            }
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
          {!searching && (
            <button
              type="button"
              className="standalone-chats-chevron-btn"
              aria-expanded={!collapsed}
              aria-controls="standalone-chats-list"
              aria-label={collapsed ? 'Expand Chats' : 'Collapse Chats'}
              title={collapsed ? 'Expand Chats' : 'Collapse Chats'}
              onClick={toggleCollapsed}
            >
              <svg className={collapsed ? '' : 'expanded'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m9 5 7 7-7 7" />
              </svg>
            </button>
          )}
        </div>
      </div>
      <div id="standalone-chats-list" className="standalone-chats-list" hidden={collapsed}>
        {!rows.records.length && !hiddenThreads.length && (
          <p className="standalone-chats-empty">Start a new chat or pick a project from the filter above.</p>
        )}
        <ProjectListChatRows searching={searching} {...rows} hideChat={hideChat} />
      </div>
      {hiddenMenu}
    </section>
  );
}
