import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { backendInvoke } from '$lib/services/backend';
import { isPathInside, worktreeForPath } from '$lib/services/project-worktrees';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';

interface Props {
  projectId: string;
  projectRoot: string;
  /** The folder the chat works in. */
  cwd: string;
  /** The agent is working; its branch is read again when the turn ends. */
  busy: boolean;
}

/** Under the composer of a started chat: where it works on the left, the
 *  checked-out branch on the right (Settings > Chat). */
export default function ChatWorkspaceRow({ projectId, projectRoot, cwd, busy }: Props) {
  const root = projectRoot.replace(/[\\/]+$/, '');
  // Chat worktrees are not in the project's worktree list, so git is asked.
  const chatTree = isPathInside(cwd, `${root}/.spacron/worktrees`);
  const listed = worktreeForPath(useStore(worktreesByProject)[projectId] ?? [], cwd);
  const [chatBranch, setChatBranch] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const read = () => {
      if (!chatTree) {
        void refreshProjectWorktrees(projectId, projectRoot);
        return;
      }
      backendInvoke<{ branch: string }>('workspace_git_worktree_diff_stat', { projectId, worktreePath: cwd })
        .then(({ branch }) => { if (!stale) setChatBranch(branch || null); })
        .catch(() => { if (!stale) setChatBranch(null); });
    };
    read();
    window.addEventListener('focus', read);
    return () => { stale = true; window.removeEventListener('focus', read); };
  }, [chatTree, projectId, projectRoot, cwd, busy]);

  const inWorktree = chatTree || isPathInside(cwd, `${root}/.spacron/trees`);
  const branch = chatTree ? chatBranch : inWorktree && listed?.is_main ? null : listed?.branch;

  return (
    <div className="chat-workspace-row">
      <span title={cwd}>{inWorktree ? 'Worktree' : 'Main checkout'}</span>
      {branch && (
        <span className="chat-workspace-row-branch" title={`Branch: ${branch}`}>
          <span aria-hidden="true">⑂</span> {branch === 'HEAD' ? 'No branch' : branch}
        </span>
      )}
    </div>
  );
}
