import { describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { SleepingPages, WAKE_PREFIX } from './sleepingPages';
import { wakeAddress } from '../../src/lib/components/preview/browserSleep';

function page(urls: string[], hasText: () => Promise<boolean> = async () => false) {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const wc = {
    on: (name: string, fn: (...args: unknown[]) => void) => handlers.set(name, fn),
    isDestroyed: () => false,
    loadURL: vi.fn().mockResolvedValue(undefined),
    mainFrame: { framesInSubtree: [{ executeJavaScript: hasText }] },
    navigationHistory: {
      getAllEntries: () => urls.map((url) => ({ url, title: '', pageState: `state of ${url}` })),
      getActiveIndex: () => urls.length - 1,
      length: () => urls.length,
      restore: vi.fn().mockResolvedValue(undefined),
    },
  };
  return { wc: wc as unknown as WebContents, raw: wc, emit: (name: string, ...args: unknown[]) => handlers.get(name)?.({}, ...args) };
}

describe('SleepingPages', () => {
  it('puts back the history of the page that is waking', async () => {
    const pages = new SleepingPages();
    expect(await pages.prepare('t', page(['https://a.test/', 'https://a.test/2']).wc)).toBe(true);
    const src = wakeAddress('t', 'https://a.test/2');
    expect(src.startsWith(WAKE_PREFIX)).toBe(true);
    expect(pages.resolveSource(src)).toBe('');

    const woken = page([]);
    pages.created(woken.wc);
    await pages.restore(woken.wc);
    expect(woken.raw.navigationHistory.restore).toHaveBeenCalledWith({
      entries: expect.arrayContaining([expect.objectContaining({ pageState: 'state of https://a.test/2' })]),
      index: 1,
    });
  });

  it('loads the address when nothing was saved, or the page was somewhere else', async () => {
    const pages = new SleepingPages();
    expect(pages.resolveSource(wakeAddress('t', 'https://a.test/'))).toBe('https://a.test/');
    await pages.prepare('t', page(['https://a.test/']).wc);
    expect(pages.resolveSource(wakeAddress('t', 'https://b.test/'))).toBe('https://b.test/');
    await pages.prepare('t', page(['https://a.test/']).wc);
    pages.forget('t');
    expect(pages.resolveSource(wakeAddress('t', 'https://a.test/'))).toBe('https://a.test/');
    expect(pages.resolveSource('https://plain.test/')).toBe('https://plain.test/');
    expect(pages.resolveSource(`${WAKE_PREFIX}%`)).toBe('about:blank');
  });

  it('loads the address when the history cannot be put back', async () => {
    const pages = new SleepingPages();
    await pages.prepare('t', page(['https://a.test/']).wc);
    pages.resolveSource(wakeAddress('t', 'https://a.test/'));
    const woken = page([]);
    woken.raw.navigationHistory.restore.mockRejectedValue(new Error('no'));
    pages.created(woken.wc);
    await pages.restore(woken.wc);
    expect(woken.raw.loadURL).toHaveBeenCalledWith('https://a.test/');
  });

  it('keeps a page with unsaved typing until it moves on', async () => {
    const pages = new SleepingPages();
    const typed = page(['https://a.test/'], async () => true);
    pages.watch(typed.wc);
    expect(await pages.prepare('t', typed.wc)).toBe(true); // text the page came with
    typed.emit('before-input-event', { type: 'keyDown' });
    expect(await pages.prepare('t', typed.wc)).toBe(false);
    typed.emit('did-navigate');
    expect(await pages.prepare('t', typed.wc)).toBe(true);
  });

  it('keeps a page that is too busy to say whether it holds typing', async () => {
    vi.useFakeTimers();
    try {
      const pages = new SleepingPages();
      const busy = page(['https://a.test/'], () => new Promise(() => {}));
      pages.watch(busy.wc);
      busy.emit('before-input-event', { type: 'keyDown' });
      const answer = pages.prepare('t', busy.wc);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
