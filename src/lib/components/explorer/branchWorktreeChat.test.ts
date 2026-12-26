import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), chatTrees: vi.fn(), chat: vi.fn(), show: vi.fn(), note: vi.fn(),
}));
vi.mock('$lib/stores/projectWorktrees', () => ({ refreshProjectWorktrees: mocks.refresh }));
vi.mock('$lib/components/workspace/chatWorkspace', () => ({ listChatTrees: mocks.chatTrees }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({ emptyOrNewProjectListChat: mocks.chat }));
vi.mock('$lib/stores/chatNavigation', () => ({ showProjectListChat: mocks.show }));
vi.mock('$lib/stores/defaultChat', () => ({ noteProjectChatShown: mocks.note }));

import { findBranchWorktree, openChatInWorktree } from './branchWorktreeChat';

const row = (path: string, branch: string, extra = {}) => ({ path, branch, is_main: false, missing: false, ...extra });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.refresh.mockResolvedValue([]);
  mocks.chatTrees.mockResolvedValue([]);
});

it('finds a project worktree by its branch', async () => {
  mocks.refresh.mockResolvedValue([row('/r', 'fix', { is_main: true }), row('/r/.spacron/trees/fix', 'fix')]);
  expect(await findBranchWorktree('p', '/r', 'fix')).toBe('/r/.spacron/trees/fix');
});

it('falls back to worktrees made for chats, even when the project list fails', async () => {
  mocks.refresh.mockRejectedValue(new Error('offline'));
  mocks.chatTrees.mockResolvedValue([row('/r/.spacron/worktrees/a', 'thread/a')]);
  expect(await findBranchWorktree('p', '/r', 'thread/a')).toBe('/r/.spacron/worktrees/a');
});

it('offers nothing for a deleted folder or a worktree made elsewhere', async () => {
  mocks.refresh.mockResolvedValue([row('/r/.spacron/trees/gone', 'gone', { missing: true })]);
  expect(await findBranchWorktree('p', '/r', 'gone')).toBeNull();
  expect(await findBranchWorktree('p', '/r', 'outside')).toBeNull();
});

it('opens a chat in the worktree folder', () => {
  mocks.chat.mockReturnValue({ id: 'c1' });
  openChatInWorktree('p', '/r/.spacron/trees/fix');
  expect(mocks.chat).toHaveBeenCalledWith('p', '/r/.spacron/trees/fix');
  expect(mocks.show).toHaveBeenCalledWith('p', 'c1');
});
