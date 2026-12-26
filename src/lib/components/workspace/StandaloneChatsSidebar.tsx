import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import {
  dismissStandaloneChat,
  selectedStandaloneChatId,
  showStandaloneStructuredChat,
  standaloneChatOpen,
} from '$lib/stores/chatNavigation';
import {
  listStandaloneStructuredRecords,
  structuredSessions,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import { migrateLegacyStandaloneChats } from '$lib/services/structured-chat/standalone-structured';
import PinIcon from '$lib/components/shared/PinIcon';
import ProjectArchivedChatsButton from './ProjectArchivedChatsButton';
import ProjectListChatRows, { type ChatRowsProps } from './ProjectListChatRows';
import './StandaloneChats.css';
import './ProjectListChats.css';

const MENU_EDGE_MARGIN = 12;
const MENU_GAP = 6;
const MENU_MIN_WIDTH = 216;
const MENU_MAX_WIDTH = 276;
const MENU_MAX_HEIGHT = 280;

export type StandaloneChatsSidebarProps = Omit<ChatRowsProps, 'hideChat'>;

export default function StandaloneChatsSidebar({ searching, ...rows }: StandaloneChatsSidebarProps) {
  const allSessions = useStore(structuredSessions);
  const open = useStore(standaloneChatOpen);
  const selectedId = useStore(selectedStandaloneChatId);

  useEffect(() => {
    migrateLegacyStandaloneChats();
  }, []);

  const allThreads = listStandaloneStructuredRecords(allSessions, { includeHidden: true });
  const archivedThreads = Object.values(allSessions)
    .filter(record => record.standalone && record.archived && !record.side && !record.arenaMetrics)
    .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt));
  const visibleThreads = allThreads.filter((record) => !record.hidden);
  const hiddenThreads = Object.values(allSessions).filter((record) =>
    record.hidden && (record.standalone || record.listChat) && !record.side && !record.archived && !record.arenaMetrics);

  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false);
  const [hiddenMenuDropUp, setHiddenMenuDropUp] = useState(false);
  const [hiddenMenuStyle, setHiddenMenuStyle] = useState<CSSProperties>({});

  const hiddenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const hiddenMenuRef = useRef<HTMLDivElement | null>(null);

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
    if (hiddenThreads.length <= 1) setHiddenMenuOpen(false);
  }

  function unhideAllChats() {
    for (const record of hiddenThreads) {
      updateStandaloneStructuredRecord(record.id, { hidden: false });
    }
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
    const sidebar = trigger.closest('.projects-sidebar-panel');
    const sideLeft = (sidebar?.getBoundingClientRect().right ?? rect.right) + MENU_GAP;
    const sideWidth = viewportW - sideLeft - MENU_EDGE_MARGIN;
    if (sideWidth >= MENU_MIN_WIDTH) {
      const maxHeight = Math.min(MENU_MAX_HEIGHT, viewportH - 2 * MENU_EDGE_MARGIN);
      const alignBottom = rect.top + maxHeight > viewportH - MENU_EDGE_MARGIN;
      setHiddenMenuDropUp(alignBottom);
      setHiddenMenuStyle({
        position: 'fixed', left: sideLeft, width: Math.min(256, sideWidth), maxHeight,
        ...(alignBottom
          ? { bottom: Math.max(MENU_EDGE_MARGIN, Math.min(viewportH - rect.bottom, viewportH - maxHeight - MENU_EDGE_MARGIN)) }
          : { top: Math.max(MENU_EDGE_MARGIN, rect.top) }),
      });
      return;
    }

    // Narrow windows may have no space beside the sidebar.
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
            const title = record.title?.trim() || 'New thread';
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
                {record.pinned && <PinIcon variant="mark" size={12} label="Pinned" />}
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
      <div id="standalone-chats-list" className="standalone-chats-list">
        {!rows.records.length && !hiddenThreads.length && (
          <p className="standalone-chats-empty">Click + above to start a new chat.</p>
        )}
        <ProjectListChatRows searching={searching} {...rows} hideChat={hideChat} />
        {archivedThreads.length > 0 && !searching && (
          <div className="standalone-chats-hidden-bar">
            <ProjectArchivedChatsButton projectName="No Project" records={archivedThreads} label="Archived chats" />
          </div>
        )}
        {hiddenThreads.length > 0 && !searching && (
          <div className="standalone-chats-hidden-bar">
            <button
              ref={hiddenTriggerRef}
              type="button"
              className={`standalone-chats-hidden-row-btn${hiddenMenuOpen ? ' open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={hiddenMenuOpen}
              onClick={() => setHiddenMenuOpen((prev) => !prev)}
            >
              <span>Hidden chats</span>
              <span className="chat-bucket-count">{hiddenThreads.length}</span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="m6 4 4 4-4 4" />
              </svg>
            </button>
          </div>
        )}
      </div>
      {hiddenMenu}
    </section>
  );
}
