import { listChatTrees } from '$lib/components/workspace/chatWorkspace';
import { emptyOrNewProjectListChat } from '$lib/services/structured-chat/standalone-structured';
import { showProjectListChat } from '$lib/stores/chatNavigation';
import { noteProjectChatShown } from '$lib/stores/defaultChat';
import { refreshProjectWorktrees } from '$lib/stores/projectWorktrees';

/**
 * The folder of the worktree that has `branch` checked out. Null when Spacron did
 * not make that worktree: git reports the branch as taken, but not where.
 */
export async function findBranchWorktree(projectId: string, root: string, branch: string): Promise<string | null> {
  const rows = await refreshProjectWorktrees(projectId, root).catch(() => []);
  const listed = rows.find((row) => !row.is_main && !row.missing && row.branch === branch);
  if (listed) return listed.path;
  const chatTrees = await listChatTrees(projectId).catch(() => []);
  return chatTrees.find((tree) => tree.branch === branch)?.path ?? null;
}

/** Show a blank chat that works in the worktree, reusing one already waiting there. */
export function openChatInWorktree(projectId: string, path: string): void {
  noteProjectChatShown(projectId);
  showProjectListChat(projectId, emptyOrNewProjectListChat(projectId, path).id);
}
