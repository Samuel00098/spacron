import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import { archiveStructuredRecord, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import './StandaloneChats.css';
import './ProjectListChats.css';

const MENU_EDGE_MARGIN = 12;
const MENU_GAP = 6;
const MENU_MIN_WIDTH = 216;
const MENU_MAX_WIDTH = 276;
const MENU_MAX_HEIGHT = 280;

/**
 * Compact archived-chats badge + portaled menu on a project row, matching the
 * Hidden chats menu on the standalone Chats section.
 */
export default function ProjectArchivedChatsButton({
  projectName,
  label,
  records,
  onRestored,
}: {
  projectName: string;
  label?: string;
  records: StructuredSessionRecord[];
  onRestored?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dropUp, setDropUp] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updatePlacement = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width === 0) {
      setOpen(false);
      return;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const menuWidth = Math.min(MENU_MAX_WIDTH, Math.max(MENU_MIN_WIDTH, Math.min(256, viewportW - MENU_EDGE_MARGIN * 2)));
    const left = Math.max(MENU_EDGE_MARGIN, Math.min(rect.right - menuWidth, viewportW - menuWidth - MENU_EDGE_MARGIN));

    const spaceBelow = viewportH - rect.bottom - MENU_EDGE_MARGIN - MENU_GAP;
    const spaceAbove = rect.top - MENU_EDGE_MARGIN - MENU_GAP;
    const measuredHeight = menuRef.current?.scrollHeight ?? 0;
    const needed = measuredHeight > 0 ? Math.min(MENU_MAX_HEIGHT, measuredHeight) : 180;
    const openUp = spaceBelow < needed && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(110, Math.min(MENU_MAX_HEIGHT, Math.floor(available)));

    setDropUp(openUp);
    setMenuStyle(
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

  useLayoutEffect(() => {
    if (!open) return;
    updatePlacement();
    const raf = window.requestAnimationFrame(updatePlacement);
    return () => window.cancelAnimationFrame(raf);
  }, [open, records.length, updatePlacement]);

  useEffect(() => {
    if (records.length === 0 && open) setOpen(false);
  }, [records.length, open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleViewportChange = () => updatePlacement();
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
  }, [open, updatePlacement]);

  if (records.length === 0) return null;

  function restoreOne(recordId: string) {
    archiveStructuredRecord(recordId, false);
    onRestored?.();
    if (records.length <= 1) setOpen(false);
  }

  function restoreAll() {
    for (const record of records) {
      archiveStructuredRecord(record.id, false);
    }
    onRestored?.();
    setOpen(false);
  }

  const menu = open && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={menuRef}
        className={`standalone-chats-hidden-menu${dropUp ? ' drop-up' : ''}`}
        role="menu"
        aria-label={`Archived chats in ${projectName}`}
        style={menuStyle}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="standalone-chats-hidden-menu-header">
          <div className="standalone-chats-hidden-menu-title">
            <span>Archived chats</span>
            <span className="standalone-chats-hidden-menu-badge">{records.length}</span>
          </div>
          {records.length > 1 && (
            <button
              type="button"
              className="standalone-chats-hidden-all-btn"
              role="menuitem"
              onClick={restoreAll}
            >
              Restore all
            </button>
          )}
        </div>
        <div className="standalone-chats-hidden-menu-list">
          {records.map((record) => {
            const title = record.title?.trim() || 'New thread';
            const preset = record.preset ?? commandForStructuredAgent(record.provider);
            const agent = getAgentDisplayName(preset) ?? record.provider;
            return (
              <button
                key={record.id}
                type="button"
                className="standalone-chats-hidden-item"
                role="menuitem"
                title={`Restore ${title} (${agent})`}
                onClick={() => restoreOne(record.id)}
              >
                <span className="project-list-chat-agent-mark" aria-hidden="true">
                  <AgentBrandMark command={preset} name={agent} />
                </span>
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
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${label ? 'standalone-chats-hidden-row-btn' : 'project-archived-chats-btn'}${open ? ' open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Archived chats in ${projectName} (${records.length})`}
        title={records.length === 1 ? '1 archived chat · Click to restore' : `${records.length} archived chats · Click to restore`}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="4" rx="1" />
          <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
        </svg>
        {label && <span>{label}</span>}
        <span className="standalone-chats-hidden-count">{records.length}</span>
      </button>
      {menu}
    </>
  );
}
