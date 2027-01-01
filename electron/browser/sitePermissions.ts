import fs from 'node:fs';
import type { MenuItemConstructorOptions, Session, WebContents } from 'electron';
import type { SitePermission, SitePermissionAnswer, SitePermissionRequest } from '../../src/lib/platform/bridge';

type Decision = 'allow' | 'block';
type Decisions = Record<string, Record<string, Partial<Record<SitePermission, Decision>>>>;

/** Harmless enough to allow on any secure site without asking. */
const LOW_RISK = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'window-management']);
const KINDS: Array<[SitePermission, string]> = [
  ['notifications', 'Notifications'],
  ['microphone', 'Microphone'],
  ['camera', 'Camera'],
  ['location', 'Location'],
  ['clipboard', 'Read clipboard'],
];
const SINGLE: Record<string, SitePermission> = {
  notifications: 'notifications', geolocation: 'location', 'clipboard-read': 'clipboard',
};

/** The site of an https or local page; null for anything that may not hold permissions. */
export function secureOrigin(url?: string | null): string | null {
  try {
    const parsed = new URL(url ?? '');
    const local = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
    return parsed.protocol === 'https:' || local ? parsed.origin : null;
  } catch {
    return null;
  }
}

interface Details {
  requestingUrl?: string;
  mediaTypes?: Array<'video' | 'audio'>;
  mediaType?: 'video' | 'audio' | 'unknown';
}

interface Pending extends SitePermissionRequest {
  wc: WebContents;
  store: string;
  reply: Array<(allowed: boolean) => void>;
}

export interface SitePermissionOptions {
  /** Where answers are kept. */
  file: string;
  /** Chromium can only find a location on some systems; elsewhere sites are refused. */
  location: boolean;
  /** The tab a page is shown in, or null when nobody is there to answer. */
  tabOf(wc: WebContents): string | null;
  emit(event: string, payload: unknown): void;
  /** The operating system's own switch for the microphone and camera. */
  systemAccess(kind: 'microphone' | 'camera'): Promise<boolean>;
}

/** Chrome-style site permissions: ask once per site, then remember the answer. */
export class SitePermissions {
  private decisions: Decisions = {};
  private pending = new Map<string, Pending>();
  private temporary = new WeakMap<Session, string>();
  /** Questions closed without an answer; not asked again until the page changes. */
  private dismissed = new WeakMap<WebContents, Set<SitePermission>>();
  private recording = new WeakSet<WebContents>();
  private nextId = 1;

  constructor(private options: SitePermissionOptions) {
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(options.file, 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) this.decisions = saved as Decisions;
    } catch {
      // nothing saved yet
    }
  }

  get kinds(): Array<[SitePermission, string]> {
    return KINDS.filter(([kind]) => kind !== 'location' || this.options.location);
  }

  /** Each browser profile keeps its own answers; sessions that are not saved forget theirs. */
  private storeOf(session: Session): string {
    const folder = session.storagePath?.split(/[\\/]/).pop();
    if (folder) return folder;
    let name = this.temporary.get(session);
    if (!name) this.temporary.set(session, (name = `temporary:${this.nextId++}`));
    return name;
  }

  private decision(store: string, origin: string, kind: SitePermission): Decision | undefined {
    const value = this.decisions[store]?.[origin]?.[kind];
    return value === 'allow' || value === 'block' ? value : undefined;
  }

  private remember(store: string, origin: string, kind: SitePermission, decision?: Decision): void {
    const sites = (this.decisions[store] ??= {});
    const site = (sites[origin] ??= {});
    if (decision) site[kind] = decision;
    else delete site[kind];
    if (!Object.keys(site).length) delete sites[origin];
    if (store.startsWith('temporary:')) return;
    try {
      const saved = Object.fromEntries(Object.entries(this.decisions).filter(([name]) => !name.startsWith('temporary:')));
      fs.writeFileSync(`${this.options.file}.tmp`, JSON.stringify(saved, null, 2));
      fs.renameSync(`${this.options.file}.tmp`, this.options.file);
    } catch (error) {
      console.error('[browser] could not save site permissions:', error);
    }
  }

  /** What is being asked for, or null when this page may never have it. */
  private asked(permission: string, details: Details): SitePermission[] | null {
    if (permission === 'media') {
      const kinds = (details.mediaTypes ?? []).map((type): SitePermission => (type === 'audio' ? 'microphone' : 'camera'));
      return kinds.length ? [...new Set(kinds)].sort().reverse() : null;
    }
    const kind = SINGLE[permission];
    return kind && this.kinds.some(([known]) => known === kind) ? [kind] : null;
  }

  request(session: Session, wc: WebContents, permission: string, reply: (allowed: boolean) => void, details: Details): void {
    const requester = secureOrigin(details.requestingUrl);
    if (LOW_RISK.has(permission)) return reply(Boolean(requester));
    // Like Chrome, a frame asks on behalf of the site in the address bar.
    const origin = secureOrigin(wc.getURL());
    const kinds = this.asked(permission, details);
    const tabId = this.options.tabOf(wc);
    if (!origin || !requester || !kinds || !tabId) return reply(false);
    if (permission === 'notifications' && requester !== origin) return reply(false);

    const store = this.storeOf(session);
    if (kinds.some((kind) => this.decision(store, origin, kind) === 'block' || this.dismissed.get(wc)?.has(kind))) {
      return reply(false);
    }
    const open = kinds.filter((kind) => !this.decision(store, origin, kind));
    const grant = (allowed: boolean) => void this.grant(wc, kinds, allowed).then(reply);
    if (!open.length) return grant(true);

    for (const item of this.pending.values()) {
      if (item.wc === wc && item.kinds.join() === open.join()) {
        item.reply.push(grant);
        return;
      }
    }
    const id = `permission-${this.nextId++}`;
    this.pending.set(id, { id, tabId, origin, kinds: open, wc, store, reply: [grant] });
    this.options.emit('browser:permission-requested', { id, tabId, origin, kinds: open } satisfies SitePermissionRequest);
  }

  private async grant(wc: WebContents, kinds: SitePermission[], allowed: boolean): Promise<boolean> {
    if (!allowed) return false;
    for (const kind of kinds) {
      if (kind !== 'microphone' && kind !== 'camera') continue;
      if (!(await this.options.systemAccess(kind).catch(() => false))) return false;
      this.recording.add(wc);
    }
    return true;
  }

  check(session: Session, wc: WebContents | null, permission: string, requestingOrigin: string, details: Details): boolean {
    const requester = secureOrigin(details.requestingUrl || requestingOrigin);
    if (!requester) return false;
    if (LOW_RISK.has(permission)) return true;
    // A service worker has no page of its own.
    const origin = wc ? secureOrigin(wc.getURL()) : requester;
    if (!origin || (wc && !this.options.tabOf(wc))) return false;
    if (permission === 'notifications' && requester !== origin) return false;
    const store = this.storeOf(session);
    const allowed = (kind: SitePermission) => this.decision(store, origin, kind) === 'allow';
    if (permission === 'media') {
      if (details.mediaType === 'audio') return allowed('microphone');
      if (details.mediaType === 'video') return allowed('camera');
      return allowed('microphone') || allowed('camera');
    }
    const kinds = this.asked(permission, details);
    return Boolean(kinds?.every(allowed));
  }

  answer(id: string, answer: SitePermissionAnswer): void {
    const item = this.pending.get(id);
    if (!item) return;
    if (answer === 'allow' || answer === 'block') {
      for (const kind of item.kinds) this.remember(item.store, item.origin, kind, answer);
    } else {
      const closed = this.dismissed.get(item.wc) ?? new Set();
      for (const kind of item.kinds) closed.add(kind);
      this.dismissed.set(item.wc, closed);
    }
    this.close(item, answer === 'allow');
    // The same question may be open in another tab of this site.
    for (const other of [...this.pending.values()]) {
      if (other.store !== item.store || other.origin !== item.origin) continue;
      const answers = other.kinds.map((kind) => this.decision(other.store, other.origin, kind));
      if (answers.includes('block')) this.close(other, false);
      else if (!answers.includes(undefined)) this.close(other, true);
    }
  }

  private close(item: Pending, allowed: boolean): void {
    this.pending.delete(item.id);
    this.options.emit('browser:permission-closed', { id: item.id });
    for (const reply of item.reply) reply(allowed);
  }

  /** The page went away, and its questions with it. */
  leave(wc: WebContents): void {
    this.dismissed.delete(wc);
    this.recording.delete(wc);
    for (const item of [...this.pending.values()]) if (item.wc === wc) this.close(item, false);
  }

  /** Unloading a page would end its call or recording, or silence its notifications. */
  mustStayLoaded(wc: WebContents): boolean {
    const origin = secureOrigin(wc.getURL());
    return this.recording.has(wc)
      || Boolean(origin && this.decision(this.storeOf(wc.session), origin, 'notifications') === 'allow');
  }

  /** The menu behind the address bar button. */
  menu(wc: WebContents): MenuItemConstructorOptions[] {
    const origin = secureOrigin(wc.getURL());
    if (!origin) return [{ label: 'This page cannot ask for permissions', enabled: false }];
    const store = this.storeOf(wc.session);
    const choose = (kind: SitePermission, next?: Decision) => {
      const before = this.decision(store, origin, kind);
      if (before === next) return;
      this.remember(store, origin, kind, next);
      this.dismissed.get(wc)?.delete(kind);
      // A page keeps a microphone or camera it already has until it reloads.
      if (before === 'allow' && this.recording.has(wc) && (kind === 'microphone' || kind === 'camera')) wc.reload();
    };
    return [
      { label: `Permissions for ${new URL(origin).host}`, enabled: false },
      { type: 'separator' },
      ...this.kinds.map(([kind, label]): MenuItemConstructorOptions => {
        const now = this.decision(store, origin, kind);
        const option = (text: string, value?: Decision): MenuItemConstructorOptions =>
          ({ label: text, type: 'radio', checked: now === value, click: () => choose(kind, value) });
        return {
          label: `${label}: ${now === 'allow' ? 'Allowed' : now === 'block' ? 'Blocked' : 'Ask'}`,
          submenu: [option('Ask'), option('Allow', 'allow'), option('Block', 'block')],
        };
      }),
    ];
  }
}
