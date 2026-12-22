import { useChatWorkspace } from './chatWorkspace';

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
  const { inWorktree, branch } = useChatWorkspace(projectId, projectRoot, cwd, busy);
  return (
    <div className="chat-workspace-row">
      <span title={cwd}>{inWorktree ? 'Worktree' : 'Main checkout'}</span>
      {branch && (
        <span className="chat-workspace-row-branch" title={`Branch: ${branch}`}>
          <span aria-hidden="true">⑂</span> {branch}
        </span>
      )}
    </div>
  );
}
