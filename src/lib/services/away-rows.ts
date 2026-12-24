import { get } from '$lib/stores/storeCompat';
import { projects } from '$lib/stores/workspace';
import { chatMessages, orchestratorTasks, sessionIsRunning } from '$lib/stores/orchestrator';
import { mailbox, getMailboxCards } from '$lib/services/orchestrator/mailbox';
import { getClearedBefore, getClearedIds, getReadIds, mergeInboxEntries } from '$lib/services/orchestrator/inbox';
import { awayEvents, type AwayOutcome } from './away-log';
import { buildAwayRows, type AwayRow } from './away-summary';

/** More than this and the summary stops being a glance; the inbox has the rest. */
export const AWAY_MAX_ROWS = 6;
export const AWAY_LABEL: Record<AwayOutcome, string> = { needs: 'Needs your answer', failed: 'Failed', done: 'Finished' };

function inboxEntries() {
  const chat = get(chatMessages);
  const ids = new Set([...get(projects).keys(), ...Object.keys(chat), ...Object.keys(get(mailbox))]);
  return [...ids].flatMap((id) => mergeInboxEntries(
    getMailboxCards(id, { limit: 100, actionableOnly: true, includeSeen: true }),
    (chat[id] ?? []).filter((message) => message.completion),
    getReadIds(id),
    getClearedIds(id),
    getClearedBefore(id),
  ).map((entry) => ({ ...entry, projectId: id })));
}

function paneForTask(taskId: string): number | null {
  const task = get(orchestratorTasks).find((candidate) => candidate.id === taskId);
  const sessionId = task?.assignedSessionId ?? task?.lastSessionId ?? null;
  return task && sessionId != null && sessionIsRunning(task.projectId, sessionId) ? sessionId : null;
}

/** What every agent, in every project, finished or got stuck on between two times. */
export function currentAwayRows(since: number, until: number): AwayRow[] {
  return buildAwayRows(awayEvents(), inboxEntries(), since, until, paneForTask);
}
