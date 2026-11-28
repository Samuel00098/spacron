/**
 * What the system asked Spacron to open ("Open with", a terminal argument,
 * Finder). A file opens in the editor, inside the project that already holds it,
 * or with its folder opened as a project.
 */
import { get } from '$lib/stores/storeCompat';
import { openFile } from '$lib/stores/editor';
import { openProjectByPath, recentWorkspaces } from '$lib/stores/workspace';

export interface LaunchTarget {
  folder: string;
  file: string | null;
}

function comparable(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '');
  // Windows paths ignore case.
  return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** The deepest known project folder holding `file`, if any. */
export function projectHolding(file: string, projects: string[]): string | null {
  const target = comparable(file);
  return projects
    .filter((project) => project && target.startsWith(`${comparable(project)}/`))
    .sort((a, b) => b.length - a.length)[0] ?? null;
}

export async function openLaunchTargets(targets: LaunchTarget[]): Promise<void> {
  for (const { folder, file } of targets) {
    const known = get(recentWorkspaces).flatMap((workspace) => workspace.project_paths ?? []);
    await openProjectByPath((file && projectHolding(file, known)) || folder);
    if (file) await openFile(file);
  }
}
