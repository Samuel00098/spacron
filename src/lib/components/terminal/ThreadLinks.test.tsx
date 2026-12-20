// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ThreadLinks from './ThreadLinks';
import type { StructuredSessionRecord } from '$lib/services/structured-chat/session-store';

const mock = vi.hoisted(() => ({ send: vi.fn(), link: vi.fn(), history: [] as { kind: string; text: string }[] }));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  findPaneForRecord: () => 8, linkThreads: mock.link, recordItemsSnapshot: () => mock.history,
}));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({ useStructuredAgentCatalog: () => [] }));
vi.mock('$lib/services/structured-chat/registry', () => ({
  getStructuredChat: () => ({ status: 'ready' }), sendStructuredChat: mock.send,
}));

it('keeps attachment separate from sending and displays the answer in the source', async () => {
  const source = { id: 'a', provider: 'codex' } as StructuredSessionRecord;
  const target = { ...source, id: 'b', title: 'Backend' };
  const attach = vi.fn();
  const ui = <ThreadLinks source={source} threads={[target]} attach={attach} fork={vi.fn()} busy={false} />;
  const view = render(ui);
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
