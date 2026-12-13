import { expect, it } from 'vitest';
import { newestFirst, reconcileRows, stableValue } from './threadRows';

it('keeps the same list through an hour of identical one-second polls', () => {
  const history = Array.from({ length: 120 }, (_, i) => ({
    id: String(i), kind: 'assistant', text: String(i), images: [{ uri: String(i) }],
  }));
  const payload = JSON.stringify(history);
  let rows = history;
  for (let i = 0; i < 3600; i++) rows = reconcileRows(rows, JSON.parse(payload));
  expect(rows).toBe(history);
});

it('updates streamed text and metadata while retaining rows in a sliding history window', () => {
  const first = { id: '1', kind: 'assistant', text: 'one' };
  const second = { ...first, id: '2', text: 'two' };
  const latest = { ...first, id: '3', text: 'start' };
  let rows = reconcileRows([first, second], [{ ...second }, latest]);
  for (let i = 0; i < 250; i++) {
    rows = reconcileRows(rows, [{ ...second }, { ...latest, text: String(i) }]);
    expect(rows[0]).toBe(second);
    expect(newestFirst(rows)[0].text).toBe(String(i));
  }
  const details = { chat: { busy: true } };
  expect(stableValue(details, { chat: { busy: true } })).toBe(details);
  expect(stableValue(details, { chat: { busy: false } }).chat.busy).toBe(false);
});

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
