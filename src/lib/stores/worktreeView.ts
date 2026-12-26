import { get, writable } from '$lib/stores/storeCompat';

/**
 * Which worktree Source Control and Files are currently browsing for a project.
 *
 * Absent means the main project checkout. Unlike `activeWorktreeByProject`
 * (which only tracks `.spacron/trees/` project worktrees for Orca-style agent
 * launching), this covers both project worktrees and agent/chat worktrees
 * (`.spacron/worktrees/`) so clicking any worktree branch switches Files and
 * Source Control directly into that worktree directory.
 */
export interface ViewedWorktree {
  path: string;
  branch: string;
}

export const viewedWorktreeByProject = writable<Record<string, ViewedWorktree>>({});

export function setViewedWorktree(projectId: string, entry: ViewedWorktree | null): void {
  if (!projectId) return;
  viewedWorktreeByProject.update((all) => {
    const next = { ...all };
    if (!entry) delete next[projectId];
    else next[projectId] = entry;
    return next;
  });
}

export function clearViewedWorktree(projectId: string): void {
  setViewedWorktree(projectId, null);
}

export function getViewedWorktree(projectId: string | null | undefined): ViewedWorktree | null {
  if (!projectId) return null;
  return get(viewedWorktreeByProject)[projectId] ?? null;
}
