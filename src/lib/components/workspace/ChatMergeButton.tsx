import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { backendInvoke } from '$lib/services/backend';
import { mergeTaskWorktree } from '$lib/services/orchestrator/worktree-manager';
import { isPathInside } from '$lib/services/project-worktrees';
import { showToast } from '$lib/stores/notification';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';

interface Props {
  projectId: string;
  projectRoot: string;
  /** The folder the chat works in. */
  cwd: string;
  /** An agent is editing this folder: merging now would take half its work. */
  busy: boolean;
}

/** Merge a chat's worktree into the project folder. Draws nothing for a chat
 *  that already works there. */
export default function ChatMergeButton({ projectId, projectRoot, cwd, busy }: Props) {
  const root = projectRoot.replace(/[\\/]+$/, '');
  const inWorktree = isPathInside(cwd, `${root}/.spacron/worktrees`) || isPathInside(cwd, `${root}/.spacron/trees`);
  const target = useStore(worktreesByProject)[projectId]?.find((row) => row.is_main)?.branch ?? null;
  const [merging, setMerging] = useState(false);

  // The project folder may have changed branch since the list was last read.
  useEffect(() => {
    if (inWorktree) void refreshProjectWorktrees(projectId, projectRoot);
  }, [inWorktree, projectId, projectRoot]);

  if (!inWorktree || !target) return null;

  const merge = async () => {
    setMerging(true);
    try {
      const { branch } = await backendInvoke<{ branch: string }>('workspace_git_worktree_diff_stat', {
        projectId, worktreePath: cwd,
      });
      if (!branch || branch === 'HEAD') {
        showToast('This worktree is not on a branch, so there is nothing to merge.', 'warning', 8000);
        return;
      }
      if (!window.confirm(
        `Merge ${branch} into ${target}?\n\nUncommitted changes in the worktree are committed to its branch first. Nothing is pushed, and the worktree stays for this chat.`,
      )) return;
      // The backend refuses if the project folder has left `target` meanwhile.
      const result = await mergeTaskWorktree(projectId, {
        path: cwd, branch, baseBranch: target, baseCommit: '', createdAt: 0,
      }, false);
      if (result.alreadyUpToDate) showToast(`Nothing to merge. ${target} already has everything from ${branch}.`, 'info', 6000);
      else if (result.success) showToast(`Merged ${branch} into ${result.mergedInto}.`, 'success', 6000);
      else showToast(result.message || 'Merge failed.', result.conflicted ? 'warning' : 'error', 14000, true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error', 10000);
    } finally {
      setMerging(false);
      void refreshProjectWorktrees(projectId, projectRoot);
    }
  };

  return (
    <button
      type="button"
      className="standalone-structured-browser-btn project-list-chat-merge"
      disabled={busy || merging}
      title={busy ? 'Wait for the running turn to finish first' : `Merge this chat's worktree into ${target} in your project folder. Nothing is pushed.`}
      onClick={() => void merge()}
    >
      {merging ? 'Merging…' : `Merge into ${target}`}
    </button>
  );
}
