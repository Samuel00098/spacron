// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import NewThreadWorkspaceBar from './NewThreadWorkspaceBar';

const disk = vi.hoisted(() => ({ trees: [] as string[] }));
vi.mock('$lib/react/useStore', () => ({ useStore: (value: unknown) => value }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: vi.fn(async () => ({ branch: 'thread/fix-login-abc123' })) }));
vi.mock('$lib/services/orchestrator/worktree-manager', () => ({
  mergeTaskWorktree: vi.fn(), listWorktreesOnDisk: vi.fn(async () => disk.trees),
}));
vi.mock('$lib/services/thread-worktree', () => ({ worktreeBranchVersion: 0 }));
const git = vi.hoisted(() => ({ info: { current: 'master', upstream: null as string | null, remote: ['origin/master'] } }));
vi.mock('$lib/stores/gitBranch', () => ({ get branchInfo() { return git.info; }, refreshBranches: vi.fn() }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/projectWorktrees', () => ({
  refreshProjectWorktrees: vi.fn(),
  worktreesByProject: { p: [
    { path: 'C:\\repo', branch: 'master', name: 'repo', is_main: true },
    { path: 'C:\\repo\\.spacron\\trees\\test', branch: 'test', name: 'test', is_main: false },
  ] },
}));

afterEach(() => { cleanup(); disk.trees = []; });

const show = (selectedPath: string | null, onSelectPath = vi.fn()) => render(
  <NewThreadWorkspaceBar
    project={{ id: 'p', name: 'repo', root_path: 'C:\\repo' }}
    selectedPath={selectedPath} onSelectPath={onSelectPath}
    newWorktree={false} onNewWorktreeChange={vi.fn()} preparing={false}
    newWorktreeBase={null} onNewWorktreeBaseChange={vi.fn()}
  />,
);
const picker = () => screen.getByTitle('Choose the worktree to work in');
const rows = () => screen.getAllByRole('option').map((row) => row.textContent);

it.each([[null, 'master'], ['C:/repo/.spacron/trees/test', 'test']])('names the checkout at %s', (path, branch) => {
  show(path);
  expect(picker().textContent).toContain(branch);
});

it("names and lists a chat's own worktree instead of the main branch", async () => {
  show('C:\\repo\\.spacron\\worktrees\\thread-fix-login-abc123');
  await screen.findByText(/thread\/fix-login-abc123/);
  fireEvent.click(picker());
  expect(rows()).toEqual(['thread/fix-login-abc123current', 'mastermain checkout', 'testworktree']);
});

it('marks only the picked worktree as current', () => {
  show('C:\\repo\\.spacron\\trees\\test');
  fireEvent.click(picker());
  expect(rows()).toEqual(['mastermain checkout', 'testcurrent']);
});

it('lists a worktree another chat made since the last open, and can pick it', async () => {
  const pick = vi.fn();
  const path = 'C:\\repo\\.spacron\\worktrees\\thread-fix-login-abc123';
  show(null, pick);
  fireEvent.click(picker());
  expect(rows()).toEqual(['mastercurrent', 'testworktree']);
  fireEvent.click(picker());
  disk.trees = [path];
  fireEvent.click(picker());
  await waitFor(() => expect(rows()).toEqual(['mastercurrent', 'testworktree', 'thread/fix-login-abc123worktree']));
  fireEvent.click(screen.getByText('thread/fix-login-abc123'));
  expect(pick).toHaveBeenCalledWith(path, 'thread/fix-login-abc123');
});

it("does not list a chat's own worktree twice", async () => {
  const path = 'C:\\repo\\.spacron\\worktrees\\thread-fix-login-abc123';
  disk.trees = [path];
  show(path);
  fireEvent.click(picker());
  await waitFor(() => expect(rows()).toEqual(['mastermain checkout', 'testworktree', 'thread/fix-login-abc123current']));
});

const showNew = (base: string | null, onBase = vi.fn()) => render(
  <NewThreadWorkspaceBar
    project={{ id: 'p', name: 'repo', root_path: 'C:\\repo' }}
    selectedPath={null} onSelectPath={vi.fn()}
    newWorktree onNewWorktreeChange={vi.fn()} preparing={false}
    newWorktreeBase={base} onNewWorktreeBaseChange={onBase}
  />,
);

it('lets a new worktree start from the local or the remote branch', async () => {
  const pick = vi.fn();
  showNew(null, pick);
  const trigger = screen.getByLabelText('Start the new worktree from');
  expect(trigger.textContent).toContain('From local master');
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByText('From remote origin/master'));
  expect(pick).toHaveBeenCalledWith('origin/master');
});

it('offers no remote start, and drops one picked before, when the branch is only local', () => {
  git.info = { current: 'master', upstream: null, remote: ['origin/other'] };
  const pick = vi.fn();
  showNew('origin/master', pick);
  expect(screen.queryByLabelText('Start the new worktree from')).toBeNull();
  expect(screen.getByText(/On send · from master/)).toBeTruthy();
  expect(pick).toHaveBeenCalledWith(null);
});
