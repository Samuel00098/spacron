// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import ThreadLinks from './ThreadLinks';
import type { StructuredSessionRecord } from '$lib/services/structured-chat/session-store';

const mock = vi.hoisted(() => ({ send: vi.fn(), link: vi.fn(), history: [] as { kind: string; text: string }[] }));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  findPaneForRecord: () => 8, linkThreads: mock.link, recordItemsSnapshot: () => mock.history,
}));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({ useStructuredAgentCatalog: () => [
  { agent: 'codex', name: 'Codex', installed: true },
  { agent: 'claude', name: 'Claude Code', command: 'claude', installed: true },
] }));
vi.mock('$lib/services/structured-chat/registry', () => ({
  getStructuredChat: () => ({ status: 'ready' }), sendStructuredChat: mock.send,
}));

afterEach(cleanup);

it('filters threads by title and provider and restores them when the search is cleared', () => {
  const source = { id: 'a', provider: 'codex' } as StructuredSessionRecord;
  const threads = [
    { ...source, id: 'b', provider: 'claude', title: 'Alpha Notes' },
    { ...source, id: 'c', provider: 'codex', title: 'Backend' },
  ] as StructuredSessionRecord[];
  render(<ThreadLinks source={source} threads={threads} attach={vi.fn()} fork={vi.fn()} busy={false} />);
  const search = screen.getByLabelText('Search threads');

  expect(screen.getByText('@ Alpha Notes')).toBeTruthy();
  expect(screen.getByText('@ Backend')).toBeTruthy();

  fireEvent.change(search, { target: { value: 'aLpHa' } });
  expect(screen.getByText('@ Alpha Notes')).toBeTruthy();
  expect(screen.queryByText('@ Backend')).toBeNull();

  fireEvent.change(search, { target: { value: 'claude' } });
  expect(screen.getByText('@ Alpha Notes')).toBeTruthy();
  expect(screen.queryByText('@ Backend')).toBeNull();

  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.getByText('No matching threads')).toBeTruthy();
  expect(screen.queryByText('@ Alpha Notes')).toBeNull();

  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByText('@ Alpha Notes')).toBeTruthy();
  expect(screen.getByText('@ Backend')).toBeTruthy();
});

it('keeps a polite status mounted and focus in search as matches disappear and return', () => {
  const source = { id: 'a', provider: 'codex' } as StructuredSessionRecord;
  const target = { ...source, id: 'b', title: 'Backend' };
  const props = { source, attach: vi.fn(), fork: vi.fn(), busy: false };
  const view = render(<ThreadLinks {...props} threads={[target]} />);
  const search = screen.getByRole('searchbox', { name: 'Search threads' });
  const status = screen.getByRole('status');
  expect(status.getAttribute('aria-live')).toBe('polite');
  expect(status.textContent).toBe('');

  search.focus();
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.getByRole('status')).toBe(status);
  expect(status.textContent).toBe('No matching threads');
  expect(document.activeElement).toBe(search);

  fireEvent.change(search, { target: { value: 'back' } });
  expect(screen.getByRole('status')).toBe(status);
  expect(status.textContent).toBe('');
  expect(screen.getByText(/@ Backend/)).toBeTruthy();
  expect(document.activeElement).toBe(search);

  fireEvent.change(search, { target: { value: '' } });
  view.rerender(<ThreadLinks {...props} threads={[]} />);
  expect(status.textContent).toBe('No other threads yet');
});

it('keeps attachment separate from sending and displays the answer in the source', async () => {
  const source = { id: 'a', provider: 'codex' } as StructuredSessionRecord;
  const target = { ...source, id: 'b', title: 'Backend' };
  const attach = vi.fn();
  const ui = <ThreadLinks source={source} threads={[target]} attach={attach} fork={vi.fn()} busy={false} />;
  const view = render(ui);
  const picker = screen.getByLabelText('Continue with agent');
  fireEvent.keyDown(picker, { key: 'Enter' });
  expect(screen.getAllByRole('option')).toHaveLength(2);
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  fireEvent.keyDown(picker, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(screen.getByText('Continue in new thread'));
  expect(ui.props.fork).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude' }));
  fireEvent.click(screen.getByText(/@ Backend/));
  expect(attach).toHaveBeenCalledWith('b');
  expect(mock.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Ask'));
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Which route?' } });
  await act(async () => { fireEvent.click(screen.getByText('Send question')); });
  expect(mock.send).toHaveBeenCalledWith('codex', 8, expect.stringContaining('Which route?'));
  expect(mock.link).toHaveBeenCalledWith('a', ['b']);
  mock.history.push({ kind: 'user', text: mock.send.mock.calls[0][2] }, { kind: 'assistant', text: '/api/list' });
  view.rerender(<ThreadLinks {...ui.props} />);
  expect(screen.getByText('/api/list')).toBeTruthy();
});

it('names each row action after its thread, and asks the row that was clicked', () => {
  cleanup();
  const source = { id: 'a', provider: 'codex' } as StructuredSessionRecord;
  const threads = [
    { ...source, id: 'b', title: 'Alpha Notes' },
    { ...source, id: 'c', title: 'Backend' },
    { ...source, id: 'd' },
  ] as StructuredSessionRecord[];
  render(<ThreadLinks source={source} threads={threads} attach={vi.fn()} fork={vi.fn()} busy={false} />);

  expect(screen.getByRole('button', { name: 'Copy link to Alpha Notes' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Ask Alpha Notes' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy link to Untitled' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Ask Backend' }));
  expect(screen.getByLabelText('Question').getAttribute('placeholder')).toBe('Ask Backend');
});
