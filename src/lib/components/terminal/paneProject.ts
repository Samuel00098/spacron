import { isNoProjectTerminalId } from '$lib/stores/terminal';

/**
 * The project a terminal pane belongs to, and the folder it shows, copies and
 * restarts in. A no-project shell has no project at all: borrowing the open one
 * would give it that project's folder.
 */
export function resolvePaneProject<P extends { root_path: string }>(input: {
  session: { projectId?: string | null; cwd?: string | null } | null | undefined;
  /** The session belongs to a project other than the visible one. */
  foreign: boolean;
  openProjects: ReadonlyMap<string, P>;
  activeProject: P | null;
  /** Folder the shell last reported being in. */
  liveCwd: string | null | undefined;
}): { project: P | null; folder: string | null; noProject: boolean } {
  const { session, foreign, openProjects, activeProject, liveCwd } = input;
  if (session && isNoProjectTerminalId(session.projectId)) {
    return { project: null, folder: liveCwd || session.cwd || null, noProject: true };
  }
  const project = foreign && session?.projectId
    ? openProjects.get(session.projectId) ?? activeProject
    : activeProject;
  return { project, folder: liveCwd || project?.root_path || null, noProject: false };
}
