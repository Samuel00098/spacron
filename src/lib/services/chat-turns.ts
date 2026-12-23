/**
 * Groups a chat's rows into turns, so the thread can show one "Worked for …"
 * header per turn and fold the steps behind it once the answer is in.
 */

export interface TurnRow {
  id: string;
  /** `notice`: a status line, folded only when it comes before the answer. */
  kind: 'user' | 'assistant' | 'activity' | 'notice' | 'other';
  /** When the row's first and last entries were written, in ms. */
  time: number | null;
  lastTime?: number | null;
  /** Never folded: the row shows something the reader should not lose. */
  keep?: boolean;
}

export interface ChatTurn {
  /** Id of the user row that opened the turn. */
  id: string;
  start: number;
  /** Rows (indexes) that lead up to the answer; empty while there is no answer. */
  steps: number[];
  startedAt: number | null;
  endedAt: number | null;
}

export function chatTurns(rows: TurnRow[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (let start = 0; start < rows.length; start += 1) {
    if (rows[start].kind !== 'user') continue;
    let end = start + 1;
    while (end < rows.length && rows[end].kind !== 'user') end += 1;
    let answer = -1;
    let endedAt: number | null = null;
    for (let i = start + 1; i < end; i += 1) {
      if (rows[i].kind === 'assistant') answer = i;
      const at = rows[i].lastTime ?? rows[i].time;
      if (at != null && (endedAt == null || at > endedAt)) endedAt = at;
    }
    const steps: number[] = [];
    if (answer >= 0) {
      for (let i = start + 1; i < end; i += 1) {
        const { kind, keep } = rows[i];
        if (i !== answer && !keep && (kind === 'activity' || kind === 'assistant' || (kind === 'notice' && i < answer))) steps.push(i);
      }
    }
    turns.push({ id: rows[start].id, start, steps, startedAt: rows[start].time, endedAt });
  }
  return turns;
}

/** Time from start to end, or null when either is unknown or they are out of order. */
export function turnElapsed(startedAt: number | null, endedAt: number | null): number | null {
  if (startedAt == null || endedAt == null || endedAt < startedAt) return null;
  return endedAt - startedAt;
}

interface SentRow { id: number; key: string; usersBefore: number }

/**
 * Remembers which landed user message came from which send, so the row keeps its
 * identity (and its place on screen) when the real message replaces the pending one.
 */
export function claimLandedSends(
  claimed: Map<string, number>,
  sends: readonly SentRow[],
  waiting: readonly SentRow[],
  users: readonly { id: string; key: string }[],
): void {
  const stillWaiting = new Set(waiting.map((send) => send.id));
  const done = new Set(claimed.values());
  for (const send of sends) {
    if (stillWaiting.has(send.id) || done.has(send.id)) continue;
    const free = users.slice(send.usersBefore).filter((user) => !claimed.has(user.id));
    const match = free.find((user) => user.key === send.key) ?? free[0];
    if (match) claimed.set(match.id, send.id);
  }
}
