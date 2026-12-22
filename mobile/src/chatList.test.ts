import { describe, expect, it } from 'vitest';
import { chatAge, mergeChats, NO_PROJECT, searchChats } from './chatList';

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
  expect([0, 5 * 60_000, 3 * 3_600_000, 2 * 86_400_000].map((ago) => chatAge(now - ago, now))).toEqual(['now', '5m', '3h', '2d']);
});
