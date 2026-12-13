import { afterEach, expect, it, vi } from 'vitest';
import { readControls, saveControls, visualKey } from './visualControls';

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
