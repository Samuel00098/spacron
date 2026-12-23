import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ChatSnoozeMenu.css';

const EDGE = 8;

export interface ChatRowMenuItem {
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Draws a line above this item. */
  separated?: boolean;
}

/** Everything a chat row can do, opened with a right-click on the row. */
export default function ChatRowMenu({ title, at, returnFocus, items, onClose }: {
  title: string;
  at: { x: number; y: number };
  returnFocus: HTMLElement | null;
  items: ChatRowMenuItem[];
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Fixed and portaled, because the chat list scrolls and would clip it.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    setPosition({
      left: Math.max(EDGE, Math.min(at.x, window.innerWidth - menu.offsetWidth - EDGE)),
      top: Math.max(EDGE, Math.min(at.y, window.innerHeight - menu.offsetHeight - EDGE)),
    });
  }, [at]);

  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node | null)) closeRef.current();
    };
    const close = () => closeRef.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      returnFocus?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
        : index < 0 ? (step > 0 ? 0 : buttons.length - 1)
          : (index + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      className="chat-snooze-menu chat-row-menu"
      role="menu"
      tabIndex={-1}
      aria-label={`Options for ${title}`}
      style={position ?? { left: 0, top: 0, visibility: 'hidden' }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => [
        item.separated && <div key={`${item.label}-line`} className="chat-snooze-separator" role="separator" />,
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? 'is-danger' : undefined}
          disabled={item.disabled}
          onClick={() => { onClose(); item.onSelect(); }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {item.icon}
          </svg>
          <span>{item.label}</span>
        </button>,
      ])}
    </div>,
    document.body,
  );
}
