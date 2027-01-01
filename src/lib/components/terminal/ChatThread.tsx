import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MessageScroller, useMessageScroller, useMessageScrollerScrollable } from '@shadcn/react/message-scroller';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { formatDuration } from '$lib/services/orchestrator/turn-timing';
import { formatMessageTimestamp } from '$lib/services/terminal-chat-rich';
import { turnElapsed } from '$lib/services/chat-turns';
import { ToolGlyphIcon } from './TerminalChatToolRun';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import './ChatThread.css';

/*
 * The chat window, laid out the way shadcn/ui builds its own:
 * scroller > viewport > content > one item per row, with the "Scroll to end"
 * button beside the viewport. shadcn's headless scroller owns all scrolling: a
 * message you send moves to the top and its reply grows into the space below;
 * once that is full the view follows the end until the reader scrolls away.
 */

export interface ChatScrollerHandle {
  toEnd: () => void;
  toRow: (rowId: string) => void;
  /** Puts a row this far below the top of the view, at once. */
  place: (rowId: string, margin: number) => void;
}

function ScrollerBridge({ handle, viewport, hold, onAway }: { handle: React.RefObject<ChatScrollerHandle | null>; viewport: HTMLDivElement | null; hold: boolean; onAway: (away: boolean) => void }) {
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  const { end } = useMessageScrollerScrollable();
  const stopLanding = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    handle.current = {
      toEnd: () => { scrollToEnd(); },
      place: (rowId, margin) => { scrollToMessage(rowId, { align: 'start', behavior: 'auto', scrollMargin: margin }); },
      toRow: (rowId) => {
        stopLanding.current?.();
        scrollToMessage(rowId, { behavior: 'smooth', scrollMargin: 16 });
        if (!viewport) return;
        // Rows passed on the way get their real height only then, which moves the
        // target: land on it exactly, unless the reader scrolled away meanwhile.
        const stop = new AbortController();
        stopLanding.current = () => stop.abort();
        viewport.addEventListener('scrollend', () => {
          stop.abort();
          scrollToMessage(rowId, { behavior: 'auto', scrollMargin: 16 });
        }, { signal: stop.signal });
        for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
          viewport.addEventListener(type, () => stop.abort(), { signal: stop.signal, passive: true });
        }
      },
    };
    return () => { stopLanding.current?.(); handle.current = null; };
  }, [handle, scrollToEnd, scrollToMessage, viewport]);
  // Whether the reader was scrolled up when the chat was last on screen.
  const shownAway = useRef(false);
  useLayoutEffect(() => {
    if (viewport?.clientHeight) shownAway.current = end;
    onAway(end);
  }, [end, onAway, viewport]);
  // A hidden pane has no height, so the scroller cannot follow a reply in it.
  // Shown again, it returns to the end if that is where the reader left it.
  useEffect(() => {
    if (!viewport) return undefined;
    let returnToEnd = false;
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight) { returnToEnd = !shownAway.current; return; }
      if (!returnToEnd) return;
      returnToEnd = false;
      if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1) scrollToEnd({ behavior: 'auto' });
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport, scrollToEnd]);
  // Following the end pulls the conversation back down whenever a row or the
  // dock below gets shorter. While an agent works, stay put instead: leave the
  // difference empty under the last row until the next one fills it.
  const awayNow = useRef(end);
  awayNow.current = end;
  useEffect(() => {
    const thread = viewport?.querySelector<HTMLElement>('.terminal-chat-thread');
    if (!hold || !viewport || !thread) return undefined;
    let top: number | null = null;
    const release = () => { top = null; thread.style.minHeight = ''; };
    const observer = new ResizeObserver(() => {
      const height = viewport.clientHeight;
      if (!height) return;
      if (awayNow.current) { release(); return; }
      const held = top;
      thread.style.minHeight = '';
      const natural = viewport.scrollHeight;
      const gap = held == null ? 0 : held + height - natural;
      // More than a third of the view is a real collapse, not a flicker.
      if (held != null && gap > 0 && gap <= height / 3) {
        thread.style.minHeight = `${thread.offsetHeight + gap}px`;
        viewport.scrollTop = held;
      }
      top = viewport.scrollTop;
    });
    // The scroller follows a frame after the size change. Only a move forward is
    // the new place to keep: going back is the slide this undoes.
    const onScroll = () => { if (top != null) top = Math.max(top, viewport.scrollTop); };
    const onWheel = (event: WheelEvent) => { if (event.deltaY <= 0) release(); };
    observer.observe(viewport);
    observer.observe(thread);
    viewport.addEventListener('scroll', onScroll, { passive: true });
    viewport.addEventListener('wheel', onWheel, { passive: true });
    viewport.addEventListener('touchmove', release, { passive: true });
    viewport.addEventListener('keydown', release);
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('touchmove', release);
      viewport.removeEventListener('keydown', release);
      release();
    };
  }, [viewport, hold]);
  return null;
}

/** Where the reader left each chat, for as long as the app runs: the row at the top of the view, then the ones above it. */
const leftAt = new Map<string, { rows: string[]; offset: number }>();

const rowsIn = (viewport: HTMLElement) => [...viewport.querySelectorAll<HTMLElement>('.tcs-item[data-message-id]')];

function rememberPlace(key: string, viewport: HTMLElement): void {
  if (!viewport.clientHeight) return;
  if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 48) { leftAt.delete(key); return; }
  const top = viewport.getBoundingClientRect().top;
  const rows = rowsIn(viewport);
  const first = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
  if (first < 0) { leftAt.delete(key); return; }
  leftAt.set(key, {
    rows: rows.slice(Math.max(0, first - 20), first + 1).reverse().map((row) => row.dataset.messageId ?? ''),
    offset: rows[first].getBoundingClientRect().top - top,
  });
}

export function ChatScroller({
  placeKey, handle, viewportRef, contentRef, onAway, hold, structured, unread, needsYou = false, before, children,
}: {
  /** The chat whose reading place is kept while another one is on screen. */
  placeKey?: string;
  handle: React.RefObject<ChatScrollerHandle | null>;
  viewportRef: (el: HTMLDivElement | null) => void;
  contentRef: (el: HTMLDivElement | null) => void;
  /** True while there is more conversation below what is on screen. */
  onAway: (away: boolean) => void;
  /** An agent is working: the view must not slide back when something shrinks. */
  hold: boolean;
  structured: boolean;
  unread: number;
  /** True when a waiting approval or question is scrolled offscreen below. */
  needsYou?: boolean;
  /** Drawn beside the viewport (the message rail). */
  before?: React.ReactNode;
  /** `ChatItem`s only: the scroller treats every direct child as one row. */
  children: React.ReactNode;
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((el: HTMLDivElement | null) => { setViewport(el); viewportRef(el); }, [viewportRef]);
  useLayoutEffect(() => {
    if (!placeKey || !viewport) return undefined;
    // Read once a scroll rests: measuring while the chat is being swapped out
    // would make the browser lay the whole page out an extra time.
    let resting: number | undefined;
    const remember = () => { resting = undefined; rememberPlace(placeKey, viewport); };
    const scrolled = () => { window.clearTimeout(resting); resting = window.setTimeout(remember, 120); };
    viewport.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', scrolled);
      if (resting === undefined) return;
      window.clearTimeout(resting);
      remember();
    };
  }, [placeKey, viewport]);
  // Back to that place before the first paint. Runs after the scroller's own
  // effects, which start at the end, and again until the messages are in.
  const returnTo = useRef(placeKey ? leftAt.get(placeKey) : undefined);
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current || !viewport) return;
    const shown = rowsIn(viewport).filter((row) => row.dataset.messageId !== 'loading');
    const thread = shown[0]?.parentElement;
    if (!thread) return;
    opened.current = true;
    const place = returnTo.current;
    const id = place?.rows.find((rowId) => shown.some((row) => row.dataset.messageId === rowId));
    const row = id ? shown.find((item) => item.dataset.messageId === id) : undefined;
    const margin = place && id === place.rows[0] ? place.offset : 16;
    if (id) handle.current?.place(id, margin);
    // Rows get their real height as they come on screen, which moves the place
    // (or the end). Put it back before each of the first frames is painted.
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight || (row && !row.isConnected)) return;
      const off = row
        ? row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - margin
        : viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      if (Math.abs(off) > 1) viewport.scrollTop += off;
    });
    observer.observe(thread);
    observer.observe(viewport);
    const taken = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    const stop = () => {
      observer.disconnect();
      for (const type of taken) viewport.removeEventListener(type, stop);
    };
    for (const type of taken) viewport.addEventListener(type, stop, { passive: true });
    window.setTimeout(stop, 300);
  });
  return (
    <MessageScroller.Provider autoScroll>
      <ScrollerBridge handle={handle} viewport={viewport} hold={hold} onAway={onAway} />
      <MessageScroller.Root className="terminal-chat-transcript">
        {before}
        <MessageScroller.Viewport
          className="terminal-chat-scroll"
          ref={attachViewport}
          onPointerDown={(event) => {
            // Dragging the scrollbar is the reader taking over, like the wheel;
            // the scroller only listens for the wheel, touch and keys.
            const el = event.currentTarget;
            if (event.target === el) el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
          }}
          onClickCapture={(event) => {
            // Opening or closing steps is reading too: what was clicked stays
            // where it is instead of the view following the end.
            const toggle = (event.target as Element).closest('[aria-expanded]:not([aria-haspopup]), summary');
            if (toggle) event.currentTarget.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
          }}
        >
          <MessageScroller.Content className="terminal-chat-thread" data-structured={structured || undefined} ref={contentRef}>
            {children}
          </MessageScroller.Content>
        </MessageScroller.Viewport>
        <MessageScroller.Button
          className="tcs-end"
          data-needs-you={needsYou ? 'true' : undefined}
          behavior="auto"
          title={needsYou ? 'Jump to waiting question or approval' : `Scroll to end (${formatShortcutLabel('Ctrl+End')})`}
        >
          {needsYou && <span className="tcs-end-needs-dot" aria-hidden="true" />}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          {needsYou
            ? (unread > 0 ? `Needs you · ${unread} new` : 'Needs you · Jump to latest')
            : (unread > 0 ? (unread === 1 ? '1 new message' : `${unread} new messages`) : 'Scroll to end')}
        </MessageScroller.Button>
      </MessageScroller.Root>
    </MessageScroller.Provider>
  );
}

/** One row of the thread. `anchor`: a message just sent from here, which moves to the top. */
export function ChatItem({ rowId, anchor = false, from, children }: { rowId: string; anchor?: boolean; from?: 'user'; children: React.ReactNode }) {
  return <MessageScroller.Item className="tcs-item" messageId={rowId} scrollAnchor={anchor} data-from={from}>{children}</MessageScroller.Item>;
}

/** shadcn's Marker: a quiet line of status with an optional icon. */
export function Marker({ icon, shimmer, hidden, children }: { icon?: React.ReactNode; shimmer?: boolean; hidden?: boolean; children: React.ReactNode }) {
  return (
    <div className="tcs-marker" role="status" data-hidden={hidden || undefined}>
      {icon && <span className="tcs-marker-icon" aria-hidden="true">{icon}</span>}
      <span className={shimmer ? 'shimmer' : undefined}>{children}</span>
    </div>
  );
}

export function ChatStatus({ phase, agent, agentLabel, resuming, hidden }: {
  phase: 'connecting' | 'waiting' | 'thinking';
  agent: string | null | undefined;
  agentLabel: string;
  resuming: boolean;
  /** Keeps its space, so rows do not jump while a tool line says what is running. */
  hidden: boolean;
}) {
  if (phase === 'connecting') {
    return <Marker icon={<AgentBrandMark command={agent} name={agentLabel} />} shimmer>{resuming ? 'Resuming' : 'Starting'} {agentLabel} session</Marker>;
  }
  if (phase === 'waiting') return <Marker>Waiting for your answer</Marker>;
  return <Marker icon={<ToolGlyphIcon glyph="brain" />} shimmer hidden={hidden}>Thinking</Marker>;
}

/** "Working for 6s" while a turn runs; then "Worked for 2m 27s", which opens its steps. */
export function TurnHeader({ startedAt, endedAt, live, foldable, open, onToggle }: {
  startedAt: number | null;
  endedAt: number | null;
  live: boolean;
  foldable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const mountedAt = useRef(Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (live) {
    return <div className="tcs-turn">Working for {formatDuration(Math.max(0, now - (startedAt ?? mountedAt.current)))}</div>;
  }
  const elapsed = turnElapsed(startedAt, endedAt);
  if (elapsed == null && !foldable) return null;
  const label = elapsed == null ? 'Worked' : `Worked for ${formatDuration(elapsed)}`;
  const timestamp = endedAt != null && <span className="tcr-time tcr-skip-find">{formatMessageTimestamp(endedAt)}</span>;
  if (!foldable) return <div className="tcs-turn">{label}{timestamp}</div>;
  return (
    <div className="tcs-turn">
      <button type="button" aria-expanded={open} title={open ? 'Hide the steps' : 'Show the steps'} onClick={onToggle}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      </button>
      {timestamp}
    </div>
  );
}
