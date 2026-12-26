/**
 * How a structured chat's turn is about to end, in the agent's own words. Held
 * from the moment it says so until the turn's events are out, so the label,
 * the inbox and the pop-up all tell the user the same thing.
 */
import { stripFollowUpItems } from '$lib/services/follow-up-suggestions';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { askTitle } from './ask';
import { trailingAssistantTextAsk } from './text-questions';

export interface TurnReport {
  state: 'needs_input' | 'done' | 'failed';
  detail: string;
}

const reports = new Map<number, TurnReport>();

export function noteTurnReport(paneId: number, state: TurnReport['state'] | 'working', detail: string): void {
  if (state === 'working') reports.delete(paneId);
  else reports.set(paneId, { state, detail: detail.trim() });
}

export const turnReport = (paneId: number): TurnReport | undefined => reports.get(paneId);

/** Forget one chat's report, or every one. */
export function clearTurnReport(paneId?: number): void {
  if (paneId === undefined) reports.clear();
  else reports.delete(paneId);
}

/**
 * The turn just ended. A reply that ends on a question opens a question card
 * though the protocol sent no request, so it waits on the user even if the
 * agent called itself done.
 */
export function settleTurnReport(paneId: number, items: readonly TerminalChatItem[]): TurnReport | undefined {
  const report = reports.get(paneId);
  if (report && report.state !== 'done') return report;
  const ask = trailingAssistantTextAsk(stripFollowUpItems([...items]));
  if (ask) noteTurnReport(paneId, 'needs_input', askTitle(ask.questions));
  return reports.get(paneId);
}
