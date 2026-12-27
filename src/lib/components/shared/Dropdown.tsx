import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '$lib/components/ui/button';
import { useDropdownAnchor } from '$lib/react/useDropdownAnchor';
import './Dropdown.css';

// Premium custom dropdown matching the app's picker language (see
// FloatingPromptBar target-picker): frosted popover, rounded items, accent
// active state. Replaces native <select> so menus feel consistent.
export type DropdownOption = {
  value: string;
  label: string;
  sublabel?: string;
  /** Hover text explaining the option (shown on the item and on the trigger while selected). */
  tooltip?: string;
  color?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
};

interface DropdownProps {
  options: DropdownOption[];
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  /** CSS selector for a container element to bound the dropdown within.
   *  When set, the menu will not extend past this element's edges. */
  boundarySelector?: string;
  /** Force the menu to open down or up, or let available space decide. */
  direction?: 'down' | 'up' | 'auto';
  /** Optional cap for compact contextual menus. */
  menuMaxHeight?: number;
  /** Extra class for a menu that needs context-specific styling. */
  menuClassName?: string;
  /** Disable hover tooltips for dropdowns embedded in chat surfaces. */
  disableTooltips?: boolean;
}

// Menu max-height (keep in sync with .dd-menu max-height in CSS).
const MENU_MAX = 260;

/** Widest a content-sized menu may grow. Past this a long option ellipsizes
 *  rather than the menu spanning half the window. */
const MENU_MAX_WIDTH = 420;

/** Gap kept between a menu and the window edge when it has to be nudged back
 *  inside. */
const EDGE_MARGIN = 16;

function menuBoundary(root: HTMLElement, selector?: string) {
  const requested = selector ? root.closest(selector) ?? document.querySelector(selector) : null;
  let clippedByInnerWrapper = false;
  for (let parent = root.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (parent.matches('.settings-panel') || (/(auto|scroll)/.test(overflowY) && parent.scrollHeight > parent.clientHeight)) {
      return { scrollPanel: clippedByInnerWrapper ? null : parent, boundary: parent };
    }
    if (parent === requested) break;
    if (/(hidden|clip)/.test(overflowX) || /(hidden|clip)/.test(overflowY)) clippedByInnerWrapper = true;
  }
  return { scrollPanel: null, boundary: requested };
}

export default function Dropdown({
  options,
  value,
  onChange,
  placeholder = 'Select…',
  ariaLabel = 'Select an option',
  searchPlaceholder,
  disabled = false,
  boundarySelector,
  direction = 'auto',
  menuMaxHeight = MENU_MAX,
  menuClassName,
  disableTooltips = false,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const term = searchPlaceholder && query.trim().toLowerCase();
  const visibleOptions = term
    ? options.filter(o => (o.label + ' ' + o.value).toLowerCase().includes(term))
    : options;
  const [dropUp, setDropUp] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const rootEl = useRef<HTMLDivElement | null>(null);
  const menuEl = useRef<HTMLDivElement | null>(null);
  const anchorName = useDropdownAnchor();

  const selected = options.find((o) => o.value === value) ?? null;

  /**
   * Menus in scroll panels share their clipping and move with their trigger.
   * Elsewhere, the body portal lets pickers open past short room toolbars.
   */
  const updatePlacement = useCallback(() => {
    if (!rootEl.current) return;
    const r = rootEl.current.getBoundingClientRect();
    const { scrollPanel, boundary } = menuBoundary(rootEl.current, boundarySelector);

    // Determine the bounding rect that constrains the menu.
    const bounds = boundary?.getBoundingClientRect();
    const topbar = boundary?.querySelector(':scope > .settings-topbar')?.getBoundingClientRect();
    const boundTop = Math.max(EDGE_MARGIN, (bounds?.top ?? 0) + EDGE_MARGIN, (topbar?.bottom ?? 0) + 6);
    const boundBottom = Math.min(window.innerHeight - 32, bounds ? bounds.bottom - 6 : Infinity);
    const maxWidth = Math.min(
      MENU_MAX_WIDTH,
      window.innerWidth - EDGE_MARGIN * 2,
      bounds ? bounds.width - EDGE_MARGIN * 2 : Infinity,
    );

    // Anchored to the selector itself, above or below it — including in the
    // chat composer, where a menu opens right at the picker that was clicked.
    const topBase = r.bottom + 6;
    const below = boundBottom - topBase;
    const topAnchor = r.top;
    const above = topAnchor - boundTop;
    const boundedMenuMaxHeight = Math.max(60, Math.min(MENU_MAX, menuMaxHeight));
    const willDropUp = direction === 'up'
      ? true
      : direction === 'down'
        ? (below < 60 && above > below)
        : (below < Math.min(boundedMenuMaxHeight, 180) && above > below);
    setDropUp(willDropUp);

    const available = willDropUp ? above : below;
    const maxHeight = Math.max(0, Math.min(boundedMenuMaxHeight, available - (willDropUp ? 6 : 0)));
    const next: CSSProperties = {
      position: scrollPanel ? 'absolute' : 'fixed',
      left: scrollPanel ? 0 : anchorName ? 'anchor(left)' : r.left,
      positionAnchor: scrollPanel ? undefined : anchorName,
      positionVisibility: !scrollPanel && anchorName ? 'anchors-visible' : undefined,
      // The trigger's width is the menu's FLOOR, not its size. An option list is
      // routinely wider than the control that opens it — the mobile panel's
      // resolution picker is a 116px "864p" trigger whose options read
      // "Sharpest · slowest" — and pinning the menu to the trigger collapsed
      // every one of those labels to an ellipsis. Sizing to content and only
      // then clamping (see the layout effect below) keeps a wide list readable
      // without ever making a menu narrower than it used to be.
      minWidth: r.width,
      width: 'max-content',
      maxWidth: Math.max(r.width, maxWidth),
      maxHeight,
    };
    if (scrollPanel) {
      next[willDropUp ? 'bottom' : 'top'] = 'calc(100% + 6px)';
    } else if (willDropUp) {
      next.bottom = anchorName ? 'calc(anchor(top) + 6px)' : window.innerHeight - topAnchor + 6;
    } else {
      next.top = anchorName ? 'calc(anchor(bottom) + 6px)' : topBase;
    }
    setMenuStyle(next);
  }, [anchorName, boundarySelector, direction, menuMaxHeight]);

  /**
   * Second placement pass. The menu sizes to its content, so its real width is
   * only knowable once it has rendered — which is also the moment it can be
   * clamped back inside the window or boundary. A menu opened near the right edge
   * (a picker in the right utility drawer, say) right-aligns with its trigger and
   * grows inward instead of running off-screen.
   *
   * `useLayoutEffect`, so the corrected position is the first one painted. The
   * width guard makes this converge: the second run computes the same `left`
   * and returns the previous style object unchanged.
   */
  useLayoutEffect(() => {
    if (!open || !menuEl.current || !rootEl.current) return;
    const menu = menuEl.current.getBoundingClientRect();
    const anchor = rootEl.current.getBoundingClientRect();
    if (menu.width === 0) return;

    let minLeft = EDGE_MARGIN;
    let maxRight = window.innerWidth - EDGE_MARGIN;
    const bounds = menuBoundary(rootEl.current, boundarySelector).boundary?.getBoundingClientRect();
    if (bounds) {
      minLeft = Math.max(minLeft, bounds.left + EDGE_MARGIN);
      maxRight = Math.min(maxRight, bounds.right - EDGE_MARGIN);
    }

    let left = anchor.left;
    if (left + menu.width > maxRight) {
      left = Math.min(anchor.right - menu.width, maxRight - menu.width);
    }
    left = Math.max(minLeft, left);

    const offset = Math.round((left - anchor.left) * 2) / 2;
    const inset = menuStyle.position === 'absolute' ? offset : anchorName ? `calc(anchor(left) + (${offset}px))` : left;
    setMenuStyle((prev) => prev.left === inset ? prev : { ...prev, left: inset });
  }, [anchorName, open, menuStyle, boundarySelector]);

  function toggle() {
    if (disabled) return;
    if (!open) updatePlacement();
    setOpen((o) => !o);
  }

  function choose(option: DropdownOption) {
    if (option.disabled) return;
    onChange?.(option.value);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  function onKeydown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && !open) {
      e.preventDefault();
      updatePlacement();
      setOpen(true);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        updatePlacement();
        setOpen(true);
        return;
      }
      const enabled = visibleOptions.filter((o) => !o.disabled);
      if (enabled.length === 0) return;
      const idx = enabled.findIndex((o) => o.value === value);
      const next =
        e.key === 'ArrowDown'
          ? enabled[Math.min(enabled.length - 1, idx + 1)]
          : enabled[Math.max(0, idx - 1)];
      if (next) onChange?.(next.value);
    }
  }

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: PointerEvent) => {
      const target = e.target as Node;
      // The menu is portaled outside `rootEl`, so it must be checked separately —
      // otherwise clicking an option would register as an outside click and close
      // the menu before the selection fires.
      if (rootEl.current?.contains(target)) return;
      if (menuEl.current?.contains(target)) return;
      setOpen(false);
    };
    const reposition = () => updatePlacement();
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && menuEl.current?.contains(target)) return;
      const anchor = rootEl.current?.getBoundingClientRect();
      if (!anchor) return;
      setMenuStyle((prev) => prev.bottom !== undefined
        ? { ...prev, left: anchor.left, bottom: window.innerHeight - anchor.top + 6 }
        : { ...prev, left: anchor.left, top: anchor.bottom + 6 });
    };
    document.addEventListener('pointerdown', handlePointer, true);
    if (!anchorName && menuStyle.position !== 'absolute') window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', reposition);
    return () => {
      document.removeEventListener('pointerdown', handlePointer, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', reposition);
    };
  }, [anchorName, menuStyle.position, open, updatePlacement]);

  return (
    <div className="dropdown" ref={rootEl} style={{ anchorName }}>
      <Button
        type="button"
        className={`dd-trigger${open ? ' open' : ''}`}
        variant="field"
        size="field"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={disableTooltips ? undefined : selected?.tooltip}
        onClick={toggle}
        onKeyDown={onKeydown}
      >
        {selected?.color && <span className="dd-dot" style={{ background: selected.color }}></span>}
        {selected?.icon && <span className="dd-icon">{selected.icon}</span>}
        <span className={`dd-value${!selected ? ' placeholder' : ''}`}>
          {selected?.label ?? placeholder}
        </span>
        <svg
          className="dd-chevron"
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </Button>

      {open &&
        createPortal(
          <div
            ref={menuEl}
            className={`dd-menu${dropUp ? ' drop-up' : ''}${menuStyle.position === 'absolute' ? ' dd-menu-in-panel' : ''}${menuClassName ? ` ${menuClassName}` : ''}`}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              rootEl.current?.querySelector('button')?.focus();
            }}
          >
            {searchPlaceholder && (
              <input type="search" autoFocus className="dd-search" aria-label={searchPlaceholder}
                placeholder={searchPlaceholder} value={query} onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    menuEl.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    const first = visibleOptions.find(o => !o.disabled);
                    if (first) choose(first);
                  }
                }} />
            )}
            {term && !visibleOptions.length && <span className="dd-item">No matches</span>}
            {visibleOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`dd-item${option.value === value ? ' active' : ''}`}
                disabled={option.disabled}
                role="option"
                title={disableTooltips ? undefined : option.tooltip}
                aria-selected={option.value === value}
                onClick={() => choose(option)}
              >
                {option.color && <span className="dd-dot" style={{ background: option.color }}></span>}
                {option.icon && <span className="dd-icon">{option.icon}</span>}
                <span className="dd-item-label">{option.label}</span>
                {option.sublabel && <span className="dd-item-sub">{option.sublabel}</span>}
                <svg
                  className="dd-check"
                  aria-hidden="true"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
            ))}
          </div>,
          menuStyle.position === 'absolute' && rootEl.current ? rootEl.current : document.body,
        )}
    </div>
  );
}
