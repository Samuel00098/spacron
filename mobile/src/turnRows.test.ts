import { expect, it } from 'vitest';
import { newestFirst } from './threadRows';
import { foldTurns, workedLabel } from './turnRows';

type Msg = { id: string; kind: string; text: string; at?: number; handover?: object; steps?: Msg[] };
const msg = (id: string, kind: string, at?: number, extra: Partial<Msg> = {}): Msg => ({ id, kind, text: id, at, ...extra });
const fold = (messages: Msg[], live = false) => [...foldTurns(newestFirst(messages), live)].reverse() as (Msg & { turn?: object })[];
const ids = (rows: Msg[]) => rows.map(row => row.id);
const thread = [
  msg('u1', 'user', 1000), msg('p1', 'assistant', 2000), msg('t1', 'activity', 3000), msg('t2', 'activity', 5000), msg('a1', 'assistant', 9000),
  msg('u2', 'user', 20000), msg('p2', 'assistant', 21000), msg('t3', 'activity', 22000), msg('a2', 'assistant', 23000),
];

it('puts a finished turn\'s steps in one row between the message and the answer', () => {
  const rows = fold(thread);
  expect(ids(rows)).toEqual(['u1', 'turn:u1', 'a1', 'u2', 'turn:u2', 'a2']);
  expect(ids(rows[1].steps!)).toEqual(['p1', 't1']);
  expect(rows[1].turn).toEqual({ startedAt: 1000, endedAt: 9000, live: false });
});

it('keeps the latest turn open while the agent works', () => {
  const rows = fold(thread, true);
  expect(ids(rows)).toEqual(['u1', 'turn:u1', 'a1', 'u2', 'turn:u2', 'p2', 't3', 'a2']);
  expect(rows[4].turn).toMatchObject({ live: true });
});

it('keeps visuals and handovers in view, and skips turns with nothing to show', () => {
  const rows = fold([
    msg('u1', 'user'), msg('v', 'assistant', undefined, { text: '::spacron-visual{file="a.html"}' }), msg('h', 'divider', undefined, { handover: {} }),
    msg('n', 'divider'), msg('a', 'assistant'), msg('u2', 'user', 1), msg('u3', 'user'), msg('a3', 'assistant'),
  ]);
  expect(ids(rows)).toEqual(['u1', 'turn:u1', 'v', 'h', 'a', 'u2', 'u3', 'a3']);
  expect(ids(rows[1].steps!)).toEqual(['n']);
});

it('writes times like the desktop', () => {
  expect(workedLabel(6200)).toBe('6s');
  expect(workedLabel(147000)).toBe('2m 27s');
});
