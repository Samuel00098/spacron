// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } });
  return map;
});
import { get } from '$lib/stores/storeCompat';
import { deletePrompt, normalizeSavedPrompts, savedPrompts, savePrompt, updatePrompt } from './savedPrompts';

beforeEach(() => savedPrompts.set([]));

it('names a prompt after its first words and keeps the same text once', () => {
  const first = savePrompt('Review my changes, then fix them.');
  expect(first.name).toBe('review-my-changes-then');
  expect(savePrompt('Review my changes, then fix them. ').id).toBe(first.id);
  expect(savePrompt('Review my changes, then push.').name).toBe('review-my-changes-then-2');
  expect(get(savedPrompts)).toHaveLength(2);
});

it('takes keys out before saving', () => {
  const key = `sk-ant-${'a1'.repeat(20)}`;
  expect(savePrompt(`Call the API with ${key}`).text).toBe('Call the API with [ANTHROPIC_API_KEY removed]');
  expect(stored.get('spacron-saved-prompts')).toContain('removed');
  expect(stored.get('spacron-saved-prompts')).not.toContain(key);
});

it('renames, keeps names unique and deletes', () => {
  const a = savePrompt('one', 'Ship it!');
  const b = savePrompt('two');
  updatePrompt(b.id, 'ship it', 'two again');
  expect(get(savedPrompts).map((p) => [p.name, p.text])).toEqual([['ship-it', 'one'], ['ship-it-2', 'two again']]);
  expect(() => updatePrompt(a.id, 'x', '  ')).toThrow();
  deletePrompt(a.id);
  expect(get(savedPrompts)).toHaveLength(1);
});

it('drops broken stored entries', () => {
  expect(normalizeSavedPrompts([null, { id: 'a', name: 'A b', text: 'x' }, { id: 'a', name: 'c', text: 'y' }, { id: 'd', name: 'e', text: ' ' }]))
    .toEqual([{ id: 'a', name: 'a-b', text: 'x' }]);
});
