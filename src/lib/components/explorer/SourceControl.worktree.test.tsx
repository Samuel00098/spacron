// @vitest-environment jsdom
import type { Writable } from '$lib/stores/storeCompat';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
    clear: () => saved.clear(),
  });
  return {
    find: vi.fn(),
    open: vi.fn(),
    checkout: vi.fn(),
    refreshBranches: vi.fn(async () => {}),
    setSidebarTab: vi.fn(),
    setRightSidebarTab: vi.fn(),
    openRightSidebar: vi.fn(),
    listChatTrees: vi.fn(async (): Promise<{ path: string; branch: string | null; name: string; is_main: false }[]> => []),
    refreshProjectWorktrees: vi.fn(async (): Promise<unknown[]> => []),
    invoke: vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => {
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
vi.mock('../workspace/chatWorkspace', () => ({ listChatTrees: mocks.listChatTrees }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../orchestrator/AgentChangesList', () => ({ default: () => null }));
vi.mock('../review/HunkDiffView.tsx', () => ({ default: () => <div data-testid="hunk-diff" /> }));
vi.mock('../review/InlineCodeDiff.tsx', () => ({
  default: ({ mode, filePath }: { mode: string; filePath: string }) => (
    <div data-testid="inline-code-diff" data-mode={mode}>{filePath}</div>
  ),
}));
vi.mock('$lib/stores/layout', () => ({
  openSettings: vi.fn(),
  setSidebarTab: mocks.setSidebarTab,
  setRightSidebarTab: mocks.setRightSidebarTab,
  openRightSidebar: mocks.openRightSidebar,
}));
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
import { chatDiffReview } from '$lib/stores/chatDiffReview';

let host: HTMLDivElement;
let root: Root;
const click = (match: (button: HTMLButtonElement) => boolean) => act(async () => {
  [...host.querySelectorAll('button')].find(match)!.click();
});

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  viewedWorktreeByProject.set({});
  chatDiffReview.set(null);
  useGitStatusCache.setState({ statusByProject: {}, historyByProject: {} });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<SourceControl onOpenIssues={() => {}} />));
  await click((button) => button.classList.contains('branch-name-btn'));
});
afterEach(async () => {
  viewedWorktreeByProject.set({});
  chatDiffReview.set(null);
  useGitStatusCache.setState({ statusByProject: {}, historyByProject: {} });
  await act(async () => root.unmount());
  host.remove();
});

const clickOccupied = () => click((button) => button.classList.contains('branch-item-name') && button.textContent!.includes('fix'));

it('shows the repository name and explains visibility before publishing', async () => {
  const { branchInfo } = await import('$lib/stores/gitBranch');
  const { get } = await import('$lib/stores/storeCompat');
  const previous = get(branchInfo);
  const mockBranches = branchInfo as Writable<typeof previous>;
  try {
    await act(async () => mockBranches.set({ ...previous!, has_remote: false }));
    await click((button) => button.title === 'Publish this repository to GitHub');
    const name = host.querySelector<HTMLInputElement>('.publish-field input')!;
    expect(name.labels?.[0].textContent).toContain('Repository name');
    expect(name.value).toBe('P');
    const visibility = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(visibility.checked).toBe(true);
    await act(async () => visibility.click());
    expect(host.textContent).toContain('Anyone on the internet can view this code.');
    await click((button) => button.textContent === 'Cancel');
    expect(host.querySelector('.publish-form')).toBeNull();
  } finally {
    await act(async () => mockBranches.set(previous));
  }
});

it('keeps Review clean after a commit even when the chat contains a saved patch', async () => {
  const path = 'src/login.ts';
  await act(async () => {
    chatDiffReview.set({
      kind: 'turn', standalone: false, repoPath: '/r', initialPath: path, onOpenFile: vi.fn(),
      files: [{ path, added: 1, removed: 0, patches: [{
        path, kind: 'edit', added: 1, removed: 0,
        lines: [{ type: 'add', text: 'already committed' }],
      }] }],
    });
  });
  expect(host.textContent).toContain('No uncommitted changes');
  expect(host.textContent).not.toContain('already committed');
  expect(host.querySelector('.sc-file-row')).toBeNull();
});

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
  expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('files');
  expect(mocks.openRightSidebar).toHaveBeenCalled();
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

it('uses icon diff controls (expand all, inline/split/hunks, word wrap) and pops out the commit prompt when Commit is clicked', async () => {
  await act(async () => {
    useGitStatusCache.getState().setStatus('p', {
      modified: ['src/app/index.ts', 'src/app/utils.ts'],
      added: [],
      deleted: [],
      untracked: [],
      conflicted: [],
      file_stats: { 'src/app/index.ts': [12, 3], 'src/app/utils.ts': [4, 1] },
      total_additions: 16,
      total_deletions: 4,
    });
    useGitStatusCache.getState().setHistory('p', [
      { graph: '* ', hash: 'abc1234', author: 'Dev', date: '2m ago', refs: 'HEAD -> main', subject: 'Initial commit' },
    ]);
  });

  // Commit prompt starts closed until the toolbar Commit button is clicked.
  expect(host.querySelector('.sc-commit-popover')).toBeNull();
  expect(host.querySelector('.sc-diff-pill')!.textContent).toContain('+16');
  expect(host.querySelector('.sc-diff-pill')!.textContent).toContain('-4');

  // Expand all icon expands every changed file at once, then collapses all.
  await click((button) => button.getAttribute('aria-label') === 'Expand all diffs');
  expect(host.querySelectorAll('[data-testid="inline-code-diff"]')).toHaveLength(2);
  expect(host.querySelector('[data-testid="inline-code-diff"]')!.getAttribute('data-mode')).toBe('inline');

  // Icon-only diff mode buttons switch between Inline, Split, and Hunks.
  await click((button) => button.getAttribute('aria-label') === 'Split diff');
  expect(host.querySelector('[data-testid="inline-code-diff"]')!.getAttribute('data-mode')).toBe('split');

  await click((button) => button.getAttribute('aria-label') === 'Stage hunks');
  expect(host.querySelectorAll('[data-testid="hunk-diff"]')).toHaveLength(2);

  // Word wrap icon toggles aria-pressed cleanly.
  const wrapBtn = host.querySelector('button[aria-label="Word wrap"]') as HTMLButtonElement;
  expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');
  await click((button) => button.getAttribute('aria-label') === 'Word wrap');
  expect(wrapBtn.getAttribute('aria-pressed')).toBe('false');

  // Collapse all collapses all expanded files.
  await click((button) => button.getAttribute('aria-label') === 'Collapse all diffs');
  expect(host.querySelectorAll('[data-testid="hunk-diff"]')).toHaveLength(0);

  // Clicking the top Commit button pops out the commit prompt box.
  await click((button) => button.classList.contains('sc-pill-btn') && button.textContent!.includes('Commit'));
  expect(host.querySelector('.sc-commit-popover')).not.toBeNull();
  expect(host.querySelector('.sc-commit-popover')!.textContent).toContain('Commit & push');

  // Switch to Commits tab via the segmented switcher.
  await click((button) => button.classList.contains('sc-tab-btn') && button.textContent!.includes('Commits'));
  expect(host.querySelector('.sc-commits-list')!.textContent).toContain('Initial commit');
  expect(host.querySelector('.sc-files')).toBeNull();
});

it('switches to a chat worktree and expands the clicked file when View changes is triggered from chat', async () => {
  const wtPath = '/r/.spacron/trees/chat-fix';
  mocks.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'workspace_git_status' && args?.repoPath === wtPath) {
      return {
        modified: ['src/login.ts', 'src/other.ts'],
        added: [],
        deleted: [],
        untracked: [],
        conflicted: [],
        file_stats: { 'src/login.ts': [8, 2], 'src/other.ts': [1, 0] },
        total_additions: 9,
        total_deletions: 2,
      };
    }
    if (cmd === 'workspace_git_status') {
      return { modified: [], added: [], deleted: [], untracked: [], conflicted: [], file_stats: {}, total_additions: 0, total_deletions: 0 };
    }
    if (cmd === 'workspace_git_log' || cmd === 'workspace_git_staged_paths') return [];
    return null;
  });

  await act(async () => {
    chatDiffReview.set({
      kind: 'turn',
      standalone: false,
      repoPath: wtPath,
      branch: 'chat/login',
      initialPath: `${wtPath}/src/login.ts`,
      files: [{ path: `${wtPath}/src/login.ts`, added: 8, removed: 2, patches: [] }],
      onOpenFile: vi.fn(),
    });
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(getViewedWorktree('p')).toEqual({ path: wtPath, branch: 'chat/login' });
  expect(host.querySelector('.branch-name-text')!.textContent).toBe('chat/login');
  const diffs = host.querySelectorAll('[data-testid="inline-code-diff"]');
  expect(diffs).toHaveLength(1);
  expect(diffs[0].textContent).toBe('src/login.ts');
});

it('lists managed worktrees (local or remote-based) in the Worktrees section and switches Files & Changes into them on click', async () => {
  const remoteWt = '/r/.spacron/worktrees/thread-remote-main';
  mocks.listChatTrees.mockResolvedValue([
    { path: remoteWt, branch: 'thread/remote-main', name: 'thread-remote-main', is_main: false },
  ]);

  // Close and reopen dropdown to trigger fresh worktree discovery.
  await click((button) => button.classList.contains('branch-name-btn'));
  await click((button) => button.classList.contains('branch-name-btn'));
  await act(async () => { await Promise.resolve(); });

  const labels = [...host.querySelectorAll('.branch-section-label')].map((el) => el.textContent);
  expect(labels).toContain('Worktrees');

  await click((button) => button.classList.contains('branch-item-name') && button.textContent!.includes('thread/remote-main'));
  expect(getViewedWorktree('p')).toEqual({ path: remoteWt, branch: 'thread/remote-main' });
  expect(host.querySelector('.branch-name-text')!.textContent).toBe('thread/remote-main');
  expect(mocks.find).not.toHaveBeenCalled();
});
