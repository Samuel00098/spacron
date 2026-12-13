import { expect, it } from 'vitest';
import { newestFirst } from './threadRows';

it('keeps the newest reply at offset zero across refreshes and older history loads', () => {
  const history = Array.from({ length: 500 }, (_, id) => ({ id, kind: 'assistant', text: String(id) }));
  const latest = { id: 500, kind: 'assistant', text: 'Starting' };
  expect(newestFirst([...history.slice(-10), latest])[0]).toBe(latest);
  const complete = { ...latest, text: 'Long reply\n'.repeat(500) };
  const rows = newestFirst([...history, complete]);
  expect(rows[0]).toBe(complete);
  expect(rows[1].id).toBe(499);
  expect(history[0].id).toBe(0);
});

it('orders activity groups newest first without reversing the calls or crossing a divider', () => {
  const activity = (id: string) => ({ id, kind: 'activity' });
  const messages = [activity('a'), { id: 'new', kind: 'divider' }, activity('b'), activity('c')];
  const rows = newestFirst(messages);
  expect(rows.map(row => row.id)).toEqual(['b', 'new', 'a']);
  expect(rows[0].calls?.map(call => call.id)).toEqual(['b', 'c']);
  expect(newestFirst(messages)).toEqual(rows);
  expect(newestFirst([])).toEqual([]);
});
