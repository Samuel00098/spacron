export type ProjectEntry = {
  id: string; name: string; icon?: string; path?: string;
  lastOpened?: number; pinned?: boolean; chatCount?: number; chatTitles?: string[];
};
export type ProjectSort = 'desktop' | 'az' | 'za' | 'recent';

/** Filters and orders the project list the way the desktop sidebar does. */
export function filterProjects(projects: ProjectEntry[], query: string, sort: ProjectSort): ProjectEntry[] {
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? projects.filter((project) => [project.name, project.path ?? '', ...(project.chatTitles ?? [])]
      .some((text) => text.toLowerCase().includes(needle)))
    : projects.slice();
  if (sort === 'desktop') return matches;
  const byName = (a: ProjectEntry, b: ProjectEntry) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const ordered = matches.sort(sort === 'az' ? byName : sort === 'za' ? (a, b) => byName(b, a)
    : (a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
  // Pinned projects stay on top, as in the desktop sidebar.
  return [...ordered.filter((project) => project.pinned), ...ordered.filter((project) => !project.pinned)];
}
