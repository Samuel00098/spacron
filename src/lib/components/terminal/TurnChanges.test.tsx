// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FileChange } from '$lib/services/terminal-chat-rich';
import { TurnChanges } from './TerminalChatRich';

vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel: vi.fn() }));
vi.mock('$lib/services/chat-highlight', () => ({ highlightLines: vi.fn(), languageForPath: () => null }));
afterEach(cleanup);

it('collapses the preview and opens recorded patches in the diff reviewer', () => {
  const files = ['one.txt', 'two.txt', 'three.txt', 'four.txt'].map((path) => ({
    path, added: 1, removed: 0, created: false, deleted: false,
  }));
  function changesFor(path: string): FileChange[] {
    return [{ path, kind: 'edit', added: 1, removed: 0, lines: [{ type: 'add', text: `Added to ${path}` }] }];
  }
  render(<TurnChanges files={files} changesFor={changesFor} onOpen={vi.fn()} />);

  expect(screen.queryByRole('button', { name: /four.txt/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 more file' }));
  fireEvent.click(screen.getByRole('button', { name: /four.txt/ }));
  const dialog = screen.getByRole('dialog', { name: 'Turn changes' });
  expect(within(dialog).getByText('Added to four.txt')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: /two.txt/ }));
  expect(within(dialog).getByText('Added to two.txt')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: /Changed 4 files/ }));
  expect(screen.queryByRole('button', { name: /one.txt/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(within(screen.getByRole('dialog')).getByText('Added to one.txt')).toBeTruthy();
});
