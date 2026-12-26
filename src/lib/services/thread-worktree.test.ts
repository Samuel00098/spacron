import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const invokeMock = vi.hoisted(() => vi.fn());
const backendMock = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('$lib/services/backend', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  backendInvoke: backendMock,
}));

const {
  branchRenameFromTitle,
  commitAndOpenPullRequest,
  createThreadWorktree,
  threadBranchName,
  isChatOwnedWorktreePath,
  removeThreadWorktree,
  renameChatWorktreeByPath,
  renameThreadBranchFromTitle,
  shipSummary,
  threadWorkingRoot,
  toThreadPullRequest,
  worktreeBranchVersion,
} = await import('./thread-worktree');

const shipResult = {
  branch: 'thread/fix-login-a1b2c3',
  base: 'main',
  committed: true,
  commitSubject: 'Fix login redirect',
  headSha: 'abc123',
  pushed: true,
  prUrl: 'https://github.com/o/r/pull/7',
  prNumber: 7,
  prCreated: true,
  prError: null,
  compareUrl: 'https://github.com/o/r/compare/main...thread/fix-login-a1b2c3?expand=1',
};

beforeEach(() => {
  invokeMock.mockReset();
  backendMock.mockReset();
});

describe('which checkout a thread turn uses', () => {
  it('follows the thread into its own worktree', () => {
    expect(threadWorkingRoot({ worktree: { path: '/repo/.spacron/worktrees/b' } }, '/repo'))
      .toBe('/repo/.spacron/worktrees/b');
  });

  it('stays on the project root without one', () => {
    expect(threadWorkingRoot(null, '/repo')).toBe('/repo');
    expect(threadWorkingRoot({ worktree: null }, '/repo')).toBe('/repo');
    // A blank path must never win over the real root: cwd '' would resolve to
    // the process directory instead of the project.
    expect(threadWorkingRoot({ worktree: { path: '   ' } }, '/repo')).toBe('/repo');
  });
});

describe('thread worktrees', () => {
  it.each([
    ['New thread', 'Please can you fix the login redirect bug?', 'fix-the-login-redirect'],
    [null, 'Add sales reports\nMore details', 'add-sales-reports'],
    ['Café dashboard', 'Please change the filters', 'cafe-dashboard'],
  ])('names the initial checkout from the title or first request (%s)', async (title, firstMessage, slug) => {
    backendMock.mockResolvedValueOnce({ path: '/repo/.spacron/worktrees/example' });
    const tree = await createThreadWorktree({ projectId: 'proj', threadId: 'chat-abc123', title, firstMessage });
    expect(tree.branch).toBe(`thread/${slug}-abc123`);
    // The plain name is asked for; the one with the id is for an older backend.
    expect(backendMock).toHaveBeenCalledWith('workspace_git_create_worktree', {
      projectId: 'proj', branch: tree.branch, preferredBranch: `thread/${slug}`, threadId: 'chat-abc123',
    });
  });

  it('starts from a remote branch when asked, and passes on a warning', async () => {
    backendMock.mockResolvedValueOnce({ path: '/w', base_branch: 'master', warning: 'Could not fetch' });
    const onWarning = vi.fn();
    const tree = await createThreadWorktree({ projectId: 'proj', threadId: 'chat-abc123', title: 'Fix', baseRef: 'origin/master', onWarning });
    expect(backendMock).toHaveBeenCalledWith('workspace_git_create_worktree', {
      projectId: 'proj', branch: tree.branch, preferredBranch: 'thread/fix', threadId: 'chat-abc123', baseRef: 'origin/master',
    });
    expect(onWarning).toHaveBeenCalledWith('Could not fetch');
    expect(tree.baseBranch).toBe('master');
  });

  it('names a branch after the title alone, cut at a whole word', () => {
    expect(threadBranchName('Fix login redirect')).toBe('thread/fix-login-redirect');
    expect(threadBranchName('Do it so that the menu bar moves')).toBe('thread/do-it-so-that-the-menu');
    expect(threadBranchName('???')).toBe('thread/agent');
  });

  it('creates the checkout through the workspace backend and maps git field names', async () => {
    backendMock.mockResolvedValue({
      path: '/repo/.spacron/worktrees/thread/fix-login-42',
      branch: 'thread/fix-login-42',
      base_branch: 'develop',
      base_commit: 'deadbeef',
    });
    const worktree = await createThreadWorktree({
      projectId: 'proj',
      threadId: 'thread-42',
      title: 'Fix login',
    });
    expect(backendMock).toHaveBeenCalledWith('workspace_git_create_worktree', {
      projectId: 'proj',
      branch: 'thread/fix-login-read42',
      preferredBranch: 'thread/fix-login',
      threadId: 'thread-42',
    });
    expect(worktree).toMatchObject({
      path: '/repo/.spacron/worktrees/thread/fix-login-42',
      branch: 'thread/fix-login-42',
      baseBranch: 'develop',
      baseCommit: 'deadbeef',
    });
  });

  it('surfaces the git reason when a project cannot be isolated', async () => {
    backendMock.mockRejectedValue('this project is not a Git repository');
    await expect(createThreadWorktree({ projectId: 'proj', threadId: 't1' }))
      .rejects.toThrow('Could not isolate this thread in a worktree: this project is not a Git repository');
  });

  it('removes the checkout but keeps the branch that may still hold work', async () => {
    backendMock.mockResolvedValue(null);
    const removed = await removeThreadWorktree('proj', {
      path: '/repo/.spacron/worktrees/b',
      branch: 'thread/b-1',
      baseBranch: 'main',
      baseCommit: 'abc',
      createdAt: 1,
    });
    expect(removed).toBe(true);
    expect(backendMock).toHaveBeenCalledWith('workspace_git_remove_worktree', {
      projectId: 'proj',
      worktreePath: '/repo/.spacron/worktrees/b',
      deleteBranch: false,
      branch: 'thread/b-1',
    });
  });

  it('reports a failed removal instead of throwing at the caller', async () => {
    backendMock.mockRejectedValue('worktree is dirty');
    const removed = await removeThreadWorktree('proj', {
      path: '/repo/.spacron/worktrees/b',
      branch: 'thread/b-1',
      baseBranch: 'main',
      baseCommit: 'abc',
      createdAt: 1,
    });
    expect(removed).toBe(false);
  });

  it('ships locally, because the GitHub token lives on this machine', async () => {
    invokeMock.mockResolvedValue(shipResult);
    const result = await commitAndOpenPullRequest({
      projectId: 'proj',
      threadId: 'thread-42',
      title: 'Fix login redirect',
    });
    expect(invokeMock).toHaveBeenCalledWith('workspace_git_commit_and_open_pr', {
      projectId: 'proj',
      repoPath: null,
      title: 'Fix login redirect',
      body: null,
      base: null,
    });
    // The workspace router must not see it: it would look for the token remotely.
    expect(backendMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ prNumber: 7, prCreated: true, branch: 'thread/fix-login-a1b2c3' });
  });

  it('forwards an explicit repo path, body and base when given', async () => {
    invokeMock.mockResolvedValue(shipResult);
    await commitAndOpenPullRequest({
      projectId: 'proj',
      threadId: 'thread-42',
      repoPath: '/repo/.spacron/worktrees/b',
      title: 'Fix login',
      body: 'Why',
      base: 'develop',
    });
    expect(invokeMock).toHaveBeenCalledWith('workspace_git_commit_and_open_pr', {
      projectId: 'proj',
      repoPath: '/repo/.spacron/worktrees/b',
      title: 'Fix login',
      body: 'Why',
      base: 'develop',
    });
  });

  it('persists the ship outcome in the thread shape', () => {
    expect(toThreadPullRequest(shipResult, 1234)).toEqual({
      url: 'https://github.com/o/r/pull/7',
      number: 7,
      compareUrl: shipResult.compareUrl,
      branch: 'thread/fix-login-a1b2c3',
      base: 'main',
      openedAt: 1234,
    });
  });
});

describe('ship summary wording', () => {
  it('says opened only when this run opened it', () => {
    expect(shipSummary(shipResult).headline).toBe('Opened pull request #7');
    const reused = shipSummary({ ...shipResult, prCreated: false });
    expect(reused.headline).toBe('Pull request #7 was already open');
    expect(reused.detail).toContain('up to date');
  });

  it('treats a successful push without a pull request as a success', () => {
    const pushed = shipSummary({
      ...shipResult,
      prUrl: null,
      prNumber: null,
      prCreated: false,
      prError: 'Sign in to GitHub in Settings to open the pull request from here.',
    });
    expect(pushed.headline).toBe('Branch pushed — open the pull request by hand');
    expect(pushed.detail).toContain('Committed “Fix login redirect”');
    expect(pushed.detail).toContain('Sign in to GitHub');
  });

  it('names the commit subject and handles a clean tree', () => {
    expect(shipSummary(shipResult).detail).toContain('Committed “Fix login redirect”');
    const clean = shipSummary({ ...shipResult, committed: false, commitSubject: null });
    expect(clean.detail).toContain('Nothing new to commit');
  });
});

describe('threadWorktreeLabel', () => {
  it('uses a real title, and the first request for a placeholder one', async () => {
    const { threadWorktreeLabel } = await import('./thread-worktree');
    expect(threadWorktreeLabel('Fix login', [])).toBe('Fix login');
    expect(threadWorktreeLabel('New thread', [{ role: 'user', text: 'Add dark mode to the settings page please\nthanks' }]))
      .toBe('Add dark mode to the settings');
    expect(threadWorktreeLabel('New thread', [])).toBe('New thread');
  });
  it('handles filler-only prompts and markdown links cleanly', async () => {
    const { threadWorktreeLabel } = await import('./thread-worktree');
    expect(threadWorktreeLabel('New thread', [{ role: 'user', text: 'Please can you' }])).toBe('Please can you');
    expect(threadWorktreeLabel('New thread', [{ role: 'user', text: 'Fix [login](https://example.com) redirect' }]))
      .toBe('Fix login redirect');
  });
});

describe('branchRenameFromRequest', () => {
  it('renames only placeholder branches, once there is a request', async () => {
    const { branchRenameFromRequest } = await import('./thread-worktree');
    const msgs = [{ role: 'user', text: 'Fix the login redirect bug' }];
    for (const branch of ['thread/new-thread', 'thread/new-thread-2', 'thread/new-thread-ab12cd']) {
      expect(branchRenameFromRequest({ branch }, msgs)).toBe('thread/fix-the-login-redirect');
    }
    expect(branchRenameFromRequest({ branch: 'thread/general-cleanup' }, msgs)).toBeNull();
    expect(branchRenameFromRequest({ branch: 'thread/new-thread-ab12cd' }, [])).toBeNull();
    expect(branchRenameFromRequest({ branch: 'thread/fix-login-ab12cd' }, msgs)).toBeNull();
    expect(branchRenameFromRequest({ branch: 'thread/agent-ab12cd', shared: true }, msgs)).toBeNull();
  });
});

describe('branchRenameFromTitle & renameChatWorktreeByPath', () => {
  it('upgrades placeholder or initial prompt-derived branches from a concise AI title', () => {
    const first = 'Do it so that the menu bar for the hidden bots moves to the side';
    const initial = 'thread/do-it-so-that-the-menu';
    for (const branch of [initial, `${initial}-2`, `${initial}-ab12cd`]) {
      expect(branchRenameFromTitle({ branch }, 'Hidden bots menu placement', first)).toBe('thread/hidden-bots-menu');
    }
    // Already named after the title: its number is not worth a rename.
    expect(branchRenameFromTitle({ branch: `${initial}-2` }, 'Do it so that the menu', first)).toBeNull();
    // The user added a word to the automatic name.
    expect(branchRenameFromTitle({ branch: `${initial}-page` }, 'Hidden bots menu placement', first)).toBeNull();
    expect(branchRenameFromTitle({ branch: 'thread/new-thread-ab12cd' }, 'Hidden bots menu placement'))
      .toBe('thread/hidden-bots-menu');
    // Respects user-chosen branch names, shared checkouts, and non-thread branches.
    expect(branchRenameFromTitle({ branch: 'thread/my-custom-name-ab12cd' }, 'Hidden bots menu placement', first))
      .toBeNull();
    expect(branchRenameFromTitle({ branch: initial, shared: true }, 'Hidden bots menu placement', first))
      .toBeNull();
    expect(branchRenameFromTitle({ branch: 'feat/custom' }, 'Hidden bots menu placement', first))
      .toBeNull();
  });

  it('recognizes only per-chat isolated checkouts under .spacron/worktrees/', () => {
    expect(isChatOwnedWorktreePath('/repo/.spacron/worktrees/thread-a')).toBe(true);
    expect(isChatOwnedWorktreePath('C:\\repo\\.spacron\\worktrees\\thread-a\\')).toBe(true);
    expect(isChatOwnedWorktreePath('/repo/.spacron/trees/shared')).toBe(false);
    expect(isChatOwnedWorktreePath('/repo')).toBe(false);
  });

  it('renames a chat worktree in place by path and bumps the branch version', async () => {
    const first = 'Please check if the hidden bots menu moves to the side';
    const initial = threadBranchName('check if the hidden bots');
    const before = get(worktreeBranchVersion);

    backendMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'workspace_git_worktree_diff_stat') return { branch: initial };
      if (cmd === 'workspace_git_rename_worktree') return args.newBranch;
      return null;
    });

    // Main checkout and shared project worktrees are ignored with zero backend calls.
    expect(await renameChatWorktreeByPath('proj', '/repo', 'Hidden bots menu', first)).toBeNull();
    expect(await renameChatWorktreeByPath('proj', '/repo/.spacron/trees/fix', 'Hidden bots menu', first)).toBeNull();
    expect(backendMock).not.toHaveBeenCalled();

    const renamed = await renameChatWorktreeByPath(
      'proj',
      '/repo/.spacron/worktrees/thread-check-ab12cd',
      'Hidden bots menu',
      first,
    );
    expect(renamed).toBe('thread/hidden-bots-menu');
    expect(backendMock).toHaveBeenCalledWith('workspace_git_rename_worktree', {
      projectId: 'proj',
      worktreePath: '/repo/.spacron/worktrees/thread-check-ab12cd',
      branch: initial,
      newBranch: 'thread/hidden-bots-menu',
      unique: true,
    });
    expect(get(worktreeBranchVersion)).toBe(before + 1);
  });

  it('renames a ChatThreadWorktree from its generated title and returns the updated worktree', async () => {
    const first = 'Please fix the login redirect bug';
    const initial = threadBranchName('fix the login redirect');
    backendMock.mockResolvedValueOnce('thread/login-redirect-fix');

    const updated = await renameThreadBranchFromTitle(
      'proj',
      { path: '/repo/.spacron/worktrees/a', branch: initial, baseBranch: 'main', baseCommit: '123', createdAt: 1 },
      'Login redirect fix',
      first,
    );
    expect(updated?.branch).toBe('thread/login-redirect-fix');
  });
});
