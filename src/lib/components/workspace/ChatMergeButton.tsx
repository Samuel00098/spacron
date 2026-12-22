import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { showToast } from '$lib/stores/notification';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';
import { chatWorktreeBranch, isInWorktree, mergeChatWorktree } from './chatWorkspace';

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
  const inWorktree = isInWorktree(projectRoot, cwd);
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
      const branch = await chatWorktreeBranch(projectId, cwd);
      if (!branch) {
        showToast('This worktree is not on a branch, so there is nothing to merge.', 'warning', 8000);
        return;
      }
      if (!window.confirm(
        `Merge ${branch} into ${target}?\n\nUncommitted changes in the worktree are committed to its branch first. Nothing is pushed, and the worktree stays for this chat.`,
      )) return;
      await mergeChatWorktree({ projectId, cwd, branch, target });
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
