import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { backendInvoke } from '$lib/services/backend';
import { listWorktreesOnDisk, mergeTaskWorktree } from '$lib/services/orchestrator/worktree-manager';
import { isPathInside, worktreeForPath } from '$lib/services/project-worktrees';
import { worktreeBranchVersion } from '$lib/services/thread-worktree';
import { showToast } from '$lib/stores/notification';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';

/** The worktree a chat works in and the branch it would merge into. */
export interface ChatWorktree {
  projectId: string;
  cwd: string;
  branch: string;
  target: string;
}

const trimmed = (root: string) => root.replace(/[\\/]+$/, '');
/** Made for one chat; these are not in the project's worktree list. */
const isChatTree = (root: string, cwd: string) => isPathInside(cwd, `${trimmed(root)}/.spacron/worktrees`);

export function isInWorktree(root: string, cwd: string): boolean {
  return isChatTree(root, cwd) || isPathInside(cwd, `${trimmed(root)}/.spacron/trees`);
}

/** The branch checked out in a chat's worktree; null when it is on none. */
export async function chatWorktreeBranch(projectId: string, cwd: string): Promise<string | null> {
  const { branch } = await backendInvoke<{ branch: string }>('workspace_git_worktree_diff_stat', {
    projectId, worktreePath: cwd,
  });
  return branch && branch !== 'HEAD' ? branch : null;
}

export interface ChatTree { path: string; branch: string | null; name: string; is_main: false }

/** The worktrees made for chats and agents, which the project's own list leaves out. */
export async function listChatTrees(projectId: string): Promise<ChatTree[]> {
  const paths = await listWorktreesOnDisk(projectId);
  return Promise.all(paths.map(async (path) => ({
    path,
    branch: await chatWorktreeBranch(projectId, path).catch(() => null),
    name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    is_main: false as const,
  })));
}

/** The chat's worktree when it holds work the project folder does not have. */
export async function unmergedChatWorktree(projectId: string, root: string, cwd: string): Promise<ChatWorktree | null> {
  if (!isInWorktree(root, cwd)) return null;
  const [branch, rows] = await Promise.all([
    chatWorktreeBranch(projectId, cwd),
    refreshProjectWorktrees(projectId, root),
  ]);
  const target = rows.find((row) => row.is_main)?.branch;
  if (!branch || !target) return null;
  const pending = await backendInvoke<boolean>('workspace_git_worktree_has_changes', {
    projectId, worktreePath: cwd, baseCommit: target, branch,
  });
  return pending ? { projectId, cwd, branch, target } : null;
}

/** Merge and say how it went. The worktree stays. False when nothing was merged in. */
export async function mergeChatWorktree({ projectId, cwd, branch, target }: ChatWorktree): Promise<boolean> {
  try {
    // The backend refuses if the project folder has left `target` meanwhile.
    const result = await mergeTaskWorktree(projectId, {
      path: cwd, branch, baseBranch: target, baseCommit: '', createdAt: 0,
    }, false);
    if (result.alreadyUpToDate) showToast(`Nothing to merge. ${target} already has everything from ${branch}.`, 'info', 6000);
    else if (result.success) showToast(`Merged ${branch} into ${result.mergedInto}.`, 'success', 6000);
    else showToast(result.message || 'Merge failed.', result.conflicted ? 'warning' : 'error', 14000, true);
    return result.success || Boolean(result.alreadyUpToDate);
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), 'error', 10000);
    return false;
  }
}

/** Where a chat works, read again when `busy` changes and when the window is focused. */
export function useChatWorkspace(projectId: string, projectRoot: string, cwd: string, busy = false) {
  const chatTree = isChatTree(projectRoot, cwd);
  const inWorktree = isInWorktree(projectRoot, cwd);
  const listed = worktreeForPath(useStore(worktreesByProject)[projectId] ?? [], cwd);
  const branchVersion = useStore(worktreeBranchVersion);
  const [chatBranch, setChatBranch] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const read = () => {
      if (!chatTree) {
        void refreshProjectWorktrees(projectId, projectRoot);
        return;
      }
      chatWorktreeBranch(projectId, cwd)
        .catch(() => null)
        .then((branch) => { if (!stale) setChatBranch(branch); });
    };
    read();
    window.addEventListener('focus', read);
    return () => { stale = true; window.removeEventListener('focus', read); };
  }, [chatTree, projectId, projectRoot, cwd, busy, branchVersion]);

  return {
    inWorktree,
    branch: chatTree ? chatBranch : inWorktree && listed?.is_main ? null : listed?.branch ?? null,
  };
}
