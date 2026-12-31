import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SlashCommand } from '$lib/services/terminal-chat-rich';
import type { ChatExportFormat } from '$lib/services/chat-export';
import { allowAsText, findPastedKeys, securePastedKeys, type KeyHost } from '$lib/services/pasted-keys';
import { showToast } from '$lib/stores/notification';
import { copyTextToClipboard, readImageFromClipboard, readTextFromClipboard } from '$lib/utils/clipboard';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';

export type ChatMenuAgent = { command: string; name: string };
export type ChatMenuPoint = { x: number; y: number };
export type ComposerContextPoint = ChatMenuPoint & {
  selectionStart: number;
  selectionEnd: number;
};

export function openComposerContextPoint(
  event: React.MouseEvent,
  textarea: HTMLTextAreaElement | null,
): ComposerContextPoint {
  event.preventDefault();
  event.stopPropagation();
  const length = textarea?.value.length ?? 0;
  return {
    x: event.clientX,
    y: event.clientY,
    selectionStart: textarea?.selectionStart ?? length,
    selectionEnd: textarea?.selectionEnd ?? length,
  };
}

type Props = {
  point: ChatMenuPoint | null;
  commands: SlashCommand[];
  agents: ChatMenuAgent[];
  commandDisabled?: boolean;
  copyTextLabel?: string;
  canCopyText?: boolean;
  onClose: () => void;
  onFind: () => void;
  onCommand: (command: SlashCommand) => void;
  onHandOff?: () => void;
  onCopyText?: () => void;
  /** Set when the menu was opened on a file. */
  onCopyFile?: () => void;
  /** Linked Discord, Slack and Telegram channels the text can be sent to. */
  sendTargets?: { id: string; label: string }[];
  onSendTo?: (id: string) => void;
  onCopyContext: () => void;
  onExport?: (format: ChatExportFormat) => void;
};


/** Context actions for the transcript view, portaled so fixed positioning follows the window. */
export default function TerminalChatContextMenu({
  point,
  commands,
  agents,
  commandDisabled = false,
  copyTextLabel = 'Copy text',
  canCopyText = false,
  onClose,
  onFind,
  onCommand,
  onCopyText,
  onCopyFile,
  sendTargets = [],
  onSendTo,
  onCopyContext,
  onExport,
}: Props) {
  return (
    <TerminalActionsMenu point={point} label="Chat actions" onClose={onClose}>
      <MenuButton icon="search" shortcut={formatShortcutLabel('Ctrl+F')} onClick={onFind}>Find in chat</MenuButton>
      <div className="terminal-chat-context-menu-separator" />
      {onCopyText && (
        <MenuButton icon="copy" shortcut={formatShortcutLabel('Ctrl+C')} disabled={!canCopyText} onClick={onCopyText}>
          {copyTextLabel}
        </MenuButton>
      )}
      {onCopyFile && (
        <MenuButton icon="copy" title="Paste it into a folder or another app" onClick={onCopyFile}>Copy file</MenuButton>
      )}
      <MenuButton icon="copy" onClick={onCopyContext}>Copy Context</MenuButton>
      {canCopyText && onSendTo && sendTargets.length > 0 && (
        <>
          <div className="terminal-chat-context-menu-separator" />
          <div className="terminal-chat-context-menu-list">
            {sendTargets.map((target) => (
              <MenuButton key={target.id} icon="handoff" onClick={() => onSendTo(target.id)}>Send to {target.label}</MenuButton>
            ))}
          </div>
        </>
      )}
      {onExport && (
        <>
          <div className="terminal-chat-context-menu-separator" />
          <MenuButton icon="export" title="Opens in any browser. Saved in Documents, without API keys." onClick={() => onExport('html')}>Export as web page</MenuButton>
          <MenuButton icon="export" title="Plain text with formatting marks. Saved in Documents, without API keys." onClick={() => onExport('md')}>Export as Markdown</MenuButton>
        </>
      )}
    </TerminalActionsMenu>
  );
}

function TerminalActionsMenu({ point, label, onClose, children }: {
  point: ChatMenuPoint | null;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!point) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [point, onClose]);

  useLayoutEffect(() => {
    if (!point || !menuRef.current) {
      setCoords(null);
      return;
    }
    const rect = menuRef.current.getBoundingClientRect();
    const width = rect.width || 244;
    const height = rect.height || 200;
    const left = point.x + width > window.innerWidth - 8
      ? Math.max(8, window.innerWidth - width - 8)
      : Math.max(8, point.x);
    const top = point.y + height > window.innerHeight - 8
      ? Math.max(8, point.y - height)
      : Math.max(8, point.y);
    setCoords({ left, top });
  }, [point]);

  if (!point || typeof document === 'undefined') return null;
  const left = coords?.left ?? Math.max(8, Math.min(point.x, window.innerWidth - 252));
  const top = coords?.top ?? Math.max(8, Math.min(point.y, window.innerHeight - 200));

  return createPortal(
    <div
      ref={menuRef}
      className="terminal-chat-context-menu"
      role="menu"
      aria-label={label}
      style={{ left, top }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}

export function ComposerContextMenu({
  point,
  textareaRef,
  value,
  disabled = false,
  keyHost,
  keyReadable = true,
  onChange,
  onPasteImage,
  onClose,
}: {
  point: ComposerContextPoint | null;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  disabled?: boolean;
  keyHost?: KeyHost;
  keyReadable?: boolean;
  onChange: (next: string, caret: number) => void;
  onPasteImage?: (image: { bytes: Uint8Array; width: number; height: number }) => Promise<void> | void;
  onClose: () => void;
}) {
  const from = point ? Math.min(point.selectionStart, point.selectionEnd) : 0;
  const to = point ? Math.max(point.selectionStart, point.selectionEnd) : 0;
  const hasSelection = to > from;
  const selectedText = hasSelection ? value.slice(from, to) : '';

  const focusRange = (start: number, end: number) => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    requestAnimationFrame(() => {
      try {
        el.setSelectionRange(start, end);
      } catch {
        /* ignore if unmounted or disabled */
      }
    });
  };

  async function handlePaste() {
    onClose();
    if (disabled) return;
    let text = '';
    try {
      text = await readTextFromClipboard();
    } catch {
      text = '';
    }
    if (text) {
      let inserted = text;
      const keys = findPastedKeys(text);
      if (keys.length) {
        if (!keyReadable) {
          allowAsText(keys.map((key) => key.value));
          showToast('That looks like an API key, and it is now in your message as plain text.', 'warning', 9000, false, undefined, {
            hint: 'Not everyone in this chat can open private files, so the key could not be kept out of it.',
          });
        } else {
          try {
            inserted = await securePastedKeys(text, keys, keyHost);
          } catch (error) {
            allowAsText(keys.map((key) => key.value));
            showToast('The API key could not be kept private, so it was not pasted.', 'error', 9000, false, undefined, {
              hint: 'Paste it again to add it as plain text.',
              details: String(error),
            });
            return;
          }
        }
      }
      const current = textareaRef.current?.value ?? value;
      const safeFrom = Math.min(from, current.length);
      const safeTo = Math.min(to, current.length);
      const next = current.slice(0, safeFrom) + inserted + current.slice(safeTo);
      const nextCaret = safeFrom + inserted.length;
      onChange(next, nextCaret);
      focusRange(nextCaret, nextCaret);
      return;
    }
    if (onPasteImage) {
      const image = await readImageFromClipboard();
      if (image) {
        await onPasteImage(image);
        textareaRef.current?.focus();
        return;
      }
    }
    showToast('Clipboard is empty', 'info', 2000);
    textareaRef.current?.focus();
  }

  async function handleCut() {
    onClose();
    if (disabled || !hasSelection) return;
    try {
      await copyTextToClipboard(selectedText);
    } catch {
      showToast('Could not copy text', 'error', 3000);
      return;
    }
    const current = textareaRef.current?.value ?? value;
    const safeFrom = Math.min(from, current.length);
    const safeTo = Math.min(to, current.length);
    const next = current.slice(0, safeFrom) + current.slice(safeTo);
    onChange(next, safeFrom);
    focusRange(safeFrom, safeFrom);
  }

  async function handleCopy() {
    onClose();
    if (!hasSelection) return;
    try {
      await copyTextToClipboard(selectedText);
    } catch {
      showToast('Could not copy text', 'error', 3000);
    }
    focusRange(from, to);
  }

  function handleSelectAll() {
    onClose();
    const length = textareaRef.current?.value.length ?? value.length;
    focusRange(0, length);
  }

  return (
    <TerminalActionsMenu point={point} label="Composer actions" onClose={onClose}>
      <MenuButton icon="paste" shortcut={formatShortcutLabel('Ctrl+V')} disabled={disabled} onClick={() => void handlePaste()}>
        Paste
      </MenuButton>
      <MenuButton icon="cut" shortcut={formatShortcutLabel('Ctrl+X')} disabled={disabled || !hasSelection} onClick={() => void handleCut()}>
        Cut
      </MenuButton>
      <MenuButton icon="copy" shortcut={formatShortcutLabel('Ctrl+C')} disabled={!hasSelection} onClick={() => void handleCopy()}>
        Copy
      </MenuButton>
      <div className="terminal-chat-context-menu-separator" />
      <MenuButton icon="selectAll" shortcut={formatShortcutLabel('Ctrl+A')} disabled={!value.length} onClick={handleSelectAll}>
        Select all
      </MenuButton>
    </TerminalActionsMenu>
  );
}

export type TerminalSelectionTarget = { id: number; label: string; view: 'Chat' | 'Terminal' };

export function TerminalSelectionMenu({ point, targets, onClose, onCopy, onSend }: {
  point: ChatMenuPoint;
  targets: TerminalSelectionTarget[];
  onClose: () => void;
  onCopy: () => void;
  onSend: (id: number) => void;
}) {
  const picker = useRef<HTMLDivElement>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    picker.current?.querySelector('button')?.focus();
  }, [choosing]);

  return (
    <TerminalActionsMenu point={point} label={choosing ? 'Choose an agent' : 'Terminal selection actions'} onClose={onClose}>
      <div ref={picker} onKeyDown={(event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(picker.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        if (!buttons.length) return;
        event.preventDefault();
        event.stopPropagation();
        const current = buttons.findIndex((button) => button === document.activeElement);
        const next = event.key === 'Home' ? 0
          : event.key === 'End' ? buttons.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }}>
        {choosing ? (
          <>
            <MenuButton icon="handoff" onClick={() => setChoosing(false)}>Back</MenuButton>
            <div className="terminal-chat-context-menu-list">
              {targets.map(({ id, label, view }) => (
                <MenuButton key={id} icon="agent" shortcut={view} title={label} onClick={() => onSend(id)}>
                  {label}
                </MenuButton>
              ))}
            </div>
          </>
        ) : (
          <>
            <MenuButton icon="copy" onClick={onCopy}>Copy</MenuButton>
            <MenuButton icon="handoff" arrow disabled={!targets.length}
              title={targets.length ? undefined : 'Open an agent chat or terminal first'}
              onClick={() => setChoosing(true)}>
              Send to agent
            </MenuButton>
          </>
        )}
      </div>
    </TerminalActionsMenu>
  );
}

type MenuIconName = 'search' | 'play' | 'handoff' | 'copy' | 'paste' | 'cut' | 'selectAll' | 'command' | 'agent' | 'export';

function MenuButton({
  icon,
  shortcut,
  arrow = false,
  disabled = false,
  title,
  onClick,
  children,
}: {
  icon: MenuIconName;
  shortcut?: string;
  arrow?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="terminal-chat-context-menu-item"
      disabled={disabled}
      title={title}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <MenuIcon name={icon} />
      <span className="terminal-chat-context-menu-label">{children}</span>
      {shortcut && <span className="terminal-chat-context-menu-shortcut">{shortcut}</span>}
      {arrow && <span className="terminal-chat-context-menu-arrow">›</span>}
    </button>
  );
}

function MenuIcon({ name }: { name: MenuIconName }) {
  const paths: Record<MenuIconName, React.ReactNode> = {
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    play: <path d="M7 4.8v14.4L19 12 7 4.8Z" fill="currentColor" stroke="none" />,
    handoff: <><rect x="3.5" y="4.5" width="17" height="12" rx="2" /><path d="M8 20h8M12 16.5V20M8 9h8M8 12.5h5" /></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
    paste: <><rect x="8" y="3" width="8" height="4" rx="1" /><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" /></>,
    cut: <><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /><path d="M8.4 15.6 18 6M15.6 15.6 6 6" /></>,
    selectAll: <><rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 2.5" /><path d="M8.5 9.5h7M8.5 14.5h7" /></>,
    command: <><path d="M8 4a3 3 0 1 0 0 6h8a3 3 0 1 0-3-3v10a3 3 0 1 0 3-3H8a3 3 0 1 0 3 3V7a3 3 0 1 0-3 3" /></>,
    export: <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M4 17v3h16v-3" />,
    agent: <><circle cx="12" cy="8" r="3.2" /><path d="M5 20c.8-3.5 3.1-5.2 7-5.2s6.2 1.7 7 5.2" /></>,
  };
  return <svg className="terminal-chat-context-menu-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
