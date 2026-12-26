import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

export interface RectBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PopoverLayoutInput {
  anchor: RectBounds;
  bounds: RectBounds;
  preferredWidth: number;
  minWidth?: number;
  preferredHeight?: number;
  align?: 'left' | 'right';
  gap?: number;
}

export interface PopoverLayoutResult {
  style: CSSProperties;
  placement: 'above' | 'below';
}

const HOST_SELECTOR = '.side-chat-pane, .terminal-chat-view, .terminal-pane, .right-sidebar, .chat-mode-panel';

/**
 * Pure geometry for clamping an anchor-relative popover strictly inside its
 * host chat/sidebar pane and the viewport, shrinking width/height when narrow.
 */
export function computePopoverLayout({
  anchor,
  bounds,
  preferredWidth,
  minWidth = 200,
  preferredHeight = 360,
  align = 'right',
  gap = 8,
}: PopoverLayoutInput): PopoverLayoutResult {
  const availableWidth = Math.max(0, bounds.right - bounds.left);
  const width = availableWidth > 0
    ? Math.round(Math.min(preferredWidth, Math.max(Math.min(minWidth, availableWidth), availableWidth)))
    : preferredWidth;

  const idealLeft = align === 'right' ? anchor.right - width : anchor.left;
  const maxLeft = Math.max(bounds.left, bounds.right - width);
  const clampedLeft = Math.min(Math.max(idealLeft, bounds.left), maxLeft);
  const offsetLeft = Math.round(clampedLeft - anchor.left);

  const availableAbove = Math.max(0, anchor.top - gap - bounds.top);
  const availableBelow = Math.max(0, bounds.bottom - (anchor.bottom + gap));
  const flipBelow = availableAbove < Math.min(200, preferredHeight) && availableBelow > availableAbove + 40;
  const placement: 'above' | 'below' = flipBelow ? 'below' : 'above';
  const availableVertical = placement === 'above' ? availableAbove : availableBelow;
  const maxHeight = availableVertical > 0 ? Math.max(120, Math.floor(availableVertical)) : undefined;

  const style: CSSProperties = {
    width,
    maxWidth: availableWidth > 0 ? Math.round(availableWidth) : undefined,
    left: offsetLeft,
    right: 'auto',
    ...(placement === 'above'
      ? { bottom: `calc(100% + ${gap}px)`, top: 'auto' }
      : { top: `calc(100% + ${gap}px)`, bottom: 'auto' }),
    ...(maxHeight != null ? { maxHeight } : {}),
  };

  return { style, placement };
}

export interface UsePopoverLayoutOptions {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  preferredWidth: number;
  minWidth?: number;
  preferredHeight?: number;
  align?: 'left' | 'right';
  gap?: number;
  margin?: number;
}

/**
 * Keeps an absolutely-positioned composer popover (model picker, agent picker)
 * responsive and fully visible inside narrow sidebars, side chats, and split
 * main chat panes, updating live when the pane or window resizes.
 */
export function usePopoverLayout({
  open,
  anchorRef,
  preferredWidth,
  minWidth = 200,
  preferredHeight = 360,
  align = 'right',
  gap = 8,
  margin = 8,
}: UsePopoverLayoutOptions): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({});

  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const anchorEl = anchorRef.current;
      if (!anchorEl) return;
      const anchor = anchorEl.getBoundingClientRect();
      // JSDOM / detached elements report an all-zero rect: skip inline overrides.
      if (anchor.width === 0 && anchor.height === 0 && anchor.left === 0 && anchor.top === 0) {
        setStyle({});
        return;
      }
      const host = anchorEl.closest<HTMLElement>(HOST_SELECTOR);
      const hostRect = host?.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const hasHost = Boolean(hostRect && hostRect.width > 0 && hostRect.height > 0);
      const bounds: RectBounds = {
        left: (hasHost ? Math.max(0, hostRect!.left) : 0) + margin,
        right: (hasHost ? Math.min(vw, hostRect!.right) : vw) - margin,
        top: (hasHost ? Math.max(0, hostRect!.top) : 0) + margin,
        bottom: (hasHost ? Math.min(vh, hostRect!.bottom) : vh) - margin,
      };
      const result = computePopoverLayout({
        anchor,
        bounds,
        preferredWidth,
        minWidth,
        preferredHeight,
        align,
        gap,
      });
      setStyle(result.style);
    };

    measure();
    window.addEventListener('resize', measure);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(measure);
      const anchorEl = anchorRef.current;
      if (anchorEl) {
        observer.observe(anchorEl);
        const host = anchorEl.closest<HTMLElement>(HOST_SELECTOR);
        if (host) observer.observe(host);
      }
    }
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [open, anchorRef, preferredWidth, minWidth, preferredHeight, align, gap, margin]);

  return style;
}
