import { NO_PROJECT_SCOPE, type ScopePopoverProject } from './ProjectsScopePopover';

/**
 * Where the sidebar's New thread button starts one without asking, or null when
 * the user has to pick. A sidebar showing one project already says where the
 * thread belongs; Shift+click means the project that is open.
 */
export function newThreadTarget(input: {
  shiftKey: boolean;
  selectedScopes: readonly string[];
  /** The project the sidebar is narrowed to, when it is exactly one. */
  scopedProject: ScopePopoverProject | null;
  projects: readonly ScopePopoverProject[];
  activeProjectId: string | null;
}): ScopePopoverProject | typeof NO_PROJECT_SCOPE | null {
  if (input.shiftKey) {
    return input.projects.find((project) => project.projectId !== null && project.projectId === input.activeProjectId) ?? null;
  }
  if (input.selectedScopes.length !== 1) return null;
  return input.selectedScopes[0] === NO_PROJECT_SCOPE ? NO_PROJECT_SCOPE : input.scopedProject;
}
