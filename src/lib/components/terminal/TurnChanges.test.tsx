// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FileChange } from '$lib/services/terminal-chat-rich';
import { useStore } from '$lib/react/useStore';
import { chatDiffReview } from '$lib/stores/chatDiffReview';
import { TurnChanges } from './TerminalChatRich';
import ChatDiffReview from './ChatDiffReview';
import StructuredChatContext from './StructuredChatContext';

vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel: vi.fn() }));
vi.mock('$lib/services/chat-highlight', () => ({ highlightLines: vi.fn(), languageForPath: () => null }));
afterEach(() => { cleanup(); chatDiffReview.set(null); });

it('collapses the preview and opens recorded patches in the diff reviewer', () => {
  const files = ['one.txt', 'two.txt', 'three.txt', 'four.txt'].map((path) => ({
    path, added: 1, removed: 0, created: false, deleted: false,
  }));
  function changesFor(path: string): FileChange[] {
    return [{ path, kind: 'edit', added: 1, removed: 0, lines: [{ type: 'add', text: `Added to ${path}` }] }];
  }
  function Fixture() {
    const review = useStore(chatDiffReview);
    return (
      <>
        <TurnChanges files={files} changesFor={changesFor} onOpen={vi.fn()} />
        <StructuredChatContext projectId={null} repoPath={null} projectName={null} busy={false}
          hidden={Boolean(review)} draftSources={[]} onOpenSource={vi.fn()} />
        {review && <aside aria-label="Right sidebar">
          <button onClick={() => chatDiffReview.set(null)}>Close sidebar</button>
          <ChatDiffReview review={review} />
        </aside>}
      </>
    );
  }
  render(<Fixture />);

  expect(screen.queryByRole('button', { name: /four.txt/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
  // Clicking a file row opens its inline diff dropdown instead of the diff sidebar.
  fireEvent.click(screen.getByRole('button', { name: /four.txt/ }));
  expect(screen.getByText('Added to four.txt')).toBeTruthy();
  expect(screen.queryByRole('complementary', { name: 'Right sidebar' })).toBeNull();
  expect(screen.getByRole('complementary', { name: 'Chat context' })).toBeTruthy();
  // Clicking the file row again collapses its inline diff dropdown.
  fireEvent.click(screen.getByRole('button', { name: /four.txt/ }));
  expect(screen.queryByText('Added to four.txt')).toBeNull();
  // Clicking "View changes" opens the diff reviewer sidebar.
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  const sidebar = screen.getByRole('complementary', { name: 'Right sidebar' });
  expect(within(sidebar).getByText('Added to one.txt')).toBeTruthy();
  expect(screen.queryByRole('complementary', { name: 'Chat context' })).toBeNull();
  fireEvent.click(within(sidebar).getByRole('button', { name: /two.txt/ }));
  expect(within(sidebar).getByText('Added to two.txt')).toBeTruthy();
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Close sidebar' }));
  expect(screen.getByRole('complementary', { name: 'Chat context' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Edited 4 files/ }));
  expect(screen.queryByRole('button', { name: /one.txt/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(within(screen.getByRole('complementary', { name: 'Right sidebar' })).getByText('Added to one.txt')).toBeTruthy();
});

it('labels files changed by a command, and keeps unclear ones out of the edited count', () => {
  const file = (path: string, extra = {}) => ({ path, added: 2, removed: 0, created: false, deleted: false, ...extra });
  const { rerender } = render(<TurnChanges files={[file('one.txt'), file('two.txt', { byCommand: true })]} unclear={[file('lock.json')]}
    changesFor={() => []} onOpen={vi.fn()} />);
  expect(screen.getByRole('button', { name: /Edited 2 files/ })).toBeTruthy();
  expect(screen.getAllByText('by command')).toHaveLength(1);
  const unclear = screen.getByRole('group', { name: 'Not sure who changed these' });
  expect(within(unclear).getByText(/1 more file changed, not sure who/)).toBeTruthy();
  expect(within(unclear).getByRole('button', { name: /lock.json/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  let review: unknown;
  chatDiffReview.subscribe((value) => { review = value; })();
  expect((review as { files: { path: string; unclear?: boolean }[] }).files.filter((entry) => entry.unclear).map((entry) => entry.path)).toEqual(['lock.json']);

  rerender(<TurnChanges past files={[file('one.txt', { byCommand: true }), file('node_modules/', { byCommand: true, count: 900 })]} changesFor={() => []} onOpen={vi.fn()} />);
  expect(screen.getByRole('button', { name: /Edited 1 file and 1 folder/ })).toBeTruthy();
  expect(screen.getByText(/worked out from the commands/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /node_modules.*900 files/ }));
  expect(screen.getByText(/only the number of changed files/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull();

  rerender(<TurnChanges files={[]} unclear={[file('lock.json')]} changesFor={() => []} onOpen={vi.fn()} />);
  expect(screen.getByRole('button', { name: /1 file changed, not sure who/ })).toBeTruthy();
  expect(screen.queryByText(/Edited/)).toBeNull();
});
