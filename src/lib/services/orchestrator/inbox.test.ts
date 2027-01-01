import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inboxState,
  addTrackedIds,
  mailEntry,
  completionEntry,
  mergeInboxEntries,
  countUnread,
  markRead,
  markDismissed,
  acknowledge,
  markAllRead,
  clearInbox,
  getReadIds,
  getDismissedIds,
  getClearedIds,
  formatAgentIdentity,
  parseInboxState,
  loadProjectInbox,
  MAX_TRACKED_IDS,
  type CompletionLike,
} from './inbox';
import type { MailboxCard } from './mailbox';

vi.mock('$lib/services/project-state', () => ({
  readProjectState: vi.fn(async () => null),
  writeProjectState: vi.fn(),
}));

const PROJECT = 'proj-1';

function card(over: Partial<MailboxCard> = {}): MailboxCard {
  return {
    id: over.id ?? 'mb_1',
    from: over.from ?? 'Neo',
    to: over.to ?? null,
    kind: over.kind ?? 'report',
    taskId: over.taskId ?? null,
    files: over.files ?? [],
    worktreeBranch: over.worktreeBranch,
    text: over.text ?? 'Wired the parser up.',
    createdAt: over.createdAt ?? 1000,
    actionable: over.actionable ?? true,
  };
}

function completion(over: Partial<CompletionLike> & { status?: 'done' | 'failed' | 'blocked' } = {}): CompletionLike {
  return {
    id: over.id ?? 'chat_1',
    ts: over.ts ?? 2000,
    completion: over.completion !== undefined
      ? over.completion
      : {
          status: over.status ?? 'done',
          agentName: 'Trinity',
          taskTitle: 'Add the inbox',
          elapsedSec: 42,
          summary: 'Added a persisted read-state layer.',
        },
  };
}

beforeEach(() => {
  inboxState.set({});
});

describe('addTrackedIds', () => {
  it('appends new ids and dedupes existing ones', () => {
    expect(addTrackedIds(['a'], ['b', 'a', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('returns the same array reference when nothing is new', () => {
    const list = ['a', 'b'];
    expect(addTrackedIds(list, ['a'])).toBe(list);
  });

  it('drops the oldest ids past the cap', () => {
    const full = Array.from({ length: MAX_TRACKED_IDS }, (_, i) => `id-${i}`);
    const next = addTrackedIds(full, ['fresh']);
    expect(next).toHaveLength(MAX_TRACKED_IDS);
    expect(next[0]).toBe('id-1');
    expect(next.at(-1)).toBe('fresh');
  });
});

describe('formatAgentIdentity', () => {
  it('combines a named agent with its CLI type', () => {
    expect(formatAgentIdentity('Iris', 'Codex CLI')).toBe('Iris · Codex CLI');
  });

  it('does not duplicate the type when it is already the agent name', () => {
    expect(formatAgentIdentity('Claude Code', 'Claude Code')).toBe('Claude Code');
  });
});

describe('mailEntry', () => {
  it('titles a handoff with its recipient', () => {
    expect(mailEntry(card({ kind: 'handoff', to: 'Morpheus' }), false).title).toBe('Handed off to Morpheus');
  });

  it('falls back to the team when a handoff has no recipient', () => {
    expect(mailEntry(card({ kind: 'handoff', to: null }), false).title).toBe('Handed off to the team');
  });

  it('carries the sender, body and read flag through', () => {
    const entry = mailEntry(card({ from: 'Neo', text: 'Done.' }), true);
    expect(entry).toMatchObject({ agentName: 'Neo', body: 'Done.', read: true, kind: 'mail' });
  });

  it('carries the routing facts the expanded row shows', () => {
    const entry = mailEntry(
      card({ to: 'Morpheus', taskId: 't1', files: ['src/a.ts'], worktreeBranch: 'spacron/neo' }),
      false,
    );
    expect(entry.detail).toMatchObject({
      to: 'Morpheus',
      taskId: 't1',
      files: ['src/a.ts'],
      worktreeBranch: 'spacron/neo',
    });
  });
});

describe('completionEntry', () => {
  it('returns null for a chat message that is not a completion', () => {
    expect(completionEntry({ id: 'x', ts: 1, completion: null }, false)).toBeNull();
  });

  it('prefers the AI summary for the body', () => {
    expect(completionEntry(completion(), false)?.body).toBe('Added a persisted read-state layer.');
  });

  it('falls back to the failure reason when there is no summary', () => {
    const entry = completionEntry(
      completion({ completion: { status: 'failed', agentName: 'Neo', taskTitle: 'T', elapsedSec: null, reason: 'exit 1' } }),
      false,
    );
    expect(entry?.body).toBe('exit 1');
  });

  it('says the summary is coming rather than rendering a blank row', () => {
    const entry = completionEntry(
      completion({ completion: { status: 'done', agentName: 'Neo', taskTitle: 'T', elapsedSec: null, summaryPending: true } }),
      false,
    );
    expect(entry?.body).toBe('Summarising what it did…');
  });

  it('never leaves a row with no message at all', () => {
    // An inbox row that is just a name and a title tells the user nothing they
    // did not already know — the message is the point of the row.
    for (const status of ['done', 'blocked', 'failed'] as const) {
      const entry = completionEntry(
        completion({ completion: { status, agentName: 'Neo', taskTitle: 'T', elapsedSec: null } }),
        false,
      );
      expect(entry?.body).toBeTruthy();
      expect(entry?.body).not.toContain('undefined');
    }
  });

  it('distinguishes a reported finish, a bare exit and a guess', () => {
    const quiet = completionEntry(
      completion({
        completion: {
          status: 'done', agentName: 'Neo', taskTitle: 'T', elapsedSec: null, endedBy: 'inferred',
        },
      }),
      false,
    );
    // A finish nobody reported, only guessed from output going quiet, is noise:
    // it is left out of the inbox entirely rather than filed as "went quiet".
    expect(quiet).toBeNull();

    // A process that exits cleanly has ended, but that is not evidence the
    // work was finished — `/exit` and Ctrl-D exit cleanly too.
    const exited = completionEntry(
      completion({
        completion: {
          status: 'done', agentName: 'Neo', taskTitle: 'T', elapsedSec: null, endedBy: 'exit',
        },
      }),
      false,
    );
    expect(exited?.body).toBe('The agent process exited.');

    const declared = completionEntry(
      completion({ completion: { status: 'done', agentName: 'Neo', taskTitle: 'T', elapsedSec: null } }),
      false,
    );
    expect(declared?.body).toBe('Finished its turn.');
  });

  it('prefers what the agent said over any canned line', () => {
    const entry = completionEntry(
      completion({
        completion: {
          status: 'done',
          agentName: 'Neo',
          taskTitle: 'T',
          elapsedSec: null,
          reason: 'Migrated 4 tables; tests pass.',
        },
      }),
      false,
    );
    expect(entry?.body).toBe('Migrated 4 tables; tests pass.');
  });

  it('treats a clean finish as information and a stall as actionable', () => {
    expect(completionEntry(completion({ status: 'done' }), false)?.actionable).toBe(false);
    expect(completionEntry(completion({ status: 'blocked' }), false)?.actionable).toBe(true);
    expect(completionEntry(completion({ status: 'failed' }), false)?.actionable).toBe(true);
  });

  it('keeps the recap and the agent\'s own words apart for the expanded row', () => {
    // The row body picks one of the two; the opened row shows both, because a
    // recap of what an agent did is not the same claim as what it said.
    const entry = completionEntry(
      completion({
        completion: {
          status: 'blocked',
          agentName: 'Neo',
          taskTitle: 'T',
          elapsedSec: 90,
          reason: 'Which database should I migrate?',
          summary: 'Paused on a database choice.',
          endedBy: 'declared',
          taskId: 't7',
        },
      }),
      false,
    );
    expect(entry?.body).toBe('Paused on a database choice.');
    expect(entry?.detail).toMatchObject({
      reason: 'Which database should I migrate?',
      summary: 'Paused on a database choice.',
      elapsedSec: 90,
      endedBy: 'declared',
      taskId: 't7',
    });
  });

  it('leaves blank reasons and summaries out of the detail entirely', () => {
    // Whitespace is not a message: an empty block in the opened row is worse
    // than no block at all.
    const entry = completionEntry(
      completion({ completion: { status: 'done', agentName: 'Neo', taskTitle: 'T', elapsedSec: null, reason: '   ' } }),
      false,
    );
    expect(entry?.detail.reason).toBeUndefined();
    expect(entry?.detail.summary).toBeUndefined();
    expect(entry?.detail.taskId).toBeNull();
  });
});

describe('mergeInboxEntries', () => {
  it('interleaves both sources newest-first', () => {
    const entries = mergeInboxEntries(
      [card({ id: 'a', createdAt: 100 }), card({ id: 'c', createdAt: 300 })],
      [completion({ id: 'b', ts: 200 })],
      new Set(),
    );
    expect(entries.map((e) => e.id)).toEqual(['c', 'b', 'a']);
  });

  it('stamps read state from the id set', () => {
    const entries = mergeInboxEntries([card({ id: 'a' })], [completion({ id: 'b' })], new Set(['a']));
    expect(entries.find((e) => e.id === 'a')?.read).toBe(true);
    expect(entries.find((e) => e.id === 'b')?.read).toBe(false);
  });

  it('skips chat messages with no completion card', () => {
    const entries = mergeInboxEntries([], [completion({ id: 'b', completion: null })], new Set());
    expect(entries).toEqual([]);
  });

  it('collapses repeated anonymous status reports without hiding later reports', () => {
    const report = (id: string, ts: number) => completion({
      id,
      ts,
      completion: {
        status: 'done',
        agentName: 'An agent',
        taskTitle: 'Status report',
        elapsedSec: null,
        reason: 'Fixed the inbox clear behavior.',
        endedBy: 'declared',
      },
    });

    const entries = mergeInboxEntries([], [
      report('duplicate-older', 1_000),
      report('duplicate-newer', 30_000),
      report('later-report', 200_000),
    ], new Set());

    expect(entries.map((entry) => entry.id)).toEqual(['later-report', 'duplicate-newer']);
    for (const cleared of ['older', 'newer']) {
      const remaining = mergeInboxEntries([], [
        report('older', 1000), report('newer', 30000), report('later', 200000),
      ], new Set(), new Set([cleared]));
      expect(remaining.map((entry) => entry.id)).toEqual(['later']);
    }
  });
});

describe('countUnread', () => {
  it('counts only unread entries', () => {
    const entries = mergeInboxEntries(
      [card({ id: 'a' }), card({ id: 'b' })],
      [completion({ id: 'c' })],
      new Set(['a']),
    );
    expect(countUnread(entries)).toBe(2);
  });
});

describe('read and dismissed state', () => {
  it('keeps read and dismissed independent', () => {
    markDismissed(PROJECT, ['auto-cleared']);
    expect(getDismissedIds(PROJECT).has('auto-cleared')).toBe(true);
    // The whole point: a card that timed out is gone from the corner but is
    // still waiting in the inbox.
    expect(getReadIds(PROJECT).has('auto-cleared')).toBe(false);
  });

  it('acknowledge sets both bits', () => {
    acknowledge(PROJECT, 'closed-by-hand');
    expect(getReadIds(PROJECT).has('closed-by-hand')).toBe(true);
    expect(getDismissedIds(PROJECT).has('closed-by-hand')).toBe(true);
  });

  it('scopes state per project', () => {
    markRead(PROJECT, ['a']);
    expect(getReadIds('other-project').has('a')).toBe(false);
  });

  it('ignores empty projects and empty id lists', () => {
    markRead('', ['a']);
    markRead(PROJECT, []);
    expect(getReadIds(PROJECT).size).toBe(0);
  });

  it('markAllRead marks every unread entry and leaves read ones alone', () => {
    const entries = mergeInboxEntries(
      [card({ id: 'a' }), card({ id: 'b' })],
      [completion({ id: 'c' })],
      new Set(['a']),
    );
    markAllRead(PROJECT, entries);
    const read = getReadIds(PROJECT);
    expect(read.has('b')).toBe(true);
    expect(read.has('c')).toBe(true);
    // 'a' was already read, so it was not re-recorded.
    expect(read.has('a')).toBe(false);
  });

  it('clearInbox marks entries cleared, read, and dismissed', () => {
    clearInbox(PROJECT, ['item-1', 'item-2']);
    expect(getClearedIds(PROJECT).has('item-1')).toBe(true);
    expect(getClearedIds(PROJECT).has('item-2')).toBe(true);
    expect(getReadIds(PROJECT).has('item-1')).toBe(true);
    expect(getDismissedIds(PROJECT).has('item-1')).toBe(true);
  });

  it('mergeInboxEntries filters out cleared entries', () => {
    const entries = mergeInboxEntries(
      [card({ id: 'a' }), card({ id: 'b' })],
      [completion({ id: 'c' })],
      new Set(),
      new Set(['a', 'c']),
    );
    expect(entries.map((e) => e.id)).toEqual(['b']);
  });
});

describe('loadProjectInbox cold start', () => {
  it('restores closed-project history without reviving read or cleared reports', async () => {
    const { readProjectState } = await import('$lib/services/project-state');
    vi.mocked(readProjectState).mockResolvedValueOnce(JSON.stringify({ read: ['a'], cleared: ['b'] }));
    await loadProjectInbox(PROJECT, null);
    const rows = mergeInboxEntries([], ['a', 'b', 'c', 'c'].map(id => completion({ id })),
      getReadIds(PROJECT), getClearedIds(PROJECT));
    expect(rows.map(row => row.id)).toEqual(['a', 'c']);
    expect(countUnread(rows)).toBe(1);
  });

  // There is no project-state backend in the test env, so `readProjectState`
  // resolves null — exactly the first-run path this seeding exists for.
  it('marks pre-existing work as read on first run so the badge starts at zero', async () => {
    await loadProjectInbox(PROJECT, '/repo', () => ['old-a', 'old-b']);
    const read = getReadIds(PROJECT);
    expect(read.has('old-a')).toBe(true);
    expect(read.has('old-b')).toBe(true);
    // Seeding read must not also mark them dismissed — that is a separate bit.
    expect(getDismissedIds(PROJECT).size).toBe(0);
  });

  it('leaves state empty when no seed is supplied', async () => {
    await loadProjectInbox(PROJECT, '/repo');
    expect(getReadIds(PROJECT).size).toBe(0);
  });

  it('does not resurrect state from a previous project', async () => {
    await loadProjectInbox(PROJECT, '/repo', () => ['old-a']);
    await loadProjectInbox('proj-2', '/repo2', () => ['other']);
    expect(getReadIds('proj-2').has('old-a')).toBe(false);
    expect(getReadIds(PROJECT).has('old-a')).toBe(true);
  });
});

describe('parseInboxState', () => {
  it('returns empty state for null, junk and non-objects', () => {
    expect(parseInboxState(null)).toEqual({ read: [], dismissed: [], cleared: [], clearedBefore: 0 });
    expect(parseInboxState('not json')).toEqual({ read: [], dismissed: [], cleared: [], clearedBefore: 0 });
    expect(parseInboxState('[1,2]')).toEqual({ read: [], dismissed: [], cleared: [], clearedBefore: 0 });
  });

  it('keeps well-formed arrays and drops malformed ones', () => {
    expect(parseInboxState('{"read":["a"],"dismissed":[1,2],"cleared":["c"]}')).toEqual({ read: ['a'], dismissed: [], cleared: ['c'], clearedBefore: 0 });
  });

  it('caps an oversized file on read', () => {
    const read = Array.from({ length: MAX_TRACKED_IDS + 50 }, (_, i) => `id-${i}`);
    expect(parseInboxState(JSON.stringify({ read, dismissed: [], cleared: [] })).read).toHaveLength(MAX_TRACKED_IDS);
  });
});
