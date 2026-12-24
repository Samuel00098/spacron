/**
 * What structured chats did, kept in memory for the "While you were away" card.
 *
 * Its own small module so the chat notifier can write here without loading the
 * card or the orchestrator. Nothing is saved: the inbox is the lasting record.
 */
export type AwayOutcome = 'done' | 'failed' | 'needs';

export interface AwayEvent {
  paneId: number;
  projectId: string | null;
  agentName: string;
  title: string;
  outcome: AwayOutcome;
  /** What the agent said about it, when it said anything. */
  detail: string;
  ts: number;
}

/** Newest per chat, so a long absence cannot grow this without bound. */
const latest = new Map<number, AwayEvent>();
const MAX_CHATS = 200;

export function noteAwayEvent(event: AwayEvent): void {
  latest.delete(event.paneId);
  latest.set(event.paneId, event);
  if (latest.size > MAX_CHATS) latest.delete(latest.keys().next().value as number);
}

/** The chat moved on (answered from the phone, say), so it no longer waits for anyone. */
export function clearAwayNeed(paneId: number): void {
  if (latest.get(paneId)?.outcome === 'needs') latest.delete(paneId);
}

export function awayEvents(): AwayEvent[] {
  return [...latest.values()];
}

export function resetAwayLogForTesting(): void {
  latest.clear();
}
