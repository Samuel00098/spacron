import type { BrowserManager } from '../browser/BrowserManager';
import { createHash } from 'node:crypto';

export type MirrorSource = Pick<BrowserManager, 'listTabs' | 'getActiveTabId' | 'getTabWebContents' | 'createTab' | 'prepareMirrorViewport'>;
type Target = { id: string; guest: number; url: string; width: number; height: number; seen: number };

// One instance per paired socket. Never fall back to capturing the desktop window.
export class BrowserMirror {
  private target?: Target;
  private controlling = false;
  private capturing = false;
  private lastCapture = 0;

  async request(browser: MirrorSource, method: string, params: unknown) {
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === 'browser.control' && p.id === null) {
      this.controlling = false;
      return { controlling: false };
    }
    if (method === 'browser.frame' && p.openIfEmpty === true && p.id == null &&
        !browser.listTabs({ includeBot: true }).length) {
      browser.createTab({ url: 'https://www.google.com/', activate: true });
    }
    // Include dedicated chat and bot tabs, but never hidden automation guests.
    const tabs = browser.listTabs({ includeBot: true }).map(({ id, title, url, ownerAgent }) => {
      let host = '';
      try { host = new URL(url).host; } catch { /* empty tab */ }
      return { id, title: (title || host || 'New tab').slice(0, 120), host, agent: ownerAgent?.name?.slice(0, 60) };
    });
    if (method === 'browser.frame') {
      if (this.capturing || Date.now() - this.lastCapture < 150) throw new Error('Frame requested too soon.');
      const active = browser.getActiveTabId();
      const id = p.id ?? (tabs.some(tab => tab.id === active) ? active : tabs[0]?.id);
      if (!tabs.some(t => t.id === id) || typeof id !== 'string') {
        this.target = undefined;
        this.controlling = false;
        return { tabs, id: null };
      }
      const wc = browser.getTabWebContents(id);
      if (!wc) throw new Error('Tab closed.');
      browser.prepareMirrorViewport(id);
      const url = wc.getURL();
      this.capturing = true;
      this.lastCapture = Date.now();
      try {
        const image = await wc.capturePage(undefined, { stayHidden: true });
        if (image.isEmpty() || wc.isDestroyed() || wc.getURL() !== url ||
            browser.getTabWebContents(id) !== wc || !browser.listTabs({ includeBot: true }).some(t => t.id === id)) {
          throw new Error('Waiting for the tab to finish loading.');
        }
        const { width, height } = image.getSize();
        if (this.target?.guest !== wc.id || this.target.id !== id || this.target.url !== url ||
            Date.now() - this.target.seen > 8000) this.controlling = false;
        this.target = { id, guest: wc.id, url, width, height, seen: Date.now() };
        const ratio = Math.min(1, 1280 / Math.max(width, height));
        const jpeg = image.resize({ width: Math.max(1, Math.round(width * ratio)), quality: 'good' }).toJPEG(68);
        const hash = createHash('sha256').update(jpeg).digest('hex');
        return { tabs, id, width, height, hash, controlling: this.controlling,
          jpeg: p.hash === hash ? undefined : jpeg.toString('base64') };
      } finally { this.capturing = false; }
    }

    const target = this.target;
    const wc = target && browser.getTabWebContents(target.id);
    if (!target || !wc || wc.id !== target.guest || wc.getURL() !== target.url ||
        target.id !== p.id || !tabs.some(t => t.id === target.id) || Date.now() - target.seen > 8000) {
      this.controlling = false;
      throw new Error('Refresh this tab before taking control.');
    }
    if (method === 'browser.control') {
      this.controlling = true;
      return { controlling: true };
    }
    if (method !== 'browser.input' || !this.controlling) throw new Error('Take control of this tab first.');
    if (p.action === 'text' && typeof p.text === 'string' && p.text.length <= 2000) {
      await wc.insertText(p.text);
    } else if (p.action === 'enter' || p.action === 'backspace') {
      const keyCode = p.action === 'enter' ? 'Enter' : 'Backspace';
      wc.sendInputEvent({ type: 'keyDown', keyCode });
      wc.sendInputEvent({ type: 'keyUp', keyCode });
    } else {
      const coordinate = (value: unknown, size: number) => {
        if (typeof value !== 'number' || !(value >= 0 && value <= 1)) throw new Error('Invalid position.');
        return Math.min(size - 1, Math.floor(value * size));
      };
      const x = coordinate(p.x, target.width), y = coordinate(p.y, target.height);
      if (p.action === 'tap') {
        wc.sendInputEvent({ type: 'mouseMove', x, y });
        wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      } else if (p.action === 'scroll' && typeof p.dy === 'number' && Math.abs(p.dy) <= 1) {
        wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaY: Math.round(p.dy * target.height), deltaX: 0, canScroll: true });
      } else throw new Error('Invalid browser action.');
    }
    return { ok: true };
  }
}
