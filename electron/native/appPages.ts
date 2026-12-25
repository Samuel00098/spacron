import type { WebContents } from 'electron';

/** The app's own pages: the main window, and the hidden one that runs Dash (docs/dash-process-plan.md). */
export type PageName = 'main' | 'dash';

/** Matches `DASH_IDENTITY_BASE` in `src/lib/stores/mcpBridge.ts` (0x8000_0000 + 1_000_000). */
export const DASH_IDENTITY_BASE = 0x8000_0000 + 1_000_000;

export interface DesktopGrantRoutingPayload {
  requestId?: string;
  sessionId?: number | null;
  chatId?: string | null;
}

type Page = Pick<WebContents, 'send' | 'isDestroyed'>;

/**
 * Which page gets which message. Every page names itself in its channel ids
 * (`ch_<page>_…`, preload.ts), so a reply goes only to the page that asked.
 */
export class AppPages {
  private readonly pages = new Map<PageName, Page>();

  attach(name: PageName, page: Page): void {
    this.pages.set(name, page);
  }

  /** Only if `page` is still the one: a new window may have taken its place. */
  detach(name: PageName, page: Page): void {
    if (this.pages.get(name) === page) this.pages.delete(name);
  }

  get(name: PageName): Page | null {
    const page = this.pages.get(name);
    return page && !page.isDestroyed() ? page : null;
  }

  isPage(name: PageName, page: unknown): boolean {
    const current = this.pages.get(name);
    return Boolean(current && current === page && !current.isDestroyed());
  }

  sendTo(name: PageName, event: string, payload: unknown): boolean {
    const page = this.get(name);
    if (!page) return false;
    page.send('spacron:event', event, payload);
    return true;
  }

  /** News from the daemon is for every page. */
  broadcast(event: string, payload: unknown): void {
    for (const page of this.pages.values()) if (!page.isDestroyed()) page.send('spacron:event', event, payload);
  }

  toChannel(kind: 'json' | 'binary', channelId: string, payload: unknown): void {
    const page = this.pages.get(channelId.startsWith('ch_dash_') ? 'dash' : 'main');
    if (page && !page.isDestroyed()) page.send(`spacron:channel-${kind}`, channelId, payload);
  }

  /** Which page owns a desktop permission request. */
  ownerOfDesktopGrant(request: DesktopGrantRoutingPayload | null | undefined, separateDashEngine: boolean): PageName {
    if (!separateDashEngine || !request) return 'main';
    if (typeof request.chatId === 'string' && (request.chatId.startsWith('pill:') || request.chatId.startsWith('voice:dash:'))) {
      return 'dash';
    }
    if (typeof request.sessionId === 'number' && request.sessionId >= DASH_IDENTITY_BASE) {
      return 'dash';
    }
    return 'main';
  }

  /**
   * Deliver a desktop permission request only to its owner page.
   * Returns false when the owner is absent or destroyed so the caller can
   * refuse the request immediately instead of letting it hang.
   */
  routeDesktopGrant(request: DesktopGrantRoutingPayload | null | undefined, separateDashEngine: boolean): boolean {
    const owner = this.ownerOfDesktopGrant(request, separateDashEngine);
    return this.sendTo(owner, 'mcp:desktop-grant-request', request);
  }

  /** The page that runs Dash, which alone may draw the pill and gets its clicks. */
  runsDash(): Page | null {
    return this.get('dash') ?? this.get('main');
  }
}
