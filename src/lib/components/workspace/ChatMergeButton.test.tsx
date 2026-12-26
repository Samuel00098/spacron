// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn(), refresh: vi.fn() }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: mocks.invoke }));
vi.mock('$lib/stores/notification', () => ({ showToast: mocks.toast }));
vi.mock('$lib/stores/projectWorktrees', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    worktreesByProject: writable({ p1: [{ path: 'C:/repo', branch: 'main', is_main: true }] }),
    refreshProjectWorktrees: mocks.refresh,
  };
});

import ChatMergeButton from './ChatMergeButton';

const cwd = 'C:\\repo\\.spacron\\worktrees\\thread-a';
const show = (props = {}) => render(<ChatMergeButton projectId="p1" projectRoot={'C:\\repo'} cwd={cwd} busy={false} {...props} />);
let mergeResult: Record<string, unknown>;

beforeEach(() => {
  mergeResult = { success: true, message: 'ok', conflicted: false, merged_into: 'main', cleaned_up: false };
  mocks.invoke.mockImplementation(async (command: string) =>
    command === 'workspace_git_worktree_diff_stat' ? { branch: 'thread/a' } : mergeResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const mergeCalls = () => mocks.invoke.mock.calls.filter(([command]) => command === 'workspace_git_merge_worktree');

it('is not shown for a chat in the project folder', () => {
  show({ cwd: 'C:\\repo' });
  expect(screen.queryByRole('button')).toBeNull();
});

it('waits for the running turn', () => {
  show({ busy: true });
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
});

it('opens an in-app confirmation dialog, merges on confirm, and keeps the worktree', async () => {
  const browserConfirm = vi.spyOn(window, 'confirm');
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Merge into main' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Merge thread/a into main?' });
  expect(browserConfirm).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Merge into main' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Merged thread/a into main.', 'success', 6000));
  expect(mergeCalls()[0][1]).toMatchObject({ worktreePath: cwd, branch: 'thread/a', baseBranch: 'main', deleteAfter: false });
});

it('does nothing when the user cancels the dialog', async () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Merge into main' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Merge thread/a into main?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect((screen.getByRole('button', { name: 'Merge into main' }) as HTMLButtonElement).disabled).toBe(false);
  expect(mergeCalls()).toEqual([]);
});

it('shows the conflict message', async () => {
  mergeResult = { success: false, message: 'Conflicts in a.ts', conflicted: true };
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Merge into main' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Merge thread/a into main?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Merge into main' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Conflicts in a.ts', 'warning', 14000, true));
});
