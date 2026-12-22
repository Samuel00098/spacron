import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import { chatSnoozeTimes } from '$lib/stores/chatViewSettings';
import { snoozeClock, snoozePresets, toLocalInput } from './chatRecency';
import './ChatSnoozeMenu.css';

const EDGE = 8;

/** The menu under a chat's clock button: when the chat should come back. */
export default function ChatSnoozeMenu({ anchor, title, onPick, onClose }: {
  anchor: HTMLElement;
  title: string;
  onPick: (until: number) => void;
  onClose: () => void;
}) {
  const times = useStore(chatSnoozeTimes);
  const [now] = useState(Date.now);
  const presets = snoozePresets(now, times);
  const [custom, setCustom] = useState<string | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Fixed and portaled, because the chat list scrolls and would clip it.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const at = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const below = at.bottom + 4;
    const top = below + height <= window.innerHeight - EDGE ? below : at.top - height - 4;
    const left = Math.min(at.right - width, window.innerWidth - width - EDGE);
    setPosition({ left: Math.max(EDGE, left), top: Math.max(EDGE, top) });
  }, [anchor, custom === null]);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || anchor.contains(target))) return;
      closeRef.current();
    };
    const close = () => closeRef.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor]);

  const customUntil = custom ? new Date(custom).getTime() : NaN;
  const customValid = customUntil > Date.now();

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      anchor.focus();
      return;
    }
    if (custom !== null || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const index = items.indexOf(document.activeElement as HTMLElement);
    items[(index + step + items.length) % items.length]?.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      className="chat-snooze-menu"
      role={custom === null ? 'menu' : 'dialog'}
      aria-label={`Snooze ${title}`}
      style={position ?? { left: 0, top: 0, visibility: 'hidden' }}
      onKeyDown={onKeyDown}
    >
      {custom === null ? (
        <>
          {presets.map((preset) => (
            <button key={preset.id} type="button" role="menuitem" onClick={() => onPick(preset.until)}>
              <span>{preset.label}</span>
              {preset.id !== 'indefinitely' && <time>{snoozeClock(preset.until, now)}</time>}
            </button>
          ))}
          <div className="chat-snooze-separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => setCustom(toLocalInput(presets.find((preset) => preset.id === 'tomorrow')!.until))}
          >
            <span>Custom…</span>
          </button>
        </>
      ) : (
        <form
          className="chat-snooze-custom"
          onSubmit={(event) => {
            event.preventDefault();
            if (customValid) onPick(customUntil);
          }}
        >
          <label>
            <span>Bring back on</span>
            <input
              type="datetime-local"
              autoFocus
              value={custom}
              min={toLocalInput(now)}
              onChange={(event) => setCustom(event.target.value)}
            />
          </label>
          <div className="chat-snooze-custom-actions">
            <button type="button" onClick={() => setCustom(null)}>Back</button>
            <button type="submit" className="is-primary" disabled={!customValid}>Snooze</button>
          </div>
        </form>
      )}
    </div>,
    document.body,
  );
}
