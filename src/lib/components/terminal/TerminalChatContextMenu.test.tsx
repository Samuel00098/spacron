// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readTextFromClipboard: vi.fn<() => Promise<string>>(),
  readImageFromClipboard: vi.fn<() => Promise<{ bytes: Uint8Array; width: number; height: number } | null>>(),
  copyTextToClipboard: vi.fn<(text: string) => Promise<void>>(),
  showToast: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('$lib/utils/clipboard', () => ({
  readTextFromClipboard: mocks.readTextFromClipboard,
  readImageFromClipboard: mocks.readImageFromClipboard,
  copyTextToClipboard: mocks.copyTextToClipboard,
}));
vi.mock('$lib/stores/notification', () => ({ showToast: mocks.showToast }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: mocks.invoke }));

import TerminalChatContextMenu, {
  ComposerContextMenu,
  openComposerContextPoint,
  type ComposerContextPoint,
} from './TerminalChatContextMenu';

function ComposerHarness({
  initial = '',
  disabled = false,
  onPasteImage,
}: {
  initial?: string;
  disabled?: boolean;
  onPasteImage?: (image: { bytes: Uint8Array; width: number; height: number }) => void;
}) {
  const [value, setValue] = useState(initial);
  const [menu, setMenu] = useState<ComposerContextPoint | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  return (
    <div onContextMenu={(event) => setMenu(openComposerContextPoint(event, textareaRef.current))}>
      <textarea
        ref={textareaRef}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
      />
      <ComposerContextMenu
        point={menu}
        textareaRef={textareaRef}
        value={value}
        disabled={disabled}
        onChange={(next) => setValue(next)}
        onPasteImage={onPasteImage}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}

beforeEach(() => {
  mocks.readTextFromClipboard.mockReset();
  mocks.readImageFromClipboard.mockReset();
  mocks.copyTextToClipboard.mockReset();
  mocks.showToast.mockReset();
  mocks.invoke.mockReset();
  mocks.readTextFromClipboard.mockResolvedValue('');
  mocks.readImageFromClipboard.mockResolvedValue(null);
  mocks.copyTextToClipboard.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('ComposerContextMenu', () => {
  it('opens on right click and pastes clipboard text at the caret', async () => {
    mocks.readTextFromClipboard.mockResolvedValue('hello prompt');
    render(<ComposerHarness initial="start  end" />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.setSelectionRange(6, 6);

    fireEvent.contextMenu(textarea, { clientX: 200, clientY: 500 });

    const menu = screen.getByRole('menu', { name: 'Composer actions' });
    expect(menu).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: /Paste/i }));

    await waitFor(() => expect(textarea.value).toBe('start hello prompt end'));
    expect(screen.queryByRole('menu', { name: 'Composer actions' })).toBeNull();
  });

  it('replaces selected text when pasting and supports cut, copy, and select all', async () => {
    render(<ComposerHarness initial="fix the bug now" />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.setSelectionRange(4, 11);

    fireEvent.contextMenu(textarea, { clientX: 120, clientY: 300 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy/i }));
    await waitFor(() => expect(mocks.copyTextToClipboard).toHaveBeenCalledWith('the bug'));
    expect(textarea.value).toBe('fix the bug now');

    textarea.setSelectionRange(4, 12);
    fireEvent.contextMenu(textarea, { clientX: 120, clientY: 300 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Cut/i }));
    await waitFor(() => expect(textarea.value).toBe('fix now'));
    expect(mocks.copyTextToClipboard).toHaveBeenCalledWith('the bug ');

    fireEvent.contextMenu(textarea, { clientX: 120, clientY: 300 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Select all/i }));
    await waitFor(() => {
      expect(textarea.selectionStart).toBe(0);
      expect(textarea.selectionEnd).toBe('fix now'.length);
    });
  });

  it('falls back to pasting clipboard image when clipboard text is empty', async () => {
    const onPasteImage = vi.fn();
    const img = { bytes: new Uint8Array(16), width: 2, height: 2 };
    mocks.readTextFromClipboard.mockResolvedValue('');
    mocks.readImageFromClipboard.mockResolvedValue(img);

    render(<ComposerHarness onPasteImage={onPasteImage} />);
    const textarea = screen.getByRole('textbox');

    fireEvent.contextMenu(textarea, { clientX: 100, clientY: 400 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Paste/i }));

    await waitFor(() => expect(onPasteImage).toHaveBeenCalledWith(img));
  });
});

describe('TerminalChatContextMenu', () => {
  const base = { point: { x: 1, y: 1 }, commands: [], agents: [], onClose: () => {}, onFind: () => {}, onCommand: () => {}, onCopyContext: () => {}, canCopyText: true };
  afterEach(cleanup);

  it('copies a file only when opened on one', () => {
    const onCopyFile = vi.fn();
    const { rerender } = render(<TerminalChatContextMenu {...base} />);
    expect(screen.queryByText('Copy file')).toBeNull();
    rerender(<TerminalChatContextMenu {...base} onCopyFile={onCopyFile} />);
    fireEvent.click(screen.getByText('Copy file'));
    expect(onCopyFile).toHaveBeenCalledOnce();
  });

  it('sends text to a linked channel', () => {
    const onSendTo = vi.fn();
    render(<TerminalChatContextMenu {...base} sendTargets={[{ id: 'l1', label: '#dev on Slack' }]} onSendTo={onSendTo} />);
    fireEvent.click(screen.getByText('Send to #dev on Slack'));
    expect(onSendTo).toHaveBeenCalledWith('l1');
  });
});
