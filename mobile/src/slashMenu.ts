export type MenuRow = { name: string; description: string; kind: 'prompt' | 'skill' | 'command' | 'plugin' | 'other'; source: string; insert: string };

const GROUPS: { kind: MenuRow['kind']; title: string }[] = [
  { kind: 'prompt', title: 'Saved prompts' },
  { kind: 'skill', title: 'Skills' },
  { kind: 'command', title: 'Custom commands' },
  { kind: 'plugin', title: 'Plugins' },
  { kind: 'other', title: 'Skills from other agents' },
];
const MAX_SHOWN = 60;

/** The text after a leading `/`, or null when the draft is not a menu search. */
export const menuQuery = (draft: string) => /^\/(\S*)$/.exec(draft)?.[1] ?? null;

/** Matching rows by group, names that start with the search first. */
export function menuGroups(rows: MenuRow[], query: string) {
  const search = query.toLowerCase();
  const place = (row: MenuRow) => row.name.replace(/^[/$@]/, '').toLowerCase().indexOf(search);
  let left = MAX_SHOWN;
  return GROUPS.flatMap(({ kind, title }) => {
    const found = rows.filter((row) => row.kind === kind && place(row) >= 0)
      .sort((a, b) => Number(place(a) > 0) - Number(place(b) > 0)).slice(0, left);
    left -= found.length;
    return found.length ? [{ title, rows: found }] : [];
  });
}
