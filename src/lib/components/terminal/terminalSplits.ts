import { writable } from '$lib/stores/storeCompat';

/** One sidebar terminal tab holding several shells. As in T3 Code, the whole
 *  tab has ONE direction: `row` puts them side by side, `column` stacks them. */
export type SplitDirection = 'row' | 'column';
export type TerminalSplit = { ids: number[]; direction: SplitDirection };

export const MAX_TERMINALS_PER_SPLIT = 4;

/** Every split, across projects (session ids are unique app-wide). Shells in no
 *  split are simply a tab of their own. Module-level so a split survives the
 *  sidebar closing. */
export const terminalSplits = writable<TerminalSplit[]>([]);

/** The split holding `id`, reduced to the shells still open; null when `id` stands alone. */
export function splitOf(splits: TerminalSplit[], id: number | null, liveIds: number[]): TerminalSplit | null {
  if (id == null) return null;
  const split = splits.find((entry) => entry.ids.includes(id));
  if (!split) return null;
  const ids = split.ids.filter((entry) => liveIds.includes(entry));
  return ids.length > 1 && ids.includes(id) ? { ...split, ids } : null;
}

/** Add `newId` to the split holding `baseId` (or start one) and set its direction. */
export function addToSplit(
  splits: TerminalSplit[],
  baseId: number,
  newId: number,
  direction: SplitDirection,
): TerminalSplit[] {
  const at = splits.findIndex((entry) => entry.ids.includes(baseId));
  if (at === -1) return [...splits, { ids: [baseId, newId], direction }];
  return splits.map((entry, i) => (i === at
    ? { ids: entry.ids.includes(newId) ? entry.ids : [...entry.ids, newId], direction }
    : entry));
}

export function removeFromSplits(splits: TerminalSplit[], id: number): TerminalSplit[] {
  if (!splits.some((entry) => entry.ids.includes(id))) return splits;
  return splits
    .map((entry) => ({ ...entry, ids: entry.ids.filter((other) => other !== id) }))
    .filter((entry) => entry.ids.length > 1);
}

/** The shell to show after `closingId` goes: its split neighbour, else the next tab. */
export function neighbourOf(splits: TerminalSplit[], closingId: number, liveIds: number[]): number | null {
  const pool = splitOf(splits, closingId, liveIds)?.ids ?? liveIds;
  const rest = pool.filter((id) => id !== closingId);
  return rest[Math.min(Math.max(pool.indexOf(closingId), 0), rest.length - 1)] ?? null;
}
