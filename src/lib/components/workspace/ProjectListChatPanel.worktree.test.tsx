// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type TerminalChatView from '../terminal/TerminalChatView';
import ProjectListChatPanel from './ProjectListChatPanel';

const h = vi.hoisted(() => ({
  create: vi.fn(async () => ({ path: '/repo/.spacron/worktrees/example', branch: 'example', baseBranch: 'master' })),
  move: vi.fn(async (_id: string, _path: string) => {}),
  send: vi.fn(), direct: vi.fn(), toast: vi.fn(),
}));
vi.mock('$lib/react/useStore', () => ({ useStore: (value: unknown) => value }));
vi.mock('$lib/stores/workspace', () => ({ projects: new Map([['p', { id: 'p', root_path: '/repo' }]]) }));
vi.mock('$lib/stores/gitBranch', () => ({
  branchInfo: { current: 'master', upstream: 'origin/master', remote: ['origin/master'] }, refreshBranches: vi.fn(),
}));
vi.mock('$lib/stores/chatNavigation', () => ({ projectListChat: { projectId: 'p', recordId: 'c' } }));
vi.mock('$lib/stores/chatViewSettings', () => ({ chatShowWorkspace: false }));
vi.mock('$lib/stores/notification', () => ({ showToast: h.toast }));
vi.mock('$lib/stores/projectWorktrees', () => ({
  refreshProjectWorktrees: vi.fn(),
  worktreesByProject: { p: [{ path: '/repo', branch: 'master', is_main: true }, { path: '/repo/.spacron/trees/test', branch: 'test' }] },
}));
vi.mock('$lib/stores/terminal', () => ({ getAgentDisplayName: () => 'Codex' }));
vi.mock('$lib/stores/defaultChat', () => ({}));
vi.mock('$lib/services/thread-worktree', () => ({ createThreadWorktree: h.create, worktreeBranchVersion: 0 }));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  structuredSessions: { c: { id: 'c', listChat: true, projectId: 'p', cwd: '/repo', provider: 'codex', access: 'ask' } },
  findPaneForRecord: () => -1, useStructuredSessionRecord: () => ({ lifecycle: 'ready' }),
}));
vi.mock('$lib/services/structured-chat/panes', () => ({ structuredChatUnread: {}, commandForStructuredAgent: () => 'codex' }));
vi.mock('$lib/services/structured-chat/defaults', () => ({}));
vi.mock('$lib/services/structured-chat/terminal-threads', () => ({ useTerminalThreadSessionId: () => null }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  busyChatsInFolder: () => [], virtualPaneForStandaloneRecord: () => -1,
  ensureStandaloneRecordStarted: async () => -1, hydrateStandaloneVirtualPane: vi.fn(),
  selectDraftCheckout: h.move, sendStandaloneStructuredMessage: h.send,
}));
vi.mock('./TerminalThreadHost', () => ({}));
vi.mock('./ChatMergeButton', () => ({ default: () => null }));
vi.mock('./ChatWorkspaceRow', () => ({ default: () => null }));
vi.mock('./ThreadPlace', () => ({ default: () => null }));
vi.mock('./ThreadTitle', () => ({ default: () => null }));
vi.mock('../terminal/LongChatWarning', () => ({ default: () => null }));
vi.mock('../terminal/TerminalChatView', () => ({
  default: ({ newThreadBar, lazyStart, onLazySend }: ComponentProps<typeof TerminalChatView>) => (
    <>{newThreadBar}<button onClick={() => lazyStart ? onLazySend!('Report', []).catch(() => {}) : h.direct()}>Send</button></>
  ),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('routes a ready agent through worktree creation on first send only', async () => {
  render(<ProjectListChatPanel />);
  fireEvent.click(screen.getByText('Current checkout'));
  fireEvent.click(await screen.findByText('New worktree'));
  expect(h.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(h.send).toHaveBeenCalledWith('c', 'Report', []));
  expect(h.create).toHaveBeenCalledTimes(1);
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ firstMessage: 'Report' }));
  expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('example'), 'success');
  expect(h.move).toHaveBeenCalledWith('c', '/repo/.spacron/worktrees/example');
  expect(h.move.mock.invocationCallOrder[0]).toBeLessThan(h.send.mock.invocationCallOrder[0]);
  expect(h.direct).not.toHaveBeenCalled();
});

it('starts the new worktree from the remote branch when that is picked', async () => {
  render(<ProjectListChatPanel />);
  fireEvent.click(screen.getByText('Current checkout'));
  fireEvent.click(await screen.findByText('New worktree'));
  fireEvent.click(await screen.findByText('From local master'));
  fireEvent.click(await screen.findByText('From remote origin/master'));
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ baseRef: 'origin/master' })));
});

it('does not deliver to the original agent if switching folders fails', async () => {
  h.move.mockRejectedValueOnce(new Error('Busy'));
  render(<ProjectListChatPanel />);
  fireEvent.click(screen.getByText('Current checkout'));
  fireEvent.click(await screen.findByText('New worktree'));
  fireEvent.click(screen.getByText('Send'));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Busy', 'error'));
  expect(h.send).not.toHaveBeenCalled();
  expect(h.direct).not.toHaveBeenCalled();
});

it('selects an existing checkout without creating a branch', async () => {
  render(<ProjectListChatPanel />);
  fireEvent.click(screen.getByText(/master/));
  fireEvent.click(screen.getByText('test'));
  await waitFor(() => expect(h.move).toHaveBeenCalledWith('c', '/repo/.spacron/trees/test'));
  expect(h.create).not.toHaveBeenCalled();
});
