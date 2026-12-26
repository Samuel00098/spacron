import { afterEach, expect, it, vi } from 'vitest';
import { BrowserManager } from './BrowserManager';

vi.mock('electron', () => ({}));

function fixture(overrides = {}) {
  vi.useFakeTimers();
  const wc = {
    isDestroyed: () => false, getURL: () => 'https://example.org/',
    debugger: { isAttached: () => true, sendCommand: vi.fn() },
    reload: vi.fn(), reloadIgnoringCache: vi.fn(),
  };
  const tab = { id: 'page', wc, pageTheme: 'dark', ...overrides };
  const manager: BrowserManager = Object.assign(Object.create(BrowserManager.prototype), {
    tabs: new Map([[tab.id, tab]]),
  });
  return { manager, wc };
}
afterEach(() => { vi.useRealTimers(); });

it('applies light mode before refreshing a normal page once despite repeated notifications', async () => {
  const { manager, wc } = fixture();
  await manager.setPageTheme('page', 'light');
  await manager.setPageTheme('page', 'light');
  expect(wc.debugger.sendCommand).toHaveBeenCalledWith('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  expect(wc.reload).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(wc.reload).toHaveBeenCalledTimes(1);
  expect(wc.reloadIgnoringCache).not.toHaveBeenCalled();
});

it('keeps cache bypass for a stale server theme', async () => {
  const { manager, wc } = fixture({ serverUsesColorSchemeHint: true, serverHintTheme: 'dark' });
  await manager.setPageTheme('page', 'light');
  vi.advanceTimersByTime(200);
  expect(wc.reloadIgnoringCache).toHaveBeenCalledOnce();
});

it.each([{ hidden: true }, { isLoading: true }, { pageTheme: 'light' }])('avoids unnecessary or premature reloads %o', async overrides => {
  const { manager, wc } = fixture(overrides);
  await manager.setPageTheme('page', 'light');
  vi.advanceTimersByTime(200);
  expect(wc.reload).not.toHaveBeenCalled();
  expect(wc.reloadIgnoringCache).not.toHaveBeenCalled();
});
