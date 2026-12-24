import type { AwayEvent, AwayOutcome } from './away-log';
import type { InboxEntry } from './orchestrator/inbox';

/** Shorter gaps than this are a pause, not an absence. */
export const AWAY_AFTER_MS = 5 * 60 * 1000;

export interface AwayRow {
  key: string;
  outcome: AwayOutcome;
  projectId: string | null;
  agentName: string;
  title: string;
  detail: string;
  ts: number;
  /** The chat or terminal to open, when it is known. */
  paneId: number | null;
  /** Inbox entries this row stands for, marked read when it is opened. */
  inboxIds: string[];
}

const ORDER: Record<AwayOutcome, number> = { needs: 0, failed: 1, done: 2 };

/** Which group an inbox entry belongs to, or null when it is not an outcome. */
function entryOutcome(entry: InboxEntry): AwayOutcome | null {
  switch (entry.status) {
    case 'done':
    case 'report':
      return 'done';
    case 'failed':
      return 'failed';
    case 'blocked':
    case 'ask':
      return 'needs';
    default:
      return null;
  }
}

/** A chat that wrote to the inbox as well as the log is one piece of news, not two. */
function sameNews(entry: InboxEntry, event: AwayEvent): boolean {
  if ((entry.projectId ?? null) !== event.projectId || entry.detail.taskId) return false;
  if (event.detail && `${entry.body} ${entry.detail.reason ?? ''}`.includes(event.detail)) return true;
  return entry.kind === 'mail'
    && Math.abs(entry.ts - event.ts) < 10_000
    && /^(Finished|Needs input|Failed): /.test(entry.body);
}

/**
 * Everything that ended or got stuck between `since` and `until`, one row per
 * agent (its newest), what needs an answer first.
 */
export function buildAwayRows(
  events: AwayEvent[],
  entries: InboxEntry[],
  since: number,
  until: number,
  paneForTask: (taskId: string) => number | null = () => null,
): AwayRow[] {
  const inWindow = (ts: number) => ts > since && ts <= until;
  const rows = new Map<string, AwayRow>();
  const add = (row: AwayRow) => {
    const known = rows.get(row.key);
    if (!known) {
      rows.set(row.key, row);
      return;
    }
    const [newest, older] = row.ts >= known.ts ? [row, known] : [known, row];
    rows.set(row.key, { ...newest, inboxIds: [...newest.inboxIds, ...older.inboxIds] });
  };

  const recent = events.filter((event) => inWindow(event.ts));
  for (const event of recent) {
    add({ ...event, key: `pane:${event.paneId}`, inboxIds: [] });
  }
  for (const entry of entries) {
    const outcome = entryOutcome(entry);
    if (!outcome || entry.read || !inWindow(entry.ts)) continue;
    const twin = recent.find((event) => sameNews(entry, event));
    if (twin) {
      rows.get(`pane:${twin.paneId}`)?.inboxIds.push(entry.id);
      continue;
    }
    const taskId = entry.detail.taskId ?? null;
    const paneId = taskId ? paneForTask(taskId) : null;
    add({
      key: paneId != null ? `pane:${paneId}` : taskId ? `task:${taskId}` : `${entry.projectId}:${entry.agentName}:${entry.title}`,
      outcome,
      projectId: entry.projectId ?? null,
      agentName: entry.agentName,
      title: entry.title,
      detail: entry.body,
      ts: entry.ts,
      paneId,
      inboxIds: [entry.id],
    });
  }
  return [...rows.values()].sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome] || b.ts - a.ts);
}

/** "2 need you · 1 failed · 3 finished" */
export function awayHeadline(rows: AwayRow[]): string {
  const count = (outcome: AwayOutcome) => rows.filter((row) => row.outcome === outcome).length;
  const [needs, failed, done] = [count('needs'), count('failed'), count('done')];
  return [
    needs && `${needs} ${needs === 1 ? 'needs' : 'need'} your answer`,
    failed && `${failed} failed`,
    done && `${done} finished`,
  ].filter(Boolean).join(' · ');
}

export function awayDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/**
 * Calls `onReturn(since, until)` when the person comes back after an absence.
 *
 * Being here means using this window while it has focus. A window that is only
 * visible behind another one counts as away.
 */
export function watchAway(onReturn: (since: number, until: number) => void, awayAfter = AWAY_AFTER_MS): () => void {
  let last = Date.now();
  const active = () => {
    if (!document.hasFocus()) return;
    const now = Date.now();
    const since = last;
    last = now;
    if (now - since >= awayAfter) onReturn(since, now);
  };
  const names = ['focus', 'pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
  for (const name of names) window.addEventListener(name, active, { capture: true, passive: true });
  return () => {
    for (const name of names) window.removeEventListener(name, active, { capture: true });
  };
}
