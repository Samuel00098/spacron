import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ChatSnoozeMenu.css';

const EDGE = 8;

export interface ChatRowMenuItem {
  label: string;
  icon: ReactNode;
  onSelect?: () => void;
  /** Opens this beside the item instead of closing the menu. */
  submenu?: ReactNode;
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
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [subPosition, setSubPosition] = useState<{ left: number; top: number } | null>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const submenu = items.find((item) => item.label === openSub && !item.disabled)?.submenu;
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

  // Beside the item that opened it, on whichever side has room.
  const subOpen = Boolean(submenu);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const sub = subRef.current;
    const opener = menu?.querySelector('[aria-expanded="true"]');
    if (!subOpen || !menu || !sub || !opener) return;
    const beside = menu.getBoundingClientRect();
    const right = beside.right + 4;
    const left = right + sub.offsetWidth <= window.innerWidth - EDGE ? right : beside.left - sub.offsetWidth - 4;
    const top = Math.min(opener.getBoundingClientRect().top - 5, window.innerHeight - sub.offsetHeight - EDGE);
    setSubPosition({ left: Math.max(EDGE, left), top: Math.max(EDGE, top) });
    sub.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    return () => setSubPosition(null);
  }, [subOpen]);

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
    const inSub = subRef.current?.contains(event.target as Node) ?? false;
    if (inSub && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      menuRef.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
      setOpenSub(null);
      return;
    }
    if (!inSub && event.key === 'ArrowRight' && (event.target as HTMLElement).getAttribute('aria-haspopup')) {
      event.preventDefault();
      (event.target as HTMLElement).click();
      return;
    }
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
    const buttons = [...((inSub ? subRef : menuRef).current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
      .filter((button) => inSub || !subRef.current?.contains(button));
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
          aria-haspopup={item.submenu ? 'menu' : undefined}
          aria-expanded={item.submenu ? openSub === item.label : undefined}
          onClick={() => {
            if (item.submenu) {
              setOpenSub((open) => (open === item.label ? null : item.label));
              return;
            }
            onClose();
            item.onSelect?.();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {item.icon}
          </svg>
          <span>{item.label}</span>
          {item.submenu && (
            <svg className="chat-row-menu-more" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="m6 4 4 4-4 4" />
            </svg>
          )}
        </button>,
      ])}
      {submenu && (
        <div
          ref={subRef}
          className="chat-snooze-menu chat-row-submenu"
          role="menu"
          aria-label={openSub ?? undefined}
          style={subPosition ?? { left: 0, top: 0, visibility: 'hidden' }}
        >
          {submenu}
        </div>
      )}
    </div>,
    document.body,
  );
}
