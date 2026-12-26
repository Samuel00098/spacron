import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog';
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
  const [checking, setChecking] = useState(false);
  const [merging, setMerging] = useState(false);
  const [pending, setPending] = useState<{ branch: string; target: string } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // The project folder may have changed branch since the list was last read.
  useEffect(() => {
    if (inWorktree) void refreshProjectWorktrees(projectId, projectRoot);
  }, [inWorktree, projectId, projectRoot]);

  if (!inWorktree || !target) return null;

  const requestMerge = async () => {
    setChecking(true);
    try {
      const branch = await chatWorktreeBranch(projectId, cwd);
      if (!branch) {
        showToast('This worktree is not on a branch, so there is nothing to merge.', 'warning', 8000);
        return;
      }
      setPending({ branch, target });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error', 10000);
    } finally {
      setChecking(false);
    }
  };

  const closeDialog = () => {
    if (merging) return;
    setPending(null);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const confirmMerge = async () => {
    if (!pending || merging) return;
    const { branch, target: mergeTarget } = pending;
    setMerging(true);
    try {
      await mergeChatWorktree({ projectId, cwd, branch, target: mergeTarget });
      setPending(null);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error', 10000);
    } finally {
      setMerging(false);
      void refreshProjectWorktrees(projectId, projectRoot);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="standalone-structured-browser-btn project-list-chat-merge"
        disabled={busy || checking || merging}
        title={busy ? 'Wait for the running turn to finish first' : `Merge this chat's worktree into ${target} in your project folder. Nothing is pushed.`}
        onClick={() => void requestMerge()}
      >
        {merging ? 'Merging…' : `Merge into ${target}`}
      </button>
      {pending && createPortal(
        <ConfirmDialog
          title={`Merge ${pending.branch} into ${pending.target}?`}
          body="Uncommitted changes in the worktree are committed to its branch first. Nothing is pushed, and the worktree stays for this chat."
          confirmLabel={merging ? 'Merging…' : `Merge into ${pending.target}`}
          confirmDisabled={merging || busy}
          onCancel={closeDialog}
          onConfirm={() => void confirmMerge()}
        />,
        document.body,
      )}
    </>
  );
}
