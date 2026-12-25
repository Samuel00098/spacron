import { beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  window: { hideToBackground: undefined as undefined | (() => Promise<boolean>) },
  notification: { show: vi.fn() },
}));
vi.mock('$lib/platform/bridge', () => ({ getElectronBridge: () => bridge }));

import { keepRunningInBackground } from './background-run';

beforeEach(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  bridge.notification.show.mockClear();
});

it('says it is still running the first time only', async () => {
  bridge.window.hideToBackground = async () => true;
  expect(await keepRunningInBackground()).toBe(true);
  expect(await keepRunningInBackground()).toBe(true);
  expect(bridge.notification.show).toHaveBeenCalledOnce();
});

it('lets the caller quit when the window could not be hidden', async () => {
  bridge.window.hideToBackground = undefined;
  expect(await keepRunningInBackground()).toBe(false);
  bridge.window.hideToBackground = async () => false;
  expect(await keepRunningInBackground()).toBe(false);
  bridge.window.hideToBackground = async () => { throw new Error('gone'); };
  expect(await keepRunningInBackground()).toBe(false);
  expect(bridge.notification.show).not.toHaveBeenCalled();
});
