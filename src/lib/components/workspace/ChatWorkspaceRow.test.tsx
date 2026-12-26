// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { notifyWorktreeBranchChanged } from '$lib/services/thread-worktree';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(async () => ({ branch: 'spacron/thread-a' })) }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: mocks.invoke }));
vi.mock('$lib/stores/projectWorktrees', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    worktreesByProject: writable({ p1: [
      { path: 'C:/repo', branch: 'master', is_main: true },
      { path: 'C:/repo/.spacron/trees/fix', branch: 'fix-login', is_main: false },
    ] }),
    refreshProjectWorktrees: vi.fn(),
  };
});

import ChatWorkspaceRow from './ChatWorkspaceRow';

const show = (cwd: string) => render(<ChatWorkspaceRow projectId="p1" projectRoot={'C:\\repo'} cwd={cwd} busy={false} />);
afterEach(cleanup);

it('shows the main checkout and its branch', () => {
  show('C:\\repo');
  expect(screen.getByText('Main checkout')).toBeTruthy();
  expect(screen.getByTitle('Branch: master')).toBeTruthy();
});

it('shows a project worktree and its branch', () => {
  show('C:\\repo\\.spacron\\trees\\fix');
  expect(screen.getByText('Worktree')).toBeTruthy();
  expect(screen.getByTitle('Branch: fix-login')).toBeTruthy();
});

it('asks git for the branch of a chat worktree instead of showing main', async () => {
  mocks.invoke.mockResolvedValueOnce({ branch: 'thread/initial-a1b2c3' });
  show('C:\\repo\\.spacron\\worktrees\\thread-a');
  expect(screen.getByText('Worktree')).toBeTruthy();
  expect(screen.queryByTitle('Branch: master')).toBeNull();
  expect(await screen.findByTitle('Branch: thread/initial-a1b2c3')).toBeTruthy();

  mocks.invoke.mockResolvedValueOnce({ branch: 'thread/login-fix-a1b2c3' });
  act(() => { notifyWorktreeBranchChanged(); });
  expect(await screen.findByTitle('Branch: thread/login-fix-a1b2c3')).toBeTruthy();
});
