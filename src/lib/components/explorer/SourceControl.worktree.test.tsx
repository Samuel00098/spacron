// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  return {
    find: vi.fn(),
    open: vi.fn(),
    checkout: vi.fn(),
    refreshBranches: vi.fn(async () => {}),
    setSidebarTab: vi.fn(),
    invoke: vi.fn(async (cmd: string) => {
      if (cmd === 'workspace_git_status') {
        return {
          modified: [],
          added: [],
          deleted: [],
          untracked: [],
          conflicted: [],
          file_stats: {},
          total_additions: 0,
          total_deletions: 0,
        };
      }
      if (cmd === 'workspace_git_log' || cmd === 'workspace_git_staged_paths') {
        return [];
      }
      return null;
    }),
  };
});
vi.mock('./branchWorktreeChat', () => ({ findBranchWorktree: mocks.find, openChatInWorktree: mocks.open }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../orchestrator/AgentChangesList', () => ({ default: () => null }));
vi.mock('../review/HunkDiffView.tsx', () => ({ default: () => <div data-testid="hunk-diff" /> }));
vi.mock('../review/InlineCodeDiff.tsx', () => ({
  default: ({ mode, filePath }: { mode: string; filePath: string }) => (
    <div data-testid="inline-code-diff" data-mode={mode}>{filePath}</div>
  ),
}));
vi.mock('$lib/stores/layout', () => ({ openSettings: vi.fn(), setSidebarTab: mocks.setSidebarTab }));
vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { activeProject: writable({ id: 'p', name: 'P', root_path: '/r' }), activeProjectId: writable('p') };
});
vi.mock('$lib/stores/gitBranch', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    branchInfo: writable({
      current: 'main',
      main_branch: 'main',
      local: ['main', 'fix'],
      remote: [],
      worktree_branches: ['fix'],
      upstream: null,
      ahead: 0,
      behind: 0,
      has_remote: true,
    }),
    checkoutBranch: mocks.checkout,
    createBranch: vi.fn(),
    deleteBranch: vi.fn(),
    refreshBranches: mocks.refreshBranches,
  };
});

import SourceControl from './SourceControl';
import { getViewedWorktree, viewedWorktreeByProject } from '$lib/stores/worktreeView';
import { useGitStatusCache } from '$lib/stores/zustand/gitStatus';

let host: HTMLDivElement;
let root: Root;
const click = (match: (button: HTMLButtonElement) => boolean) => act(async () => {
  [...host.querySelectorAll('button')].find(match)!.click();
});

beforeEach(async () => {
  vi.clearAllMocks();
  viewedWorktreeByProject.set({});
  useGitStatusCache.setState({ statusByProject: {}, historyByProject: {} });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<SourceControl onOpenIssues={() => {}} />));
  await click((button) => button.classList.contains('branch-name-btn'));
});
afterEach(async () => {
  viewedWorktreeByProject.set({});
  useGitStatusCache.setState({ statusByProject: {}, historyByProject: {} });
  await act(async () => root.unmount());
  host.remove();
});

const clickOccupied = () => click((button) => button.classList.contains('branch-item-name') && button.textContent!.includes('fix'));

it('switches Files and Source Control directly into the worktree holding the clicked branch', async () => {
  mocks.find.mockResolvedValue('/r/.spacron/trees/fix');
  await clickOccupied();

  expect(host.querySelector('.branch-error')).toBeNull();
  expect(host.querySelector('.branch-picker')).toBeNull();
  expect(mocks.checkout).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();
  expect(getViewedWorktree('p')).toEqual({ path: '/r/.spacron/trees/fix', branch: 'fix' });
  expect(host.querySelector('.branch-name-text')!.textContent).toBe('fix');

  // Optional toolbar actions on the worktree bar: jump to Files, open a chat there, or return to Main.
  await click((button) => button.classList.contains('sc-scope-btn') && button.textContent === 'Files');
  expect(mocks.setSidebarTab).toHaveBeenCalledWith('files');

  await click((button) => button.classList.contains('sc-scope-btn') && button.textContent === 'New chat');
  expect(mocks.open).toHaveBeenCalledWith('p', '/r/.spacron/trees/fix');

  await click((button) => button.classList.contains('sc-scope-btn') && button.textContent === 'Main');
  expect(getViewedWorktree('p')).toBeNull();
  expect(host.querySelector('.branch-name-text')!.textContent).toBe('main');
});

it('returns to the main checkout when clicking the main branch while viewing a worktree', async () => {
  mocks.find.mockResolvedValue('/r/.spacron/worktrees/fix');
  await clickOccupied();
  expect(getViewedWorktree('p')).toEqual({ path: '/r/.spacron/worktrees/fix', branch: 'fix' });

  await click((button) => button.classList.contains('branch-name-btn'));
  await click((button) => button.classList.contains('branch-item-name') && button.textContent!.includes('main'));
  expect(getViewedWorktree('p')).toBeNull();
  expect(mocks.checkout).not.toHaveBeenCalled();
});

it('keeps the explanation when the worktree is not one Spacron made', async () => {
  mocks.find.mockResolvedValue(null);
  await clickOccupied();
  expect(getViewedWorktree('p')).toBeNull();
  expect(host.querySelector('.branch-error')!.textContent).toContain('already checked out in another worktree');
});

it('merges inline/split/hunks diffs with a small bottom commit prompt box and Changes/Commits tabs', async () => {
  await act(async () => {
    useGitStatusCache.getState().setStatus('p', {
      modified: ['src/app/index.ts'],
      added: [],
      deleted: [],
      untracked: [],
      conflicted: [],
      file_stats: { 'src/app/index.ts': [12, 3] },
      total_additions: 12,
      total_deletions: 3,
    });
    useGitStatusCache.getState().setHistory('p', [
      { graph: '* ', hash: 'abc1234', author: 'Dev', date: '2m ago', refs: 'HEAD -> main', subject: 'Initial commit' },
    ]);
  });

  // Compact bottom commit prompt box is always right there, with Commit and Commit & push.
  expect(host.querySelector('.sc-commit-prompt')).not.toBeNull();
  expect(host.querySelector('.sc-commit-prompt')!.textContent).toContain('Commit & push');
  expect(host.querySelector('.sc-diff-pill')!.textContent).toContain('+12');
  expect(host.querySelector('.sc-diff-pill')!.textContent).toContain('-3');
  expect(host.querySelector('.sc-file-name')!.textContent).toBe('index.ts');
  expect(host.querySelector('.sc-file-dir')!.textContent).toBe('src/app');

  // Expanding a file shows Inline diff by default, then switches cleanly to Split and Hunks.
  await click((button) => button.classList.contains('sc-file-open'));
  expect(host.querySelector('[data-testid="inline-code-diff"]')!.getAttribute('data-mode')).toBe('inline');

  await click((button) => button.classList.contains('sc-mode-btn') && button.textContent === 'Split');
  expect(host.querySelector('[data-testid="inline-code-diff"]')!.getAttribute('data-mode')).toBe('split');

  await click((button) => button.classList.contains('sc-mode-btn') && button.textContent === 'Hunks');
  expect(host.querySelector('[data-testid="hunk-diff"]')).not.toBeNull();

  // Switch to Commits tab via the segmented switcher.
  await click((button) => button.classList.contains('sc-tab-btn') && button.textContent!.includes('Commits'));
  expect(host.querySelector('.sc-commits-list')!.textContent).toContain('Initial commit');
  expect(host.querySelector('.sc-files')).toBeNull();
});
