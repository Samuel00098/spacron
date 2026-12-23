import { afterEach, expect, it, vi } from 'vitest';
import { deleteControlsForFolder, isSafeVisualsKey, readControls, saveControls, visualKey, visualsKeyFromSpot } from './visualControls';

afterEach(() => vi.unstubAllGlobals());

it('restores selections only within their chat and visual and skips unchanged writes', () => {
  const store = new Map<string, string>();
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', { dispatchEvent });
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) });
  const key = visualKey('chat-a', 'plan.html');
  saveControls(key, [true, false, 3]);
  saveControls(key, [true, false, 3]);
  expect(dispatchEvent).toHaveBeenCalledTimes(1);
  expect(readControls(key)).toEqual([true, false, 3]);
  expect(readControls(visualKey('chat-b', 'plan.html'))).toBeNull();
  expect(readControls(visualKey('chat-a', 'other.html'))).toBeNull();
});

it('rejects text, invalid numbers, nested data and oversized control lists', () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => '["text"]', setItem });
  for (const value of [['text'], [Infinity], [{}], Array(129).fill(false)]) saveControls('key', value);
  expect(setItem).not.toHaveBeenCalled();
  expect(readControls('key')).toBeNull();
});

it('extracts safe folder keys and deletes only that folder’s saved controls', () => {
  expect(isSafeVisualsKey('abc-123')).toBe(true);
  expect(isSafeVisualsKey('../escape')).toBe(false);
  expect(visualsKeyFromSpot({ key: 'folder-1', baseUrl: 'http://127.0.0.1:99/v/sec/other/' })).toBe('folder-1');
  expect(visualsKeyFromSpot({ baseUrl: 'http://127.0.0.1:99/v/sec/folder-2/' })).toBe('folder-2');
  expect(visualsKeyFromSpot(null)).toBeNull();

  const store = new Map<string, string>([
    [visualKey('chat-a', 'one.html'), '[true]'],
    [visualKey('chat-a', 'two.html'), '[1]'],
    [visualKey('chat-b', 'one.html'), '[false]'],
  ]);
  vi.stubGlobal('localStorage', {
    get length() { return store.size; },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => { store.delete(k); },
  });
  deleteControlsForFolder('chat-a');
  expect([...store.keys()]).toEqual([visualKey('chat-b', 'one.html')]);
});
