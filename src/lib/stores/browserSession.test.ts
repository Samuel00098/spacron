// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { get } from './storeCompat';

it('imports old projects once, restores the global selection and never reopens closed tabs', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  try {
    const session = await import('./browserSession');
    const browser = await import('./preview');
    const legacy = (id: string) => session.readBrowserSession({
      tabs: [{ id, url: 'https://example.org/' + id }],
    }).tabs;
    session.importProjectBrowser('a', legacy('first'), 'first');
    session.importProjectBrowser('b', legacy('second'), 'second');
    expect(get(browser.activePreviewTabId)).toBe('first');
    expect(get(browser.previewTabs).map(t => t.projectId)).toEqual(['a', 'b']);
    browser.closePreviewBrowserTab('first');
    const selected = browser.createPreviewBrowserTab('https://example.org/new');
    window.dispatchEvent(new Event('pagehide'));
    vi.resetModules();
    const restored = await import('./browserSession');
    const next = await import('./preview');
    restored.importProjectBrowser('a', legacy('first'), 'first');
    expect(get(next.previewTabs).map(t => t.id)).toEqual(['second', selected]);
    expect(get(next.activePreviewTabId)).toBe(selected);
    expect(get(next.currentUrl)).toBe('https://example.org/new');
  } finally {
    vi.unstubAllGlobals();
  }
});
