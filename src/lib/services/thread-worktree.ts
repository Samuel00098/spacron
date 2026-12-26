import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from '$lib/services/backend';
import { deriveThreadBranch as deriveWorktreeBranch, renameTaskWorktree, whileCreatingWorktree } from '$lib/services/orchestrator/worktree-manager';
import { typedPrompt } from '$lib/services/side-chat-context';
import { writable } from '$lib/stores/storeCompat';
import type { ChatThreadPullRequest, ChatThreadWorktree } from '$lib/types/chat';

/** Bumped whenever a chat worktree branch is renamed in place so UI labels refresh immediately. */
export const worktreeBranchVersion = writable(0);

export function notifyWorktreeBranchChanged(): void {
  worktreeBranchVersion.update((n) => n + 1);
}

/**
 * Per-thread isolated checkouts.
 *
 * Chat threads on the same project used to share one working tree, so two
 * threads editing files at once overwrote each other's work and neither branch
 * meant anything. A thread with a worktree gets its own checkout on its own
 * branch, and the agent's cwd follows it — parallel work stops colliding.
 *
 * Creation and removal go through `backendInvoke` because that work belongs to
 * the workspace and moves with it when a remote workspace is active. The ship
 * action deliberately does not: it reads the GitHub token from the *local*
 * keychain, so it is app-local by definition and always runs on this machine.
 */

/** Result of the one-action commit → push → pull request command. */
export interface ThreadShipResult {
  branch: string;
  base: string;
  committed: boolean;
  commitSubject: string | null;
  headSha: string;
  pushed: boolean;
  prUrl: string | null;
  prNumber: number | null;
  prCreated: boolean;
  prError: string | null;
  compareUrl: string;
}

/**
 * The checkout one thread's turn must use: its own when it has one, the project
 * root otherwise.
 *
 * Shared by both chat paths (the ACP session's cwd and the brain's file tools)
 * so they can never disagree about where the work is happening.
 */
export function threadWorkingRoot(
  thread: { worktree?: { path: string } | null } | null | undefined,
  projectRoot: string,
): string {
  const worktree = thread?.worktree?.path?.trim();
  return worktree ? worktree : projectRoot;
}

/** Title as a branch slug, cut at a whole word. */
function titleSlug(title?: string | null): string {
  // Keep complete words within the worktree manager's 24-character slug limit.
  const slug = (title ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const boundary = slug.lastIndexOf('-', 24);
  return (slug.length > 24 && boundary > 0 ? slug.slice(0, boundary) : slug.slice(0, 24)).replace(/-+$/, '') || 'agent';
}

/** Branch name for a thread: `thread/<title-slug>`. The backend adds `-2`, `-3`… only when it is taken. */
export function threadBranchName(title?: string | null): string {
  return `thread/${titleSlug(title)}`;
}

/** What an auto-made name may end in: a clash number, or the short id older branches always had. */
const NAME_ENDING = String.raw`(?:-(?:\d+|(?=[a-z]*\d)[a-z0-9]{6}))?$`;

function isNamedAfter(branch: string, title: string): boolean {
  return new RegExp(`^${threadBranchName(title)}${NAME_ENDING}`).test(branch);
}

const PLACEHOLDER_TITLES = new Set(['', 'new thread', 'new chat', 'general', 'conversation']);

/**
 * What to name a thread's branch after. A fresh thread is still called "New
 * thread", which made branches like `thread/new-thread`; in that case
 * name it after the first thing the user asked for.
 */
export function threadWorktreeLabel(
  title: string | null | undefined,
  messages: ReadonlyArray<{ role: string; text: string }> = [],
): string {
  const named = (title ?? '').trim();
  if (!PLACEHOLDER_TITLES.has(named.toLowerCase())) return named;
  const first = messages.find((m) => m.role === 'user' && m.text.trim());
  if (!first) return named;
  const line = typedPrompt(first.text)
    .trim()
    .split(/\r?\n/)[0]
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/^[#>\-\s]+/, '');
  const task = line.replace(/^(?:(?:hey|hi|hello|please|can you|could you|would you|help me|i want you to|i need you to)(?:[,\s]+|$))+/i, '');
  const cleaned = (task.trim() || line.trim()).split(/\s+/).slice(0, 6).join(' ');
  return cleaned || named;
}

const PLACEHOLDER_BRANCH = new RegExp(`^thread/(?:new-thread|new-chat|general|conversation|agent)${NAME_ENDING}`);

/**
 * The branch a placeholder-named checkout should be renamed to once the user
 * has said what the thread is for, or null when it is already meaningfully
 * named, was joined rather than made for this thread, or has no request yet.
 */
export function branchRenameFromRequest(
  worktree: { branch: string; shared?: boolean } | null | undefined,
  messages: ReadonlyArray<{ role: string; text: string }>,
): string | null {
  if (!worktree || worktree.shared || !PLACEHOLDER_BRANCH.test(worktree.branch)) return null;
  const label = threadWorktreeLabel('', messages);
  if (!label) return null;
  return isNamedAfter(worktree.branch, label) ? null : threadBranchName(label);
}

/**
 * Next branch name once a concise generated title arrives for a thread's
 * auto-created checkout (T3 Code-style background semantic rename). Only
 * renames branches that are still a placeholder (`thread/new-thread`) or
 * the initial prompt-derived branch for `firstMessage`, so a branch the user
 * named themselves is never touched.
 */
export function branchRenameFromTitle(
  worktree: { branch: string; shared?: boolean } | null | undefined,
  title: string | null | undefined,
  firstMessage?: string | null,
): string | null {
  if (!worktree || worktree.shared || !worktree.branch.startsWith('thread/')) return null;
  const cleanTitle = (title ?? '').trim();
  if (!cleanTitle || PLACEHOLDER_TITLES.has(cleanTitle.toLowerCase())) return null;
  const isPlaceholder = PLACEHOLDER_BRANCH.test(worktree.branch);
  if (!isPlaceholder) {
    const promptLabel = firstMessage?.trim()
      ? threadWorktreeLabel('', [{ role: 'user', text: firstMessage }])
      : '';
    if (!promptLabel) return null;
    if (!isNamedAfter(worktree.branch, promptLabel)) return null;
  }

  return isNamedAfter(worktree.branch, cleanTitle) ? null : threadBranchName(cleanTitle);
}

/** Whether `cwd` is an isolated per-chat checkout under `.spacron/worktrees/`. */
export function isChatOwnedWorktreePath(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const marker = '/.spacron/worktrees/';
  const idx = normalized.lastIndexOf(marker);
  return idx >= 0 && idx + marker.length < normalized.length;
}

const pendingRenames = new Map<string, Promise<unknown>>();

function serializeWorktreeRename<T>(cwd: string, task: () => Promise<T>): Promise<T> {
  const key = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const prev = pendingRenames.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  const tracked = run.finally(() => {
    if (pendingRenames.get(key) === tracked) pendingRenames.delete(key);
  });
  pendingRenames.set(key, tracked);
  return run;
}

/** Rename a placeholder-named thread branch from the first request. Branch only; the folder stays. */
export async function renameThreadBranchFromRequest(
  projectId: string,
  worktree: ChatThreadWorktree,
  messages: ReadonlyArray<{ role: string; text: string }>,
): Promise<ChatThreadWorktree | null> {
  const next = branchRenameFromRequest(worktree, messages);
  if (!next) return null;
  const renamed = await serializeWorktreeRename(worktree.path, () => renameTaskWorktree(projectId, worktree, next, true));
  if (!renamed) return null;
  notifyWorktreeBranchChanged();
  return { ...worktree, branch: renamed };
}

/** Rename an auto-named thread checkout from its concise generated title. Branch only; the folder stays. */
export async function renameThreadBranchFromTitle(
  projectId: string,
  worktree: ChatThreadWorktree,
  title: string,
  firstMessage?: string | null,
): Promise<ChatThreadWorktree | null> {
  const next = branchRenameFromTitle(worktree, title, firstMessage);
  if (!next) return null;
  const renamed = await serializeWorktreeRename(worktree.path, () => renameTaskWorktree(projectId, worktree, next, true));
  if (!renamed) return null;
  notifyWorktreeBranchChanged();
  return { ...worktree, branch: renamed };
}

/**
 * Rename a project list chat's isolated checkout by its path once a title
 * arrives. Reads the live branch from git, never touches the main checkout or
 * shared `.spacron/trees/` worktrees, and leaves user-renamed branches alone.
 */
export async function renameChatWorktreeByPath(
  projectId: string | null | undefined,
  cwd: string | null | undefined,
  title: string,
  firstMessage?: string | null,
): Promise<string | null> {
  if (!projectId || !cwd || !isChatOwnedWorktreePath(cwd)) return null;
  return serializeWorktreeRename(cwd, async () => {
    let branch = '';
    try {
      const stat = await backendInvoke<{ branch?: string }>('workspace_git_worktree_diff_stat', {
        projectId,
        worktreePath: cwd,
      });
      branch = stat?.branch?.trim() ?? '';
    } catch {
      return null;
    }
    if (!branch || branch === 'HEAD') return null;
    const next = branchRenameFromTitle({ branch }, title, firstMessage);
    if (!next) return null;
    const renamed = await renameTaskWorktree(
      projectId,
      { path: cwd, branch, baseBranch: '', baseCommit: '', createdAt: 0 },
      next,
      true,
    );
    if (!renamed) return null;
    notifyWorktreeBranchChanged();
    return renamed;
  });
}

/** Create this thread's checkout. Throws with the git reason when it can't. */
export async function createThreadWorktree(args: {
  projectId: string;
  threadId: string;
  title?: string | null;
  firstMessage?: string;
  /** A remote branch to start from (`origin/master`), fetched first; the local checkout otherwise. */
  baseRef?: string | null;
  /** Told when the remote could not be reached and the start may be out of date. */
  onWarning?: (message: string) => void;
}): Promise<ChatThreadWorktree> {
  const label = threadWorktreeLabel(args.title, [{ role: 'user', text: args.firstMessage ?? '' }]);
  // A backend that does not know `preferredBranch` yet (a remote workspace on an
  // older version) would put two chats in one folder without the id.
  const branch = deriveWorktreeBranch(args.threadId, titleSlug(label));
  try {
    const raw = await whileCreatingWorktree(() => backendInvoke<{
      path: string;
      branch: string;
      base_branch: string;
      base_commit: string;
      warning?: string | null;
    }>('workspace_git_create_worktree', {
      projectId: args.projectId,
      branch,
      preferredBranch: threadBranchName(label),
      threadId: args.threadId,
      ...(args.baseRef ? { baseRef: args.baseRef } : {}),
    }));
    if (!raw?.path) throw new Error('the checkout has no path');
    if (raw.warning) args.onWarning?.(raw.warning);
    return {
      path: raw.path,
      branch: raw.branch || branch,
      baseBranch: raw.base_branch || 'main',
      baseCommit: raw.base_commit || '',
      createdAt: Date.now(),
    };
  } catch (error) {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
    throw new Error(`Could not isolate this thread in a worktree: ${message}`);
  }
}

/**
 * Remove a thread's checkout. Best-effort: the branch is kept, because it may
 * hold work the user has not shipped yet.
 */
export async function removeThreadWorktree(
  projectId: string,
  worktree: ChatThreadWorktree,
): Promise<boolean> {
  try {
    await backendInvoke('workspace_git_remove_worktree', {
      projectId,
      worktreePath: worktree.path,
      deleteBranch: false,
      branch: worktree.branch,
    });
    return true;
  } catch (error) {
    console.warn('Thread worktree removal failed:', error);
    return false;
  }
}

/**
 * Commit everything in the thread's checkout, push the branch and open a pull
 * request — the whole "I'm done" step in one call.
 *
 * Runs locally with the stored GitHub token, so it is a plain `invoke`: routing
 * this to a remote workspace would look for the token on the wrong machine.
 */
export async function commitAndOpenPullRequest(args: {
  projectId: string;
  threadId: string;
  repoPath?: string | null;
  title: string;
  body?: string | null;
  base?: string | null;
}): Promise<ThreadShipResult> {
  const raw = await invoke<ThreadShipResult>('workspace_git_commit_and_open_pr', {
    projectId: args.projectId,
    repoPath: args.repoPath ?? null,
    title: args.title,
    body: args.body ?? null,
    base: args.base ?? null,
  });
  return {
    branch: raw.branch ?? '',
    base: raw.base ?? '',
    committed: raw.committed === true,
    commitSubject: raw.commitSubject ?? null,
    headSha: raw.headSha ?? '',
    pushed: raw.pushed === true,
    prUrl: raw.prUrl ?? null,
    prNumber: raw.prNumber ?? null,
    prCreated: raw.prCreated === true,
    prError: raw.prError ?? null,
    compareUrl: raw.compareUrl ?? '',
  };
}

export type PullRequestLiveState = {
  state: 'open' | 'closed' | 'merged';
  autoMerge: boolean;
  headSha: string;
  localHeadMatches: boolean;
};

/**
 * Ask GitHub to merge the PR once its checks pass (or merge now when there is
 * nothing to wait for). Local like the ship call: the token lives on this machine.
 */
export async function enablePullRequestAutoMerge(args: {
  projectId: string;
  repoPath?: string | null;
  prNumber: number;
  method?: 'squash' | 'merge' | 'rebase';
}): Promise<{ enabled: boolean; merged: boolean; message: string }> {
  return invoke('workspace_git_enable_auto_merge', {
    projectId: args.projectId,
    repoPath: args.repoPath ?? null,
    prNumber: args.prNumber,
    method: args.method ?? 'squash',
  });
}

export async function readPullRequestState(args: {
  projectId: string;
  repoPath?: string | null;
  prNumber: number;
}): Promise<PullRequestLiveState> {
  return invoke('workspace_git_pr_state', {
    projectId: args.projectId,
    repoPath: args.repoPath ?? null,
    prNumber: args.prNumber,
  });
}

/**
 * Retire a thread's checkout after its PR merged: remove the worktree and its
 * branch. Only when the checkout still holds exactly what was merged, so work
 * written after the PR was opened is never deleted. Returns whether it settled.
 */
export async function settleMergedCheckout(
  projectId: string,
  worktree: ChatThreadWorktree,
  live: PullRequestLiveState,
): Promise<boolean> {
  if (live.state !== 'merged' || !live.localHeadMatches || worktree.shared) return false;
  try {
    await backendInvoke('workspace_git_remove_worktree', {
      projectId,
      worktreePath: worktree.path,
      deleteBranch: true,
      branch: worktree.branch,
    });
    return true;
  } catch (error) {
    console.warn('Merged checkout cleanup failed:', error);
    return false;
  }
}

/** Store the ship outcome on the thread in the shape the thread type persists. */
export function toThreadPullRequest(result: ThreadShipResult, at = Date.now()): ChatThreadPullRequest {
  return {
    url: result.prUrl,
    number: result.prNumber,
    compareUrl: result.compareUrl,
    branch: result.branch,
    base: result.base,
    openedAt: at,
  };
}

/**
 * One line describing what actually happened.
 *
 * The awkward cases are the point: a push that succeeded without a pull request
 * is a success, not a failure, and saying "opened" twice for a reused PR would
 * be a lie the user could check by clicking the link.
 */
export function shipSummary(result: ThreadShipResult): { headline: string; detail: string } {
  const pushed = result.committed
    ? `Committed${result.commitSubject ? ` “${result.commitSubject}”` : ''}`
    : 'Nothing new to commit';
  if (result.prUrl && result.prNumber) {
    return result.prCreated
      ? { headline: `Opened pull request #${result.prNumber}`, detail: `${pushed} and pushed ${result.branch}.` }
      : {
        headline: `Pull request #${result.prNumber} was already open`,
        detail: `${pushed}; ${result.branch} is up to date on GitHub.`,
      };
  }
  if (result.pushed) {
    return {
      headline: 'Branch pushed — open the pull request by hand',
      detail: result.prError
        ? `${pushed}. ${result.prError}`
        : `${pushed}; GitHub did not return a pull request.`,
    };
  }
  return {
    headline: 'Nothing to ship yet',
    detail: result.prError ?? `${pushed}; no branch was pushed.`,
  };
}
