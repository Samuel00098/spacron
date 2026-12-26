// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import NewThreadWorkspaceBar from './NewThreadWorkspaceBar';

vi.mock('$lib/react/useStore', () => ({ useStore: (value: unknown) => value }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: vi.fn(async () => ({ branch: 'thread/fix-login-abc123' })) }));
vi.mock('$lib/services/orchestrator/worktree-manager', () => ({ mergeTaskWorktree: vi.fn() }));
vi.mock('$lib/services/thread-worktree', () => ({ worktreeBranchVersion: 0 }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/projectWorktrees', () => ({
  refreshProjectWorktrees: vi.fn(),
  worktreesByProject: { p: [
    { path: 'C:\\repo', branch: 'master', name: 'repo', is_main: true },
    { path: 'C:\\repo\\.spacron\\trees\\test', branch: 'test', name: 'test', is_main: false },
  ] },
}));

afterEach(cleanup);

const show = (selectedPath: string | null) => render(
  <NewThreadWorkspaceBar
    project={{ id: 'p', name: 'repo', root_path: 'C:\\repo' }}
    selectedPath={selectedPath} onSelectPath={vi.fn()}
    newWorktree={false} onNewWorktreeChange={vi.fn()} preparing={false}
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
