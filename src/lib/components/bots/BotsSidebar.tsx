import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import { loadBoolean, loadJson } from '$lib/utils/storage';
import { activeRemoteId, remoteTarget } from '$lib/stores/remoteWorkspace';
import {
  botHostState,
  bots,
  botsOpen,
  hiddenBotIds,
  latestRun,
  openBots,
  selectedBotId,
  selectedGroupId,
  setBotHidden,
  unhideAllBots,
  visibleBots,
} from '$lib/services/bots/bots';
import { botGroups, openGroup, refreshGroups } from '$lib/services/bots/groups';
import { BotAvatar, BotIcon, NEW_BOT } from './BotsPanel';
import './Bots.css';

const MENU_EDGE_MARGIN = 12;
const MENU_GAP = 6;
const MENU_MIN_WIDTH = 216;
const MENU_MAX_WIDTH = 276;
const MENU_MAX_HEIGHT = 280;

/** The Bots list in the sidebar, under Projects: outside every project. */
export default function BotsSidebar() {
  const list = useStore(bots);
  const hiddenIds = useStore(hiddenBotIds);
  useStore(activeRemoteId);
  useStore(remoteTarget);
  const open = useStore(botsOpen);
  const selected = useStore(selectedBotId);
  const state = useStore(botHostState);
  const groups = useStore(botGroups);
  const groupId = useStore(selectedGroupId);
  useEffect(() => { void refreshGroups().catch(() => {}); }, [open]);
  const [collapsed, setCollapsed] = useState(() => loadBoolean('spacron_bots_collapsed', true));
  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false);
  const [hiddenMenuDropUp, setHiddenMenuDropUp] = useState(false);
  const [hiddenMenuStyle, setHiddenMenuStyle] = useState<CSSProperties>({});

  const hiddenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const hiddenMenuRef = useRef<HTMLDivElement | null>(null);

  const mine = visibleBots(list).sort((a, b) => a.name.localeCompare(b.name));
  const hiddenSet = new Set(hiddenIds);
  const visibleMine = mine.filter((bot) => !hiddenSet.has(bot.id));
  const [pins, setPins] = useState<string[]>(() => {
    const stored = loadJson<unknown>('spacron_pinned_bots', []);
    return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : [];
  });
  function togglePin(id: string) {
    const next = pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id];
    setPins(next);
    try { localStorage.setItem('spacron_pinned_bots', JSON.stringify(next)); } catch { /* Current session only. */ }
  }
  const pinned = visibleMine.filter(bot => pins.includes(bot.id));
  const others = visibleMine.filter(bot => !pins.includes(bot.id));
  const hiddenMine = mine.filter((bot) => hiddenSet.has(bot.id));

  function expandSection() {
    setCollapsed(false);
    try { localStorage.setItem('spacron_bots_collapsed', 'false'); } catch { /* Live toggle still works. */ }
  }

  function toggle() {
    setCollapsed((current) => {
      try { localStorage.setItem('spacron_bots_collapsed', String(!current)); } catch { /* Live toggle still works. */ }
      return !current;
    });
  }

  function hideBot(botId: string) {
    setBotHidden(botId, true);
    if (open && selected === botId) {
      openBots(null);
    }
  }

  function unhideBot(botId: string) {
    setBotHidden(botId, false);
    if (collapsed) expandSection();
    if (hiddenMine.length <= 1) setHiddenMenuOpen(false);
  }

  function handleUnhideAll() {
    unhideAllBots(hiddenMine.map((bot) => bot.id));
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
    const sidebar = trigger.closest('.projects-sidebar-panel') ?? trigger.closest('.bots-sidebar');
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
        ? { position: 'fixed', left, bottom: viewportH - rect.top + MENU_GAP, width: menuWidth, maxHeight }
        : { position: 'fixed', left, top: rect.bottom + MENU_GAP, width: menuWidth, maxHeight },
    );
  }, []);

  useEffect(() => {
    if (hiddenMine.length === 0 && hiddenMenuOpen) {
      setHiddenMenuOpen(false);
    }
  }, [hiddenMine.length, hiddenMenuOpen]);

  useLayoutEffect(() => {
    if (!hiddenMenuOpen) return;
    updateHiddenMenuPlacement();
  }, [hiddenMenuOpen, hiddenMine.length, updateHiddenMenuPlacement]);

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

  const hiddenMenu = hiddenMenuOpen && hiddenMine.length > 0 && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={hiddenMenuRef}
        className={`bots-sidebar-hidden-menu${hiddenMenuDropUp ? ' drop-up' : ''}`}
        role="menu"
        aria-label="Hidden bots"
        style={hiddenMenuStyle}
      >
        <div className="bots-sidebar-hidden-menu-header">
          <div className="bots-sidebar-hidden-menu-title">
            <span>Hidden bots</span>
            <span className="bots-sidebar-hidden-menu-badge">{hiddenMine.length}</span>
          </div>
          {hiddenMine.length > 1 && (
            <button
              type="button"
              className="bots-sidebar-hidden-all-btn"
              role="menuitem"
              onClick={handleUnhideAll}
            >
              Unhide all
            </button>
          )}
        </div>
        <div className="bots-sidebar-hidden-menu-list">
          {hiddenMine.map((bot) => (
            <button
              key={bot.id}
              type="button"
              className="bots-sidebar-hidden-item"
              role="menuitem"
              title={`Unhide ${bot.name}`}
              onClick={() => unhideBot(bot.id)}
            >
              <span className="bots-sidebar-hidden-item-icon" aria-hidden="true">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </span>
              <BotAvatar avatar={bot.avatar} size={18} />
              <span className="bots-sidebar-hidden-item-label">{bot.name}</span>
            </button>
          ))}
        </div>
      </div>,
      document.body,
    )
    : null;

  return (
    <section className={`bots-sidebar${collapsed ? '' : ' is-open'}`} aria-label="Bots">
      <div className="bots-sidebar-heading">
        <button
          type="button"
          className="bots-sidebar-toggle bots-sidebar-toggle-full"
          aria-expanded={!collapsed}
          aria-controls="bots-sidebar-list"
          onClick={toggle}
          title={collapsed ? 'Expand Bots' : 'Collapse Bots'}
        >
          <span>Bots</span>
          {collapsed && visibleMine.length > 0 && <span className="sidebar-fold-count">{visibleMine.length}</span>}
        </button>
        <div className="bots-sidebar-heading-actions">
          {hiddenMine.length > 0 && (
            <button
              ref={hiddenTriggerRef}
              type="button"
              className={`bots-sidebar-hidden-btn${hiddenMenuOpen ? ' open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={hiddenMenuOpen}
              aria-label={`Hidden bots (${hiddenMine.length})`}
              title={hiddenMine.length === 1 ? '1 hidden bot · Click to unhide' : `${hiddenMine.length} hidden bots · Click to unhide`}
              onClick={() => setHiddenMenuOpen((prev) => !prev)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
                <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
                <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                <line x1="2" y1="2" x2="22" y2="22" />
              </svg>
              <span className="bots-sidebar-hidden-count">{hiddenMine.length}</span>
            </button>
          )}
          <button type="button" aria-label="New bot" title="New bot" onClick={() => openBots(NEW_BOT)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <button
            type="button"
            className="bots-sidebar-chevron-btn"
            aria-expanded={!collapsed}
            aria-controls="bots-sidebar-list"
            aria-label={collapsed ? 'Expand Bots' : 'Collapse Bots'}
            title={collapsed ? 'Expand Bots' : 'Collapse Bots'}
            onClick={toggle}
          >
            <svg className={collapsed ? '' : 'expanded'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
          </button>
        </div>
      </div>
      <div id="bots-sidebar-list" hidden={collapsed}>
        <button type="button" className={`bots-sidebar-row${open && !selected && !groupId ? ' active' : ''}`} onClick={() => openBots(null)}>
          <BotIcon size={13} /><span>All bots</span>
        </button>
        {groups.length > 0 && <div className="bots-shortcuts" role="group" aria-label="Groups">
          <span>Groups</span>
          {groups.map((g) => (
            <div key={g.id} className={`bots-sidebar-row-wrap${open && groupId === g.id ? ' active' : ''}`}>
              <button type="button" className={`bots-sidebar-row${open && groupId === g.id ? ' active' : ''}`} onClick={() => openGroup(g.id)} title={g.name}>
                <span aria-hidden="true">👥</span><span>{g.name}</span>
              </button>
            </div>
          ))}
        </div>}
        {[pinned, others].map((section, index) => section.length > 0 && (
          <div key={index} className={index === 0 ? 'bots-shortcuts bots-pinned' : undefined}>
            {index === 0 && <span>Pinned</span>}
            {section.map((bot) => {
              const run = latestRun(state, bot);
              const active = open && selected === bot.id;
              return (
                <div key={bot.id} className={`bots-sidebar-row-wrap${active ? ' active' : ''}`}>
                  <button type="button" className={`bots-sidebar-row${active ? ' active' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => openBots(bot.id)} title={bot.name}>
                    <span className="bots-sidebar-avatar">
                      <BotAvatar avatar={bot.avatar} size={20} />
                      {(run?.status === 'running' || (bot.enabled && bot.schedule !== 'manual')) && <span className={`bots-dot ${run?.status === 'running' ? 'running' : 'scheduled'}`} aria-hidden="true" />}
                    </span>
                    <span>{bot.name}</span>
                  </button>
                  <div className="bots-sidebar-row-actions">
                    <button type="button" aria-label={`${index === 0 ? 'Unpin' : 'Pin'} ${bot.name}`}
                      title={index === 0 ? 'Unpin bot' : 'Pin bot'} onClick={() => togglePin(bot.id)}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill={index === 0 ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
                        <path d="M8 3h8l-1 8 4 4H5l4-4zM12 15v7" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      aria-label={`Hide ${bot.name}`}
                      title="Hide bot"
                      onClick={() => hideBot(bot.id)}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68" />
                        <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61" />
                        <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                        <line x1="2" y1="2" x2="22" y2="22" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {hiddenMenu}
    </section>
  );
}
