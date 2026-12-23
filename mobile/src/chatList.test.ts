import { describe, expect, it } from 'vitest';
import { agentLine, quoteReply, wakeLabel, chatAge, chatRowStatus, mergeChats, NO_PROJECT, partitionChats, searchChats, snoozeLabel } from './chatList';

const loose = [{ id: 'a', updatedAt: 30 }, { id: 'b', updatedAt: 10 }];
const inProjects = [{ id: 'c', projectId: 'p1', updatedAt: 20 }, { id: 'd', projectId: 'p2', updatedAt: 5, pinned: true }];
const ids = (list: { id: string }[]) => list.map(({ id }) => id);

describe('mergeChats', () => {
  it('mixes both lists newest first with pinned chats on top', () => {
    expect(ids(mergeChats([loose, inProjects], null))).toEqual(['d', 'a', 'c', 'b']);
  });
  it('filters to one project or to chats without one', () => {
    expect(ids(mergeChats([loose, inProjects], 'p1'))).toEqual(['c']);
    expect(ids(mergeChats([loose, inProjects], NO_PROJECT))).toEqual(['a', 'b']);
  });
  it('drops the repeats a server sends for both lists', () => {
    expect(ids(mergeChats([inProjects, inProjects], null))).toEqual(['d', 'c']);
  });
  it('keeps the received order when an older desktop sends no times', () => {
    expect(ids(mergeChats([[{ id: 'x' }, { id: 'y' }], [{ id: 'z' }]], null))).toEqual(['x', 'y', 'z']);
  });
});

it('searches titles and the project or agent line', () => {
  const rows = [{ title: 'Fix login', sub: 'Shop · Codex' }, { title: 'Plan demo', sub: 'Claude' }];
  expect(searchChats(rows, ' shop ')).toEqual([rows[0]]);
  expect(searchChats(rows, 'DEMO')).toEqual([rows[1]]);
  expect(searchChats(rows, '')).toEqual(rows);
});

it('shortens chat ages', () => {
  const now = 10 * 86_400_000;
  expect([0, 5 * 60_000, 3 * 3_600_000, 2 * 86_400_000].map((ago) => chatAge(now - ago, now))).toEqual(['Just now', '5m', '3h', '2d']);
});

it('words a chat the way the desktop sidebar does, most urgent first', () => {
  expect(chatRowStatus({ status: 'Needs input', unread: true })).toEqual({ kind: 'needs-input' });
  expect(chatRowStatus({ status: 'Running', unread: true })).toEqual({ kind: 'working' });
  expect(chatRowStatus({ status: 'Idle', unread: true, continueAt: 5 })).toEqual({ kind: 'waiting', at: 5 });
  expect(chatRowStatus({ status: 'Idle', unread: true })).toEqual({ kind: 'unread' });
  expect(chatRowStatus({ status: 'Idle' })).toBeNull();
});

describe('partitionChats', () => {
  const now = 100 * 86_400_000;
  const old = now - 8 * 86_400_000;
  const chats = [
    { id: 'pin', pinned: true, updatedAt: old },
    { id: 'pin-settled', pinned: true, settledAt: 1, updatedAt: old },
    { id: 'new', updatedAt: now },
    { id: 'later', updatedAt: now, snoozedUntil: now + 9_000 },
    { id: 'sooner', updatedAt: now, snoozedUntil: now + 5_000 },
    { id: 'woken', updatedAt: now, snoozedUntil: now - 1 },
    { id: 'settled', updatedAt: now, settledAt: now },
    { id: 'idle', updatedAt: old },
    { id: 'idle-unread', updatedAt: old, unread: true },
    { id: 'settled-running', updatedAt: old, settledAt: 1, status: 'Running' },
    { id: 'undated' },
  ];
  const named = (searching: boolean, open?: string) => Object.fromEntries(
    Object.entries(partitionChats(chats, now, searching, open)).map(([key, list]) => [key, ids(list)]));

  it('files chats as the desktop does', () => {
    expect(named(false)).toEqual({
      pinned: ['pin'], active: ['new', 'woken', 'idle-unread', 'settled-running', 'undated'],
      snoozed: ['sooner', 'later'], settled: ['pin-settled', 'settled', 'idle'],
    });
  });
  it('keeps the open chat in view and puts nothing away while searching', () => {
    expect(named(false, 'idle').active).toContain('idle');
    expect(named(true)).toMatchObject({ snoozed: [], settled: [] });
    expect(named(true).active).toHaveLength(9);
  });
});

it('says when a snoozed chat comes back', () => {
  const now = new Date(2026, 0, 5, 12).getTime();
  expect([now - 1, now + 60_000, now + 3 * 3_600_000, new Date(2026, 0, 6, 18).getTime(), 8_640_000_000_000_000].map((at) => snoozeLabel(at, now)))
    .toEqual(['Waking', '1m', '3h', 'Tomorrow', 'No date']);
});

describe('chat details', () => {
  it('names the agent, model and effort without defaults', () => {
    expect(agentLine({ author: 'Codex', model: 'GPT', effort: 'high' })).toBe('Codex · GPT · high');
    expect(agentLine({ author: 'Codex', model: null, effort: 'default' })).toBe('Codex');
    expect(agentLine({ author: 'Freebuff', view: 'terminal', terminalSessionId: 9 })).toBe('Freebuff · Terminal · Live');
    expect(agentLine({ author: 'Freebuff', view: 'terminal', terminalSessionId: null })).toBe('Freebuff · Terminal');
  });

  it('says when a snoozed chat wakes', () => {
    const now = new Date(2026, 0, 5, 9).getTime();
    expect(wakeLabel(new Date(2026, 0, 5, 12).getTime(), now)).toMatch(/^Wakes today at /);
    expect(wakeLabel(new Date(2026, 0, 6, 9).getTime(), now)).toMatch(/^Wakes tomorrow at /);
    expect(wakeLabel(8_640_000_000_000_000, now)).toBe('Snoozed until you wake it');
  });

  it('quotes every line of a reply', () => {
    expect(quoteReply('one\ntwo\n')).toBe('> one\n> two\n\n');
  });
});
