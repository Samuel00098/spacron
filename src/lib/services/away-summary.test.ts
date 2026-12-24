import { beforeEach, describe, expect, it } from 'vitest';
import { awayEvents, clearAwayNeed, noteAwayEvent, resetAwayLogForTesting, type AwayEvent } from './away-log';
import { awayDuration, awayHeadline, buildAwayRows } from './away-summary';
import type { InboxEntry } from './orchestrator/inbox';

const event = (over: Partial<AwayEvent> = {}): AwayEvent => ({
  paneId: 1, projectId: 'p1', agentName: 'Claude', title: 'Fix login', outcome: 'done', detail: '', ts: 100_000, ...over,
});
const entry = (over: Partial<InboxEntry> = {}): InboxEntry => ({
  projectId: 'p1', id: 'e1', kind: 'completion', ts: 100_000, read: false, agentName: 'Codex', title: 'Add tests',
  body: '12 tests pass', status: 'done', actionable: false, detail: { taskId: 't1' }, ...over,
});

describe('buildAwayRows', () => {
  it('lists chats and delegated agents from every project, what needs an answer first', () => {
    const rows = buildAwayRows(
      [event(), event({ paneId: 2, outcome: 'needs', projectId: 'p2' })],
      [entry({ status: 'failed' })],
      0, 200_000,
    );
    expect(rows.map((row) => [row.outcome, row.projectId])).toEqual([['needs', 'p2'], ['failed', 'p1'], ['done', 'p1']]);
    expect(awayHeadline(rows)).toBe('1 needs your answer · 1 failed · 1 finished');
  });

  it('leaves out what was there before, what was read, and what is not an outcome', () => {
    expect(buildAwayRows([event({ ts: 10 })], [
      entry({ read: true }), entry({ status: 'handoff' }), entry({ ts: 10 }),
    ], 50_000, 200_000)).toEqual([]);
  });

  it('shows one row for a chat that also wrote to the inbox', () => {
    const rows = buildAwayRows([event({ detail: 'Login works again.' })], [
      entry({ id: 'mail', kind: 'mail', title: 'Reported back', body: 'Finished: Fix login. Login works again.', detail: { taskId: null } }),
      entry({ id: 'report', body: 'Login works again.', detail: { taskId: null }, ts: 60_000 }),
    ], 0, 200_000);
    expect(rows).toHaveLength(1);
    expect(rows[0].inboxIds).toEqual(['mail', 'report']);
  });

  it('keeps only the newest news of one task', () => {
    const rows = buildAwayRows([], [entry({ id: 'new', ts: 90_000 }), entry({ id: 'old', status: 'blocked', ts: 80_000 })], 0, 200_000);
    expect(rows).toMatchObject([{ outcome: 'done', inboxIds: ['new', 'old'] }]);
  });

  it('joins a task to the chat running it', () => {
    expect(buildAwayRows([event({ paneId: 7 })], [entry()], 0, 200_000, () => 7)).toHaveLength(1);
  });
});

describe('away log', () => {
  beforeEach(resetAwayLogForTesting);

  it('forgets a question once it is answered, but keeps a finish', () => {
    noteAwayEvent(event({ outcome: 'needs' }));
    noteAwayEvent(event({ paneId: 2 }));
    clearAwayNeed(1);
    clearAwayNeed(2);
    expect(awayEvents().map((e) => e.paneId)).toEqual([2]);
  });
});

it('says how long in plain words', () => {
  expect([5, 60, 135, 60 * 50].map((m) => awayDuration(m * 60_000))).toEqual(['5 min', '1 h', '2 h 15 min', '2 days']);
});
