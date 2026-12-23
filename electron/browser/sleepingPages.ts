import type { NavigationEntry, WebContents, WebFrameMain } from 'electron';

/**
 * Pages out of sight are unloaded to save memory. This keeps what one had, so it
 * comes back as it was: its Back and Forward list, scroll position and form text.
 * A page holding typing that this may not bring back is not unloaded at all.
 */

/** The renderer gives a waking page this address, with `[tabId, url]` after it. */
export const WAKE_PREFIX = 'about:blank#spacron-wake=';
const MAX_SAVED = 40;
const TYPED_CHECK_MS = 1500;

interface SavedPage {
  entries: NavigationEntry[];
  index: number;
}

/** True when a text field, or an editor such as a chat box, has something in it. */
const HAS_TEXT = `(() => {
  const plain = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden', 'range', 'color', 'image']);
  const search = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.localName === 'textarea' || (el.localName === 'input' && !plain.has(el.type))) {
        if (el.value && !el.disabled && !el.readOnly) return true;
      } else if (el.isContentEditable && el.textContent.trim()) return true;
      if (el.shadowRoot && search(el.shadowRoot)) return true;
    }
    return false;
  };
  return search(document) || (document.designMode === 'on' && Boolean(document.body?.textContent.trim()));
})()`;

export class SleepingPages {
  private saved = new Map<string, SavedPage>();
  private typed = new WeakSet<WebContents>();
  private next: (SavedPage & { url: string }) | null = null;
  private waking = new WeakMap<WebContents, SavedPage & { url: string }>();

  /** Notice typing in a page, until it moves on to another one. */
  watch(wc: WebContents): void {
    wc.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') this.typed.add(wc);
    });
    wc.on('did-navigate', () => this.typed.delete(wc));
  }

  /** Save a page before it is unloaded. False: it holds unsaved typing, so leave it loaded. */
  async prepare(tabId: string, wc: WebContents): Promise<boolean> {
    if (this.typed.has(wc) && await this.hasText(wc)) return false;
    if (wc.isDestroyed()) return true;
    const entries = wc.navigationHistory.getAllEntries();
    this.saved.delete(tabId);
    if (entries.length) {
      this.saved.set(tabId, { entries, index: wc.navigationHistory.getActiveIndex() });
      if (this.saved.size > MAX_SAVED) this.saved.delete(this.saved.keys().next().value as string);
    }
    return true;
  }

  forget(tabId: string): void {
    this.saved.delete(tabId);
  }

  /**
   * Called as a `<webview>` is about to be made, with the address it asks for.
   * Returns the address to load: none for a saved page, because history can only
   * be put back into a page that has not loaded anything.
   */
  resolveSource(src: string): string {
    this.next = null;
    if (!src.startsWith(WAKE_PREFIX)) return src;
    let tabId: unknown;
    let url: unknown;
    try {
      [tabId, url] = JSON.parse(decodeURIComponent(src.slice(WAKE_PREFIX.length))) as unknown[];
    } catch {
      return 'about:blank';
    }
    if (typeof tabId !== 'string' || typeof url !== 'string') return 'about:blank';
    const page = this.saved.get(tabId);
    this.saved.delete(tabId);
    if (!page || page.entries[page.index]?.url !== url) return url;
    this.next = { ...page, url };
    return '';
  }

  /** The page asked for by the last `resolveSource` now exists. */
  created(wc: WebContents): void {
    if (this.next) this.waking.set(wc, this.next);
    this.next = null;
  }

  /** The page is in the window: put its history back, which also loads it. */
  async restore(wc: WebContents): Promise<void> {
    const page = this.waking.get(wc);
    if (!page) return;
    this.waking.delete(wc);
    try {
      await wc.navigationHistory.restore({ entries: page.entries, index: page.index });
    } catch {
      // A page that failed to load keeps its history; one that got none loads afresh.
      if (!wc.isDestroyed() && wc.navigationHistory.length() === 0) await wc.loadURL(page.url).catch(() => {});
    }
  }

  private async hasText(wc: WebContents): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const frames: WebFrameMain[] = wc.mainFrame.framesInSubtree;
      return await Promise.race([
        Promise.all(frames.map((frame) => frame.executeJavaScript(HAS_TEXT))).then((found) => found.some(Boolean)),
        // A page too busy to answer keeps its place.
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), TYPED_CHECK_MS); }),
      ]);
    } catch {
      return !wc.isDestroyed();
    } finally {
      clearTimeout(timer);
    }
  }
}
