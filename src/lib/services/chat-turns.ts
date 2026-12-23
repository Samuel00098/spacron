// Turn grouping is shared with the phone app.
export { chatTurns, turnElapsed, type ChatTurn, type TurnRow } from '../../../mobile/shared/chatTurns';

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
