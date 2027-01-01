import path from 'node:path';
import { app, BrowserWindow, Menu, WebContents, WebContentsView, nativeImage, nativeTheme, session, systemPreferences, webContents } from 'electron';
import {
  PageTheme,
  applyColorSchemeHeader,
  responseUsesServerColorSchemeHint,
} from './pageTheme';
import { chromeUserAgent, googleSignInHeaders } from './googleSignIn';
import { pageMenu } from './contextMenu';
import { SitePermissions } from './sitePermissions';
import { SleepingPages } from './sleepingPages';
import { watchYouTubeSwitches } from './youtubePlayback';
import {
  BUG_RECORDER_STEP_PREFIX,
  BUG_RECORDER_STOP_PREFIX,
} from '../../src/lib/services/bugRecorderTypes';

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserTabInfo {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  partition: string;
  projectId?: string;
  ownerAgent?: { sessionId: string; name: string } | null;
  agentPaused?: boolean;
}

export interface DeviceEmulationParams {
  enabled: boolean;
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
}

interface ManagedTab {
  id: string;
  wc: WebContents;
  /** Non-null only for fallback WebContentsView tabs (e.g. headless agent tabs). DOM `<webview>` tabs have `view: null`. */
  view: WebContentsView | null;
  /** Non-null only for hidden offscreen bot browser tabs (never shown in the Browser panel). */
  hiddenWindow?: BrowserWindow | null;
  hidden?: boolean;
  partition: string;
  /** Project whose Browser panel holds this tab; unset for bot and chat tabs. */
  projectId?: string;
  url: string;
  pendingUrl: string | null;
  title: string;
  favicon?: string;
  /** Page the favicon came from; another site must not show it. */
  faviconPage?: string;
  isLoading: boolean;
  designMode: boolean;
  pageTheme: PageTheme;
  hasExplicitPageTheme: boolean;
  serverHintTheme: PageTheme | null;
  serverUsesColorSchemeHint: boolean;
  themeReloadTimer?: ReturnType<typeof setTimeout>;
  pendingThemeReload?: PageTheme;
  ownerAgent: { sessionId: string; name: string } | null;
  agentPaused?: boolean;
  agentControlEpoch?: number;
  devToolsOpen: boolean;
  devToolsWindow?: BrowserWindow;
  devToolsMinimized?: boolean;
}

const DESIGN_WORLD_ID = 777;
const DESIGN_PICK_PREFIX = '__SPACRON_DESIGN_PICK__:';
const DESIGN_CANCEL_TOKEN = '__SPACRON_DESIGN_CANCEL__';
const DEFAULT_PARTITION = 'persist:spacron-browser';
const BOT_PARTITION_PREFIX = 'spacron-bot-';
const STANDALONE_CHAT_PARTITION_PREFIX = 'spacron-chat-';

function sameOrigin(a: string, b?: string): boolean {
  try {
    return Boolean(b) && new URL(a).origin === new URL(b!).origin;
  } catch {
    return false;
  }
}

/** Bot tabs live in their own pane; a No Project chat's tabs are ordinary Browser tabs. */
function isDedicatedPartition(partition?: string | null): boolean {
  return Boolean(partition?.startsWith(BOT_PARTITION_PREFIX));
}

/** Names whose browser a tab belongs to; its pages still use the saved browser profile. */
function isRoutingPartition(partition?: string | null): boolean {
  return isDedicatedPartition(partition) || Boolean(partition?.startsWith(STANDALONE_CHAT_PARTITION_PREFIX));
}

const OAUTH_HOST_RE =
  /(accounts\.google\.com|github\.com\/login|login\.microsoftonline\.com|appleid\.apple\.com|auth0\.com|okta\.com|clerk\.|supabase\.co\/auth|oauth|signin|sign-in|authorize)/i;

function buildDesignModeScript(enable: boolean): string {
  if (!enable) {
    return `(() => {
      if (window.__spacronDesignCleanup) {
        window.__spacronDesignCleanup();
        delete window.__spacronDesignCleanup;
      }
    })();`;
  }
  return `(() => {
    if (window.__spacronDesignCleanup) window.__spacronDesignCleanup();
    const prevCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = 'crosshair';

    const host = document.createElement('div');
    host.id = '__spacron-design-overlay-host';
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:2px solid #6366f1;background:rgba(99,102,241,0.14);border-radius:3px;pointer-events:none;transition:all 30ms ease;display:none;box-sizing:border-box;';
    const tag = document.createElement('div');
    tag.style.cssText = 'position:fixed;background:#1e1b4b;color:#e0e7ff;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 7px;border-radius:4px;white-space:nowrap;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,0.4);display:none;';
    host.appendChild(box);
    host.appendChild(tag);
    (document.documentElement || document.body).appendChild(host);

    const cssSelector = (el) => {
      if (!el || el.nodeType !== 1) return '';
      if (el.id) return '#' + CSS.escape(el.id);
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
        const cls = Array.from(cur.classList || []).slice(0, 2).map(c => '.' + CSS.escape(c)).join('');
        if (cls) part += cls;
        parts.unshift(part);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    };

    const breadcrumbs = (el) => {
      const out = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && out.length < 8) {
        let label = cur.tagName.toLowerCase();
        if (cur.id) label += '#' + cur.id;
        else if (cur.classList && cur.classList.length) label += '.' + cur.classList[0];
        out.unshift(label);
        cur = cur.parentElement;
      }
      return out;
    };

    let current = null;
    const updateHover = (x, y) => {
      const target = document.elementFromPoint(x, y);
      if (!target || host.contains(target)) return;
      current = target;
      const r = target.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) {
        box.style.display = 'none';
        tag.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      box.style.left = r.left + 'px';
      box.style.top = r.top + 'px';
      box.style.width = r.width + 'px';
      box.style.height = r.height + 'px';
      tag.style.display = 'block';
      tag.textContent = target.tagName.toLowerCase() + (target.id ? '#' + target.id : '') + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
      tag.style.left = Math.max(4, Math.min(window.innerWidth - 180, r.left)) + 'px';
      tag.style.top = (r.top > 26 ? r.top - 24 : r.bottom + 4) + 'px';
    };

    const onMove = (e) => updateHover(e.clientX, e.clientY);

    const swallowPress = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      updateHover(e.clientX, e.clientY);
    };

    const onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const el = (target && !host.contains(target) ? target : current);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const styleKeys = [
        'display','position','width','height','margin','padding','color','backgroundColor',
        'fontFamily','fontSize','fontWeight','lineHeight','border','borderRadius','boxShadow',
        'flexDirection','justifyContent','alignItems','gap','gridTemplateColumns','opacity','zIndex'
      ];
      const styles = {};
      for (const k of styleKeys) styles[k] = cs[k];
      const attributes = {};
      for (const attr of Array.from(el.attributes || [])) {
        attributes[attr.name] = attr.value;
      }
      const classes = Array.from(el.classList || []);
      const ancestorPath = breadcrumbs(el);
      // Hide highlight box before main process captures the element screenshot.
      box.style.display = 'none';
      tag.style.display = 'none';
      const payload = {
        selector: cssSelector(el),
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.textContent || '').trim().slice(0, 500),
        html: (el.outerHTML || '').slice(0, 12000),
        styles,
        attributes,
        classes,
        ancestorPath,
        breadcrumbs: ancestorPath,
        page: { url: window.location.href, title: document.title || '' },
        rect: {
          x: Math.max(0, Math.round(r.left)),
          y: Math.max(0, Math.round(r.top)),
          width: Math.max(1, Math.round(r.width)),
          height: Math.max(1, Math.round(r.height)),
        },
      };
      console.info(${JSON.stringify(DESIGN_PICK_PREFIX)} + JSON.stringify(payload));
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        console.info(${JSON.stringify(DESIGN_CANCEL_TOKEN)});
      }
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('pointerdown', swallowPress, true);
    document.addEventListener('mousedown', swallowPress, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.__spacronDesignCleanup = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('pointerdown', swallowPress, true);
      document.removeEventListener('mousedown', swallowPress, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.documentElement.style.cursor = prevCursor;
      host.remove();
    };
  })();`;
}

export class BrowserManager {
  private mainWindow: BrowserWindow;
  private emitToShell: (event: string, payload: unknown) => void;
  private getWindowIcon?: () => Electron.NativeImage | undefined;
  private tabs = new Map<string, ManagedTab>();
  private configuredPartitions = new Set<string>();
  private configuredSessions = new WeakSet<Electron.Session>();
  private pendingMainFrameHints = new Map<number, { theme: PageTheme; usesHint: boolean }>();
  private wiredWebContents = new WeakSet<WebContents>();
  private defaultPageTheme: PageTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  /** Pages the shell lists but has not loaded. */
  private parkedTabs = new Set<string>();
  private sleepingTabs: BrowserTabInfo[] = [];
  /** What unloaded pages had, for when they load again. */
  readonly sleepingPages = new SleepingPages();
  readonly sitePermissions = new SitePermissions({
    file: path.join(app.getPath('userData'), 'browser-permissions.json'),
    location: process.platform === 'win32',
    // Hidden, agent-only and bot pages have nobody in front of them to answer.
    tabOf: (wc) => {
      const tab = this.findTabByWebContentsId(wc.id);
      return tab && !tab.hidden && !tab.view && !isDedicatedPartition(tab.partition) ? tab.id : null;
    },
    emit: (event, payload) => this.emitToShell(event, payload),
    systemAccess: async (kind) => process.platform !== 'darwin' || systemPreferences.askForMediaAccess(kind),
  });
  private guestAttachWaiters: Array<{
    excludeIds?: Set<string>;
    partition?: string;
    projectOnly?: boolean;
    tabId?: string;
    resolve: (tabId: string | null) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private activeTabId: string | null = null;
  private bounds: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };
  private visible = false;
  private frozen = false;
  private nextId = 1;

  private onWebContentsCreated = (_event: Electron.Event, wc: WebContents): void => {
    if (wc.getType() !== 'webview') return;
    this.sleepingPages.created(wc);
    this.ensureSessionConfigured(wc.session);
    void this.applyEmulatedColorScheme(wc, this.defaultPageTheme);
    const wcId = wc.id;
    wc.once('destroyed', () => {
      this.pendingMainFrameHints.delete(wcId);
    });
  };

  constructor(
    mainWindow: BrowserWindow,
    emitToShell: (event: string, payload: unknown) => void,
    getWindowIcon?: () => Electron.NativeImage | undefined,
  ) {
    this.mainWindow = mainWindow;
    this.emitToShell = emitToShell;
    this.getWindowIcon = getWindowIcon;
    app.on('web-contents-created', this.onWebContentsCreated);
    // Configure the default browser partition's Chrome User-Agent immediately
    // so the very first `<webview>` request never sends an `Electron/...` UA.
    this.ensurePartitionConfigured(DEFAULT_PARTITION);
  }

  prepareMirrorViewport(id: string): void {
    const view = this.tabs.get(id)?.view;
    if (!view) return;
    // The desktop panel may never have laid out this guest.
    const { width, height } = view.getBounds();
    if (!width || !height) view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
  }

  getTabWebContents(tabId: string): WebContents | null {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return null;
    return tab.wc;
  }

  getTabView(tabId: string): WebContentsView | null {
    return this.tabs.get(tabId)?.view ?? null;
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  listTabs(opts?: {
    includeHidden?: boolean;
    hiddenOwnerAgentId?: string;
    includeBot?: boolean;
    partition?: string;
  }): BrowserTabInfo[] {
    return Array.from(this.tabs.values())
      .filter((t) => {
        if (this.parkedTabs.has(t.id)) return false;
        if (opts?.hiddenOwnerAgentId) {
          return Boolean(t.hidden) && t.ownerAgent?.sessionId === opts.hiddenOwnerAgentId;
        }
        if (opts?.partition) {
          return !t.hidden && t.partition === opts.partition;
        }
        if (!opts?.includeHidden && t.hidden) return false;
        if (!opts?.includeBot && isDedicatedPartition(t.partition)) return false;
        return true;
      })
      .map((t) => this.serializeTab(t));
  }

  setSleepingTabs(tabs: unknown, parked: unknown = []): void {
    this.parkedTabs = new Set(Array.isArray(parked) ? parked.filter(id => typeof id === 'string') : []);
    if (this.activeTabId && this.parkedTabs.has(this.activeTabId)) this.activeTabId = null;
    this.sleepingTabs = (Array.isArray(tabs) ? tabs : [])
      .filter((tab) => typeof tab?.id === 'string' && typeof tab.url === 'string')
      .map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: typeof tab.title === 'string' ? tab.title : '',
        partition: typeof tab.partition === 'string' ? tab.partition : DEFAULT_PARTITION,
        ...(typeof tab.projectId === 'string' ? { projectId: tab.projectId } : {}),
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
      }));
  }

  /** Save a page that is about to be unloaded. False: it has unsaved typing or a job to do, so it must stay. */
  async prepareSleep(tabId: string): Promise<boolean> {
    const wc = this.getTabWebContents(tabId);
    if (wc && this.sitePermissions.mustStayLoaded(wc)) return false;
    return wc ? this.sleepingPages.prepare(tabId, wc) : true;
  }

  showSitePermissions(tabId: string): void {
    const wc = this.getTabWebContents(tabId);
    if (wc) Menu.buildFromTemplate(this.sitePermissions.menu(wc)).popup({ window: this.mainWindow });
  }

  listSleepingTabs(): BrowserTabInfo[] {
    return this.sleepingTabs.filter((tab) => !this.parkedTabs.has(tab.id) && !this.tabs.has(tab.id));
  }

  /** Load a sleeping page again without showing it. False when it did not come back. */
  async wakeTab(tabId: string): Promise<boolean> {
    if (this.tabs.has(tabId)) return true;
    const sleeping = this.sleepingTabs.find((tab) => tab.id === tabId);
    if (!sleeping) return false;
    this.emitToShell('browser:wake-tab', { tabId });
    if (!(await this.waitForGuestTab(5000, { tabId }))) return false;
    const blank = !sleeping.url || sleeping.url === 'about:blank';
    for (const until = Date.now() + 8000; Date.now() < until;) {
      const wc = this.getTabWebContents(tabId);
      if (!wc || wc.isDestroyed()) return false;
      const url = wc.getURL();
      if (!wc.isLoading() && (blank || (url && url !== 'about:blank'))) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  isTabHidden(tabId: string): boolean {
    return Boolean(this.tabs.get(tabId)?.hidden);
  }

  getTabPartition(tabId: string): string | null {
    return this.tabs.get(tabId)?.partition ?? null;
  }

  isHostedTab(tabId: string, wc: WebContents): boolean {
    const tab = this.tabs.get(tabId);
    return Boolean(tab && !tab.hidden && !tab.view && tab.wc === wc && !wc.isDestroyed());
  }

  reportAgentNavigation(tabId: string, text: string, duration: number): void {
    this.emitToShell('browser:agent-address', { tabId, text, duration });
  }

  reportAgentActivity(tabId: string, activity: 'thinking' | 'scrolling' | 'typing' | 'clicking' | 'waiting'): void {
    const tab = this.tabs.get(tabId);
    if (tab?.ownerAgent && this.isHostedTab(tabId, tab.wc)) {
      this.emitToShell('browser:agent-activity', { tabId, activity });
    }
  }

  reportAgentPointer(
    tabId: string,
    wc: WebContents,
    x: number,
    y: number,
    action: 'move' | 'click' | 'type',
  ): void {
    if (!this.isHostedTab(tabId, wc)) return;
    const zoom = wc.getZoomFactor();
    this.emitToShell('browser:agent-pointer', { tabId, x: x * zoom, y: y * zoom, action });
  }

  private findTabByWebContentsId(webContentsId?: number): ManagedTab | null {
    if (typeof webContentsId !== 'number') return null;
    for (const tab of this.tabs.values()) {
      if (!tab.wc.isDestroyed() && tab.wc.id === webContentsId) {
        return tab;
      }
    }
    return null;
  }

  private clearThemeReloadTimer(tab: ManagedTab): void {
    if (tab.themeReloadTimer) {
      clearTimeout(tab.themeReloadTimer);
      tab.themeReloadTimer = undefined;
    }
  }

  private async applyEmulatedColorScheme(wc: WebContents, theme: PageTheme): Promise<void> {
    if (wc.isDestroyed()) return;
    try {
      const debuggerSession = wc.debugger;
      if (!debuggerSession.isAttached()) {
        try {
          debuggerSession.attach('1.3');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('Already attached')) {
            return;
          }
        }
      }
      if (wc.isDestroyed()) return;
      await debuggerSession.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: theme }],
      });
    } catch {
      // ignore transient errors (e.g. DevTools owns debugger or WebContents destroyed mid-call)
    }
  }

  private ensureSessionConfigured(sess: Electron.Session): void {
    if (this.configuredSessions.has(sess)) return;
    this.configuredSessions.add(sess);

    let nativeUserAgent = '';
    try {
      nativeUserAgent = sess.getUserAgent();
      const chromeUa = chromeUserAgent(nativeUserAgent);
      if (chromeUa) {
        sess.setUserAgent(chromeUa);
      }
    } catch {
      // ignore session UA errors
    }

    sess.setPermissionRequestHandler((wc, permission, callback, details) => {
      this.sitePermissions.request(sess, wc, permission, callback, details);
    });
    sess.setPermissionCheckHandler((wc, permission, requestingOrigin, details) =>
      this.sitePermissions.check(sess, wc, permission, requestingOrigin, details));
    try {
      sess.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'site-preload.cjs') });
    } catch (error) {
      console.error('[browser] sites will read unanswered permissions as blocked:', error);
    }

    sess.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        const tab = this.findTabByWebContentsId(details.webContentsId);
        const theme = tab?.pageTheme ?? this.defaultPageTheme;
        const { headers, applied } = applyColorSchemeHeader(
          details.requestHeaders,
          details.url,
          details.resourceType,
          theme,
        );
        if (details.resourceType === 'mainFrame' && applied) {
          if (tab) {
            tab.serverHintTheme = theme;
          } else if (typeof details.webContentsId === 'number') {
            const existing = this.pendingMainFrameHints.get(details.webContentsId);
            this.pendingMainFrameHints.set(details.webContentsId, {
              theme,
              usesHint: existing?.usesHint ?? false,
            });
          }
        }
        callback({ requestHeaders: googleSignInHeaders(headers, details.url, nativeUserAgent) });
      } catch {
        callback({ requestHeaders: details.requestHeaders });
      }
    });

    sess.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        if (details.resourceType === 'mainFrame') {
          const usesHint = responseUsesServerColorSchemeHint(
            details.url,
            details.method,
            details.responseHeaders,
          );
          const tab = this.findTabByWebContentsId(details.webContentsId);
          if (tab) {
            tab.serverUsesColorSchemeHint = usesHint;
          } else if (typeof details.webContentsId === 'number') {
            const existing = this.pendingMainFrameHints.get(details.webContentsId);
            this.pendingMainFrameHints.set(details.webContentsId, {
              theme: existing?.theme ?? this.defaultPageTheme,
              usesHint,
            });
          }
        }
      } catch {
        // ignore header inspection errors
      }
      callback({});
    });
  }

  private ensurePartitionConfigured(partition: string): void {
    if (this.configuredPartitions.has(partition)) return;
    this.configuredPartitions.add(partition);
    try {
      this.ensureSessionConfigured(session.fromPartition(partition));
    } catch {
      // ignore session errors
    }
  }

  private serializeTab(t: ManagedTab): BrowserTabInfo {
    const wc = t.wc;
    const alive = !wc.isDestroyed();
    const reportedUrl = t.pendingUrl ?? (alive ? wc.getURL() || t.url : t.url);
    return {
      id: t.id,
      url: reportedUrl,
      title: alive ? wc.getTitle() || t.title : t.title,
      favicon: sameOrigin(reportedUrl, t.faviconPage) ? t.favicon : undefined,
      isLoading: t.isLoading,
      canGoBack: alive ? wc.navigationHistory.canGoBack() : false,
      canGoForward: alive ? wc.navigationHistory.canGoForward() : false,
      partition: t.partition,
      projectId: t.projectId,
      ownerAgent: t.ownerAgent,
      agentPaused: t.agentPaused,
    };
  }

  private emitTabUpdate(t: ManagedTab, eventName = 'browser:tab-updated'): void {
    if (t.hidden) return;
    this.emitToShell(eventName, this.serializeTab(t));
  }

  private wireWebContents(tab: ManagedTab): void {
    const wc = tab.wc;
    if (this.wiredWebContents.has(wc)) return;
    this.wiredWebContents.add(wc);

    const id = tab.id;
    const partition = tab.partition;
    this.sleepingPages.watch(wc);
    if (!tab.hidden) {
      watchYouTubeSwitches(wc, () => this.activeTabId === id && this.tabs.get(id)?.wc === wc);
    }

    // Handle OAuth popups as real shared-session BrowserWindows; regular target=_blank opens a tab in Spacron.
    // Hidden background bot tabs never open visible popups or touch the shell UI.
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (tab.hidden) {
        if (url && /^https?:\/\//i.test(url) && !wc.isDestroyed()) {
          void wc.loadURL(url).catch(() => {});
        }
        return { action: 'deny' };
      }
      const isPopup = disposition === 'new-window' || OAUTH_HOST_RE.test(url);
      if (isPopup) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 540,
            height: 720,
            icon: this.getWindowIcon?.(),
            autoHideMenuBar: true,
            webPreferences: {
              // The session the tab itself signs in with, or the login would not carry over.
              partition: isRoutingPartition(partition) ? DEFAULT_PARTITION : partition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      this.emitToShell('browser:new-tab-requested', { sourceTabId: id, url, partition });
      return { action: 'deny' };
    });

    wc.on('context-menu', (_event, params) => {
      if (tab.hidden || tab.view) return;
      const openTab = (target: { url: string } | { search: string }) =>
        this.emitToShell('browser:new-tab-requested', { sourceTabId: id, partition, ...target });
      Menu.buildFromTemplate(pageMenu(wc, params, {
        back: () => this.goBack(id),
        forward: () => this.goForward(id),
        reload: () => this.reload(id),
        openTab: (url) => openTab({ url }),
        search: (search) => openTab({ search }),
        inspect: (x, y) => {
          if (!wc.isDevToolsOpened()) this.toggleDevTools(id);
          wc.inspectElement(x, y);
        },
      })).popup({ window: this.mainWindow });
    });

    wc.once('destroyed', () => this.sitePermissions.leave(wc));

    wc.on('did-start-loading', () => {
      this.clearThemeReloadTimer(tab);
      tab.pendingThemeReload = undefined;
      tab.isLoading = true;
      this.emitTabUpdate(tab);
    });

    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        this.sitePermissions.leave(wc);
        void this.applyEmulatedColorScheme(wc, tab.pageTheme);
      }
    });

    wc.on('dom-ready', () => {
      void this.applyEmulatedColorScheme(wc, tab.pageTheme);
    });

    wc.on('devtools-closed', () => {
      void this.applyEmulatedColorScheme(wc, tab.pageTheme);
    });

    wc.on('did-stop-loading', () => {
      tab.isLoading = false;
      if (tab.pendingThemeReload === tab.pageTheme) this.scheduleThemeReload(tab);
      tab.pendingUrl = null;
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.title;
      if (tab.designMode) {
        void this.applyDesignMode(tab, true);
      }
      this.emitTabUpdate(tab);
    });

    wc.on('did-navigate', (_e, url) => {
      tab.pendingUrl = null;
      tab.url = url;
      this.emitTabUpdate(tab);
    });

    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      tab.pendingUrl = null;
      tab.url = url;
      this.emitTabUpdate(tab);
    });

    wc.on('page-title-updated', (_e, title) => {
      tab.title = title;
      this.emitTabUpdate(tab);
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      tab.favicon = favicons[0];
      tab.faviconPage = wc.getURL();
      this.emitTabUpdate(tab);
    });

    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 /* ERR_ABORTED */) return;
      tab.isLoading = false;
      tab.pendingUrl = null;
      if (!tab.hidden) {
        this.emitToShell('browser:load-error', {
          tabId: id,
          errorCode,
          errorDescription,
          url: validatedURL,
        });
      }
      this.emitTabUpdate(tab);
    });

    wc.on('console-message', ({ message, level, lineNumber, sourceId }) => {
      if (tab.hidden) return;
      if (message === DESIGN_CANCEL_TOKEN) {
        tab.designMode = false;
        void this.applyDesignMode(tab, false);
        this.emitToShell('browser:design-cancel', { tabId: id });
        return;
      }
      if (message.startsWith(DESIGN_PICK_PREFIX)) {
        const raw = message.slice(DESIGN_PICK_PREFIX.length);
        void this.handleDesignPick(tab, raw);
        return;
      }
      // Bug recorder traffic is consumed by BugRecorder, not the user console.
      if (message.startsWith(BUG_RECORDER_STEP_PREFIX) || message.startsWith(BUG_RECORDER_STOP_PREFIX)) {
        return;
      }

      const levelName = level === 'warning' ? 'warn' : level === 'info' ? 'log' : level;

      this.emitToShell('browser:console', {
        tabId: id,
        level: levelName,
        message,
        line: lineNumber,
        url: sourceId,
        timestamp: new Date().toISOString(),
      });
    });

    wc.once('destroyed', () => {
      this.clearThemeReloadTimer(tab);
      this.pendingMainFrameHints.delete(wc.id);
      const current = this.tabs.get(id);
      if (current && current.wc === wc) {
        this.tabs.delete(id);
        if (this.activeTabId === id) {
          this.activeTabId = this.firstVisibleTabId();
        }
      }
    });
  }

  /**
   * Registers an existing DOM `<webview>` guest WebContents so Design Mode,
   * Draw Mode screenshots, OAuth popups, DevTools, and Agent CDP work natively
   * without a floating OS overlay.
   */
  attachGuestWebContents(
    tabId: string,
    webContentsId: number,
    opts?: { url?: string; partition?: string; projectId?: string; activate?: boolean; pageTheme?: PageTheme },
  ): BrowserTabInfo | null {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return null;

    const partition = opts?.partition || DEFAULT_PARTITION;
    this.ensureSessionConfigured(wc.session);

    const existing = this.tabs.get(tabId);
    if (existing && existing.wc === wc) {
      if (opts?.projectId) existing.projectId = opts.projectId;
      if (opts?.activate && !isDedicatedPartition(partition)) this.activeTabId = tabId;
      if (opts?.pageTheme) {
        void this.setPageTheme(tabId, opts.pageTheme);
      }
      return this.serializeTab(existing);
    }

    const pendingHint = this.pendingMainFrameHints.get(wc.id);
    this.pendingMainFrameHints.delete(wc.id);

    // If a fallback WebContentsView existed under this id, detach and close it.
    if (existing?.view) {
      this.clearThemeReloadTimer(existing);
      this.detachView(existing.view);
      if (!existing.wc.isDestroyed()) {
        try {
          existing.wc.close();
        } catch {
          // ignore
        }
      }
    }

    const tab: ManagedTab = {
      id: tabId,
      wc,
      view: null,
      partition,
      projectId: opts?.projectId,
      url: wc.getURL() || opts?.url || 'about:blank',
      pendingUrl: null,
      title: wc.getTitle() || 'New Tab',
      isLoading: wc.isLoading(),
      designMode: existing?.designMode ?? false,
      pageTheme: opts?.pageTheme ?? existing?.pageTheme ?? this.defaultPageTheme,
      hasExplicitPageTheme: Boolean(opts?.pageTheme || existing?.hasExplicitPageTheme),
      serverHintTheme: pendingHint?.theme ?? existing?.serverHintTheme ?? null,
      serverUsesColorSchemeHint:
        pendingHint?.usesHint ?? existing?.serverUsesColorSchemeHint ?? false,
      ownerAgent: existing?.ownerAgent ?? null,
      agentPaused: existing?.agentPaused,
      agentControlEpoch: existing?.agentControlEpoch,
      devToolsOpen: wc.isDevToolsOpened(),
    };
    this.tabs.set(tabId, tab);
    this.wireWebContents(tab);
    void this.applyEmulatedColorScheme(wc, tab.pageTheme);

    if (!this.parkedTabs.has(tabId) && !isDedicatedPartition(partition) && (opts?.activate || !this.activeTabId)) {
      this.activeTabId = tabId;
    }

    if (tab.designMode) {
      void this.applyDesignMode(tab, true);
    }

    const info = this.serializeTab(tab);
    this.emitTabUpdate(tab);
    this.resolveGuestAttachWaiters(tabId);
    return info;
  }

  private firstVisibleTabId(): string | null {
    for (const [id, tab] of this.tabs) {
      if (!tab.hidden && !this.parkedTabs.has(id) && !isDedicatedPartition(tab.partition)) return id;
    }
    return null;
  }

  private resolveGuestAttachWaiters(tabId: string): void {
    if (this.guestAttachWaiters.length === 0) return;
    const attached = this.tabs.get(tabId);
    const remaining: typeof this.guestAttachWaiters = [];
    for (const waiter of this.guestAttachWaiters) {
      const excluded = waiter.excludeIds?.has(tabId) || (waiter.tabId && waiter.tabId !== tabId);
      const partitionMismatch = waiter.partition && attached?.partition !== waiter.partition;
      if (excluded || partitionMismatch || (waiter.projectOnly && isRoutingPartition(attached?.partition))) {
        remaining.push(waiter);
      } else {
        clearTimeout(waiter.timer);
        waiter.resolve(tabId);
      }
    }
    this.guestAttachWaiters = remaining;
  }

  requestOpenPreview(
    url: string,
    opts?: { partition?: string; newTab?: boolean; agentName?: string; snapToSidebar?: boolean; agentId?: string; tabId?: string },
  ): void {
    this.emitToShell('browser:agent-open-preview', {
      url,
      ...(opts?.partition ? { partition: opts.partition } : {}),
      ...(opts?.newTab ? { newTab: true } : {}),
      ...(opts?.agentId ? { agentId: opts.agentId } : {}),
      ...(opts?.tabId ? { tabId: opts.tabId } : {}),
      ...(opts?.agentName ? { agentName: opts.agentName } : {}),
      ...(opts?.snapToSidebar ? { snapToSidebar: true } : {}),
    });
  }

  requestRevealPreview(opts?: { agentId?: string; agentName?: string; snapToSidebar?: boolean; tabId?: string }): void {
    this.emitToShell('browser:agent-reveal-preview', {
      ...(opts?.agentId ? { agentId: opts.agentId } : {}),
      ...(opts?.tabId ? { tabId: opts.tabId } : {}),
      ...(opts?.agentName ? { agentName: opts.agentName } : {}),
      ...(opts?.snapToSidebar ? { snapToSidebar: true } : {}),
    });
  }

  requestNewTab(url: string, opts?: { partition?: string; agentName?: string }): void {
    this.emitToShell('browser:new-tab-requested', {
      url,
      ...(opts?.partition ? { partition: opts.partition } : {}),
      ...(opts?.agentName ? { agentName: opts.agentName } : {}),
    });
  }

  waitForGuestTab(
    timeoutMs: number,
    opts?: { excludeIds?: Set<string>; partition?: string; projectOnly?: boolean; tabId?: string },
  ): Promise<string | null> {
    // Check if a matching attached guest tab already exists.
    for (const [id, tab] of this.tabs) {
      if (
        !tab.hidden &&
        tab.view === null &&
        !tab.wc.isDestroyed() &&
        (!this.parkedTabs.has(id) || opts?.tabId === id) &&
        !opts?.excludeIds?.has(id) &&
        (!opts?.tabId || opts.tabId === id) &&
        (!opts?.projectOnly || !isRoutingPartition(tab.partition)) &&
        (!opts?.partition || tab.partition === opts.partition)
      ) {
        return Promise.resolve(id);
      }
    }
    return new Promise((resolve) => {
      const waiter = {
        excludeIds: opts?.excludeIds,
        partition: opts?.partition,
        projectOnly: opts?.projectOnly,
        tabId: opts?.tabId,
        resolve,
        timer: setTimeout(() => {
          this.guestAttachWaiters = this.guestAttachWaiters.filter((w) => w !== waiter);
          resolve(null);
        }, timeoutMs),
      };
      this.guestAttachWaiters.push(waiter);
    });
  }

  /**
   * Create a hidden offscreen Chromium window for background bot runs.
   * Never attaches to `mainWindow`, never touches `activeTabId`, and never emits
   * shell UI events — while still having a real 1280×800 compositor surface so
   * CDP layout, clicks, accessibility snapshots, and screenshots work reliably.
   */
  createHiddenTab(opts?: {
    id?: string;
    url?: string;
    partition?: string;
    ownerAgent?: { sessionId: string; name: string } | null;
  }): BrowserTabInfo {
    const id = opts?.id || `hidden-tab-${this.nextId++}`;
    const existing = this.tabs.get(id);
    if (existing && !existing.wc.isDestroyed()) {
      return this.serializeTab(existing);
    }

    const partition = opts?.partition || `spacron-bot-ephemeral-${this.nextId}`;
    this.ensurePartitionConfigured(partition);
    const pageTheme = this.defaultPageTheme;
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      useContentSize: true,
      backgroundColor: pageTheme === 'dark' ? '#121212' : '#ffffff',
      webPreferences: {
        offscreen: true,
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    const initialUrl = opts?.url || 'about:blank';
    const tab: ManagedTab = {
      id,
      wc: win.webContents,
      view: null,
      hiddenWindow: win,
      hidden: true,
      partition,
      url: initialUrl,
      pendingUrl: initialUrl !== 'about:blank' ? initialUrl : null,
      title: 'Background Tab',
      isLoading: false,
      designMode: false,
      pageTheme,
      hasExplicitPageTheme: false,
      serverHintTheme: null,
      serverUsesColorSchemeHint: false,
      ownerAgent: opts?.ownerAgent ?? null,
      devToolsOpen: false,
    };
    this.tabs.set(id, tab);
    this.wireWebContents(tab);
    // Always load something, even `about:blank`: DevTools commands sent to a tab
    // that has never loaded a page do not return.
    void win.webContents.loadURL(initialUrl).catch(() => {});
    void this.applyEmulatedColorScheme(tab.wc, tab.pageTheme);

    return this.serializeTab(tab);
  }

  detachGuestTab(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    this.clearThemeReloadTimer(tab);
    if (tab.view) {
      return this.closeTab(tabId);
    }
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = this.firstVisibleTabId();
    }
    return true;
  }

  createTab(opts?: {
    id?: string;
    url?: string;
    partition?: string;
    projectId?: string;
    activate?: boolean;
    ownerAgent?: { sessionId: string; name: string } | null;
  }): BrowserTabInfo {
    const id = opts?.id || `tab-${this.nextId++}`;
    const existing = this.tabs.get(id);
    if (existing) {
      const currentLiveUrl = existing.wc.isDestroyed()
        ? existing.url
        : existing.wc.getURL() || existing.url;
      if (
        opts?.url &&
        opts.url !== 'about:blank' &&
        (!currentLiveUrl || currentLiveUrl === 'about:blank')
      ) {
        void this.navigate(id, opts.url);
      }
      if (opts?.activate !== false) this.selectTab(id);
      return this.serializeTab(existing);
    }

    const partition = opts?.partition || DEFAULT_PARTITION;
    const storagePartition = isRoutingPartition(partition) ? DEFAULT_PARTITION : partition;
    this.ensurePartitionConfigured(storagePartition);
    const view = new WebContentsView({
      webPreferences: {
        partition: storagePartition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });

    const initialUrl = opts?.url || 'about:blank';
    const tab: ManagedTab = {
      id,
      wc: view.webContents,
      view,
      partition,
      projectId: opts?.projectId,
      url: initialUrl,
      pendingUrl: initialUrl !== 'about:blank' ? initialUrl : null,
      title: 'New Tab',
      isLoading: false,
      designMode: false,
      pageTheme: this.defaultPageTheme,
      hasExplicitPageTheme: false,
      serverHintTheme: null,
      serverUsesColorSchemeHint: false,
      ownerAgent: opts?.ownerAgent ?? null,
      devToolsOpen: false,
    };
    this.tabs.set(id, tab);
    this.wireWebContents(tab);
    void this.applyEmulatedColorScheme(tab.wc, tab.pageTheme);

    if (opts?.url && opts.url !== 'about:blank') {
      void view.webContents.loadURL(opts.url).catch(() => {});
    }

    if (!isDedicatedPartition(partition) && (opts?.activate !== false || !this.activeTabId)) {
      this.selectTab(id);
    }

    this.emitTabUpdate(tab, 'browser:tab-created');
    return this.serializeTab(tab);
  }

  private async handleDesignPick(tab: ManagedTab, rawJson: string): Promise<void> {
    try {
      const info = JSON.parse(rawJson) as {
        selector: string;
        tag: string;
        text: string;
        html: string;
        styles: Record<string, string>;
        attributes: Record<string, string>;
        classes?: string[];
        ancestorPath?: string[];
        breadcrumbs: string[];
        page?: { url: string; title: string };
        rect: { x: number; y: number; width: number; height: number };
      };
      let screenshotDataUrl: string | undefined;
      try {
        // Give Chromium a paint tick after hiding the highlight box so the
        // element capture is clean.
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (!tab.wc.isDestroyed()) {
          const pad = 8;
          const r = info.rect;
          const full = await tab.wc.capturePage({
            x: Math.max(0, r.x - pad),
            y: Math.max(0, r.y - pad),
            width: Math.max(1, r.width + pad * 2),
            height: Math.max(1, r.height + pad * 2),
          });
          if (!full.isEmpty()) {
            screenshotDataUrl = full.toDataURL();
          }
        }
      } catch {
        // ignore screenshot failure
      }
      tab.designMode = false;
      void this.applyDesignMode(tab, false);
      this.emitToShell('browser:design-select', {
        tabId: tab.id,
        ...info,
        screenshotDataUrl,
      });
    } catch {
      // ignore malformed payload
    }
  }

  selectTab(tabId: string): BrowserTabInfo | null {
    const next = this.tabs.get(tabId);
    if (!next) return null;

    const changed = this.activeTabId !== tabId;
    if (this.activeTabId && changed) {
      const prev = this.tabs.get(this.activeTabId);
      if (prev?.view) this.detachView(prev.view);
    }

    this.activeTabId = tabId;
    this.syncActiveViewLayout();
    const info = this.serializeTab(next);
    if (changed) {
      this.emitToShell('browser:active-tab-changed', info);
    }
    return info;
  }

  closeTab(tabId: string, byAgent = false): boolean {
    this.sleepingPages.forget(tabId);
    const tab = this.tabs.get(tabId);
    if (!tab) {
      if (!byAgent || !this.sleepingTabs.some((sleeping) => sleeping.id === tabId)) return false;
      this.sleepingTabs = this.sleepingTabs.filter((sleeping) => sleeping.id !== tabId);
      this.emitToShell('browser:tab-closed', { tabId, byAgent });
      return true;
    }
    this.clearThemeReloadTimer(tab);
    if (tab.hiddenWindow) {
      if (!tab.hiddenWindow.isDestroyed()) {
        try {
          tab.hiddenWindow.destroy();
        } catch {
          // ignore
        }
      }
    } else if (tab.view) {
      this.detachView(tab.view);
      if (!tab.wc.isDestroyed()) {
        try {
          tab.wc.closeDevTools();
        } catch {
          // ignore
        }
        tab.wc.close();
      }
    }
    this.tabs.delete(tabId);

    if (this.activeTabId === tabId) {
      this.activeTabId = this.firstVisibleTabId();
      this.syncActiveViewLayout();
    }
    if (!tab.hidden) {
      this.emitToShell('browser:tab-closed', { tabId, ...(byAgent ? { byAgent } : {}) });
    }
    return true;
  }

  async navigate(tabId: string, url: string): Promise<BrowserTabInfo> {
    let tab = this.tabs.get(tabId);
    if (!tab) {
      this.createTab({ id: tabId, url, activate: true });
      tab = this.tabs.get(tabId)!;
    } else if (!tab.wc.isDestroyed()) {
      const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url}`;
      tab.url = normalized;
      tab.pendingUrl = normalized;
      try {
        await tab.wc.loadURL(normalized);
      } catch (err) {
        const code = (err as { code?: string; errno?: number } | null)?.code;
        if (code !== 'ERR_ABORTED') throw err;
      }
    }
    return this.serializeTab(tab);
  }

  goBack(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed() || !tab.wc.navigationHistory.canGoBack()) return false;
    tab.wc.navigationHistory.goBack();
    return true;
  }

  goForward(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed() || !tab.wc.navigationHistory.canGoForward()) return false;
    tab.wc.navigationHistory.goForward();
    return true;
  }

  reload(tabId: string, ignoreCache = false): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return;
    if (ignoreCache) tab.wc.reloadIgnoringCache();
    else tab.wc.reload();
  }

  stop(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return;
    tab.wc.stop();
  }

  setBounds(bounds: BrowserBounds): void {
    this.bounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    };
    this.syncActiveViewLayout();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncActiveViewLayout();
  }

  async freeze(): Promise<{ dataUrl: string | null }> {
    let dataUrl: string | null = null;
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (active && !active.wc.isDestroyed() && active.view && this.visible && !this.frozen) {
      try {
        const img = await active.wc.capturePage();
        dataUrl = img.toDataURL();
      } catch {
        // ignore capture error
      }
    }
    this.frozen = true;
    this.syncActiveViewLayout();
    return { dataUrl };
  }

  unfreeze(): void {
    this.frozen = false;
    this.syncActiveViewLayout();
  }

  setZoomFactor(tabId: string, factor: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return;
    tab.wc.setZoomFactor(Math.max(0.25, Math.min(3.0, factor)));
  }

  async setDefaultPageTheme(theme: PageTheme): Promise<void> {
    this.defaultPageTheme = theme;
    for (const tab of this.tabs.values()) {
      if (!tab.hasExplicitPageTheme) {
        void this.setPageTheme(tab.id, theme, false);
      }
    }
  }

  async setPageTheme(tabId: string, theme: PageTheme, markExplicit = true): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return;
    const prevTheme = tab.pageTheme;
    tab.pageTheme = theme;
    if (markExplicit) tab.hasExplicitPageTheme = true;
    // Reattaching the same guest can repeat the current preference. Preserve
    // any pending refresh while still reapplying Chromium's media override.
    if (prevTheme !== theme) {
      this.clearThemeReloadTimer(tab);
      tab.pendingThemeReload = undefined;
    }
    await this.applyEmulatedColorScheme(tab.wc, theme);
    if (prevTheme !== theme && tab.pageTheme === theme && !tab.hidden && !tab.wc.isDestroyed()) {
      this.scheduleThemeReload(tab);
    }
  }

  private scheduleThemeReload(tab: ManagedTab): void {
    this.clearThemeReloadTimer(tab);
    const theme = tab.pageTheme;
    tab.pendingThemeReload = theme;
    if (tab.isLoading) return;
    tab.themeReloadTimer = setTimeout(() => {
      tab.themeReloadTimer = undefined;
      tab.pendingThemeReload = undefined;
      if (tab.wc.isDestroyed() || tab.isLoading || tab.pageTheme !== theme || tab.hidden ||
          !/^https?:\/\//i.test(tab.wc.getURL())) return;
      // Sites can read matchMedia just once at startup without advertising
      // a server hint. Only bypass the cache for a stale server-rendered theme.
      if (tab.serverUsesColorSchemeHint && tab.serverHintTheme !== theme) tab.wc.reloadIgnoringCache();
      else tab.wc.reload();
    }, 160);
  }

  setDeviceEmulation(tabId: string, params: DeviceEmulationParams): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return;
    if (!params.enabled) {
      tab.wc.disableDeviceEmulation();
      return;
    }
    tab.wc.enableDeviceEmulation({
      screenPosition: params.mobile ? 'mobile' : 'desktop',
      screenSize: { width: params.width || 390, height: params.height || 844 },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: params.deviceScaleFactor ?? 2,
      viewSize: { width: params.width || 390, height: params.height || 844 },
      scale: 1,
    });
  }

  toggleDevTools(tabId: string, mode: 'bottom' | 'right' | 'detach' = 'detach'): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.wc.isDestroyed()) return false;
    const detached = tab.devToolsWindow;
    if (detached && !detached.isDestroyed() && tab.devToolsMinimized) {
      if (detached.isMinimized()) detached.restore();
      detached.show();
      detached.focus();
      return true;
    }
    if (tab.wc.isDevToolsOpened()) {
      tab.wc.closeDevTools();
      tab.devToolsOpen = false;
      return false;
    }
    const wc = tab.wc;
    if (mode === 'detach') {
      const title = 'Spacron Developer Tools';
      const toolsWindow = new BrowserWindow({
        parent: this.mainWindow,
        title,
        icon: this.getWindowIcon?.(),
        autoHideMenuBar: true,
        skipTaskbar: true,
        show: false,
        width: 1000,
        height: 720,
      });
      tab.devToolsWindow = toolsWindow;
      const setMinimized = (value: boolean) => {
        if (value === Boolean(tab.devToolsMinimized)) return;
        tab.devToolsMinimized = value;
        this.emitToShell('browser:devtools-minimized', { tabId, title: tab.title, minimized: value });
      };
      const dispose = () => {
        if (tab.devToolsWindow !== toolsWindow) return;
        tab.devToolsWindow = undefined;
        tab.devToolsOpen = false;
        setMinimized(false);
        wc.removeListener('devtools-closed', dispose);
        wc.removeListener('destroyed', dispose);
        toolsWindow.removeListener('closed', onWindowClosed);
        setImmediate(() => {
          if (!toolsWindow.isDestroyed()) toolsWindow.destroy();
        });
      };
      const onWindowClosed = () => {
        if (!wc.isDestroyed() && wc.isDevToolsOpened()) wc.closeDevTools();
        dispose();
      };
      wc.once('devtools-closed', dispose);
      wc.once('destroyed', dispose);
      toolsWindow.once('closed', onWindowClosed);
      toolsWindow.on('minimize', () => {
        toolsWindow.hide();
        setMinimized(true);
      });
      toolsWindow.on('restore', () => setMinimized(false));
      toolsWindow.on('page-title-updated', (event) => event.preventDefault());
      toolsWindow.webContents.once('did-finish-load', () => {
        if (!toolsWindow.isDestroyed()) {
          toolsWindow.setTitle(title);
          toolsWindow.show();
        }
      });
      wc.setDevToolsWebContents(toolsWindow.webContents);
      wc.openDevTools({ mode, title });
    } else {
      wc.openDevTools({ mode });
    }
    tab.devToolsOpen = true;
    return true;
  }

  async setDesignMode(tabId: string, enabled: boolean): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.designMode = enabled;
    await this.applyDesignMode(tab, enabled);
  }

  private async applyDesignMode(tab: ManagedTab, enabled: boolean): Promise<void> {
    if (tab.wc.isDestroyed()) return;
    try {
      await tab.wc.executeJavaScriptInIsolatedWorld(DESIGN_WORLD_ID, [
        { code: buildDesignModeScript(enabled) },
      ]);
    } catch {
      // page might still be navigating
    }
  }

  isAgentPaused(tabId: string): boolean {
    return Boolean(this.tabs.get(tabId)?.agentPaused);
  }

  getAgentControlEpoch(tabId: string): number {
    return this.tabs.get(tabId)?.agentControlEpoch ?? 0;
  }

  setAgentPaused(tabId: string, paused: boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab || paused === Boolean(tab.agentPaused) || (paused && !tab.ownerAgent)) return;
    tab.agentPaused = paused;
    tab.agentControlEpoch = (tab.agentControlEpoch ?? 0) + 1;
    this.setTabAgentControl(tabId, null);
  }

  setTabAgentControl(
    tabId: string,
    ownerAgent: { sessionId: string; name: string } | null,
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab || (tab.agentPaused && ownerAgent)) return;
    tab.ownerAgent = ownerAgent;
    if (!tab.hidden) {
      this.emitToShell('browser:agent-control', { tabId, ownerAgent, agentPaused: Boolean(tab.agentPaused) });
      this.emitTabUpdate(tab);
    }
  }

  async captureScreenshot(opts?: {
    tabId?: string;
    rect?: { x: number; y: number; width: number; height: number };
  }): Promise<{ pngBase64: string; width: number; height: number }> {
    const targetId = opts?.tabId || this.activeTabId;
    const tab = targetId ? this.tabs.get(targetId) : null;

    let img: Electron.NativeImage;
    if (tab && !tab.wc.isDestroyed() && (!tab.view || (this.visible && !this.frozen))) {
      img = await tab.wc.capturePage(opts?.rect, { stayHidden: true });
    } else if (opts?.tabId) {
      throw new Error('The requested Preview tab is unavailable for capture.');
    } else if (!this.mainWindow.isDestroyed()) {
      img = opts?.rect
        ? await this.mainWindow.webContents.capturePage(opts.rect)
        : await this.mainWindow.webContents.capturePage();
    } else {
      img = nativeImage.createEmpty();
    }

    const size = img.getSize();
    return {
      pngBase64: img.toPNG().toString('base64'),
      width: size.width,
      height: size.height,
    };
  }

  async clearBrowsingData(partition = DEFAULT_PARTITION): Promise<void> {
    const sess = session.fromPartition(partition);
    await Promise.all([sess.clearStorageData(), sess.clearCache()]);
  }

  private detachView(view: WebContentsView): void {
    try {
      if (!this.mainWindow.isDestroyed()) {
        this.mainWindow.contentView.removeChildView(view);
      }
    } catch {
      // already detached
    }
  }

  private syncActiveViewLayout(): void {
    if (this.mainWindow.isDestroyed()) return;
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;

    for (const tab of this.tabs.values()) {
      if (tab !== active && tab.view) {
        this.detachView(tab.view);
      }
    }

    if (!active || !active.view) return;

    const shouldShow =
      this.visible && !this.frozen && this.bounds.width > 0 && this.bounds.height > 0;
    if (!shouldShow) {
      this.detachView(active.view);
      return;
    }

    try {
      const children = this.mainWindow.contentView.children;
      if (!children.includes(active.view)) {
        this.mainWindow.contentView.addChildView(active.view);
      }
      active.view.setBounds(this.bounds);
    } catch {
      // window closing
    }
  }

  destroyAll(): void {
    app.off('web-contents-created', this.onWebContentsCreated);
    this.pendingMainFrameHints.clear();
    for (const tabId of Array.from(this.tabs.keys())) {
      this.closeTab(tabId);
    }
  }
}
