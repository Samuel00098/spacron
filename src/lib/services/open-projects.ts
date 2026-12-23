import { get } from '$lib/stores/storeCompat';
import {
  activeProjectId,
  openWorkspace,
  projects,
  recentWorkspaces,
  switchToProject,
} from '$lib/stores/workspace';
import { noteProjectChatShown } from '$lib/stores/defaultChat';
import type { Workspace } from '$lib/types/workspace';
import { normalizeProjectPath } from '$lib/utils/paths';

/** A project in the sidebar. Only the loaded workspace's projects are in the `projects` store. */
export interface OpenProject {
  workspaceId: string;
  name: string;
  root_path: string;
}

const folderNameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Every project in the sidebar, loaded or not. */
export function listOpenProjects(workspaces: readonly Workspace[]): OpenProject[] {
  const byPath = new Map<string, OpenProject>();
  for (const ws of workspaces) {
    const paths = (ws.project_paths ?? []).filter(Boolean);
    for (const path of paths) {
      const key = normalizeProjectPath(path);
      if (byPath.has(key)) continue;
      const name = paths.length > 1 ? folderNameOf(path) : ws.name || folderNameOf(path);
      byPath.set(key, { workspaceId: ws.id, name, root_path: path });
    }
  }
  return [...byPath.values()];
}

/** Switch to a sidebar project, loading its workspace first when needed. Returns its id. */
export async function activateOpenProject(target: { workspaceId: string | null; root_path: string }): Promise<string> {
  const key = normalizeProjectPath(target.root_path);
  const loaded = () => [...get(projects).values()].find((entry) => normalizeProjectPath(entry.root_path) === key);
  let project = loaded();
  if (!project && target.workspaceId) {
    recentWorkspaces.update((list) =>
      list.map((ws) => (ws.id === target.workspaceId ? { ...ws, active_project_path: target.root_path } : ws)));
    await openWorkspace(target.workspaceId);
    project = loaded();
  }
  if (!project) throw new Error('Could not open this project.');
  // The caller shows a chat of its own, so the project must not open its top one.
  noteProjectChatShown(project.id);
  if (get(activeProjectId) !== project.id) switchToProject(project.id);
  return project.id;
}
