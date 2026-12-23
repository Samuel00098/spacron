import { chatOnScreen } from './chatOnScreen';
import { writable, get } from '$lib/stores/storeCompat';
import { arenaOpen } from './arenaOpen';
import { showToast } from './notification';
import { browserDefaultPort, browserOpenLinksIn, browserOpenLinksInBackground, browserPreferredHost } from './settings';
import { isElectronRuntime } from '$lib/platform/bridge';

export const targetPort = writable<number>(get(browserDefaultPort));
export const proxyPort = writable<number | null>(null);
export const proxyStarted = writable<boolean>(false);
export const isConnecting = writable<boolean>(false);
export const preferredLocalHost = writable<string>('localhost');
export const localDevProxyPorts = writable<Record<string, number>>({});
export type PreviewTab = {
  id: string;
  title: string;
  /** Currently displayed page — drives the address bar, title and history. */
  url: string;
  /**
   * URL committed to the iframe's `src`. Decoupled from `url` on purpose: it only
   * changes when we deliberately (re)load the iframe (typed nav, Back/Forward,
   * refresh). In-iframe navigations (a link click, a site's own search box, a
   * local-dev route change) update `url`/history via commitInternalNavigation but
   * leave `loadUrl` untouched, so the page the user already moved to isn't
   * reloaded — and Back returns to it instead of skipping to the last typed URL.
   * Optional for back-compat with persisted tabs; callers fall back to `url`.
   */
  loadUrl?: string;
  history: string[];
  historyIndex: number;
  /** Optional isolated Electron browser session partition (e.g. for visible bot runs). */
  partition?: string;
  /** The chat whose agent opened this page. Other chats do not list it. */
  ownerChatId?: string;
  /** An agent has worked in this page, so it stays loaded while out of sight. This run only. */
  agentLive?: boolean;
  mediaPlaybackState?: {
    currentTime: number;
    paused: boolean;
  };
};

export const BLANK_PREVIEW_URL = 'about:blank';
export const YOUTUBE_PREVIEW_URL = 'about:spacron-youtube';

/** Hide Preview's internal home/root marker from the user-facing address field. */
export function previewAddressBarValue(url: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed === '/' || trimmed.toLowerCase() === BLANK_PREVIEW_URL) return '';

  // A browser URL commonly represents its home page as `https://host/`. The
  // slash is only the URL's root marker, so omit it while retaining any query
  // string or hash the page may use.
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '/') {
      return `${parsed.origin}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Relative paths and unfinished user input are displayed unchanged.
  }

  return url;
}

const currentUrlStore = writable<string>('/');

function createTabId() {
  return `preview-tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function localDevProxyKey(host: string, port: number) {
  return `${host.trim().toLowerCase()}:${port}`;
}

/**
 * Recognize a `/local-file?path=…` preview URL (an HTML file served straight
 * off disk through the background proxy). Returns the decoded file path and
 * the raw query string so callers can rebuild the URL against the *current*
 * proxy port — the port embedded in a persisted tab goes stale across app
 * restarts because the proxy binds a fresh ephemeral port each launch.
 */
export function parseLocalFilePreviewUrl(
  url: string
): { filePath: string; search: string } | null {
  try {
    const parsed = new URL(url);
    const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (!isLocalHost || parsed.pathname !== '/local-file') return null;
    const filePath = parsed.searchParams.get('path');
    if (!filePath) return null;
    return { filePath, search: parsed.search };
  } catch {
    return null;
  }
}

function derivePreviewTabTitle(url: string) {
  const trimmed = url.trim();
  if (trimmed === YOUTUBE_PREVIEW_URL) return 'YouTube';
  if (!trimmed || trimmed === '/' || trimmed === 'about:blank') {
    return 'New Tab';
  }

  // Local file previews: show the file name, not "Local:54321/local-file".
  const localFile = parseLocalFilePreviewUrl(trimmed);
  if (localFile) {
    const name = localFile.filePath.split(/[\\/]/).pop();
    return name || 'Local file';
  }

  const localPreview = parseLocalPreviewUrl(trimmed);
  if (localPreview) {
    const normalizedPath = localPreview.path === '/' ? '' : localPreview.path;
    return `Local:${localPreview.port}${normalizedPath}`;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./i, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${host}${path}`;
  } catch {
    return trimmed.length > 32 ? `${trimmed.slice(0, 29)}...` : trimmed;
  }
}

function createPreviewTab(url = '/', partition?: string): PreviewTab {
  return {
    id: createTabId(),
    title: derivePreviewTabTitle(url),
    url,
    loadUrl: url,
    history: [url],
    historyIndex: 0,
    ...(partition ? { partition } : {}),
  };
}

export const previewTabs = writable<PreviewTab[]>([createPreviewTab('/')]);
export const activePreviewTabId = writable<string>(get(previewTabs)[0].id);

function getActiveTabId() {
  return get(activePreviewTabId);
}

function setCurrentUrlStore(url: string) {
  currentUrlStore.set(url);
}

function replaceActiveTab(mutator: (tab: PreviewTab) => PreviewTab) {
  const activeId = getActiveTabId();
  previewTabs.update((tabs) => tabs.map((tab) => (tab.id === activeId ? mutator(tab) : tab)));
}

function syncCurrentUrlFromActiveTab() {
  const activeId = getActiveTabId();
  const activeTab = get(previewTabs).find((tab) => tab.id === activeId);
  setCurrentUrlStore(activeTab?.url || '/');
}

export const currentUrl = {
  subscribe: currentUrlStore.subscribe,
  set(url: string) {
    setCurrentUrlStore(url);
    replaceActiveTab((tab) => ({
      ...tab,
      url,
      loadUrl: url,
      title: derivePreviewTabTitle(url),
    }));
  },
  update(updater: (value: string) => string) {
    currentUrl.set(updater(get(currentUrlStore)));
  }
};

/**
 * Push a navigation onto the active tab's history. When `load` is true the
 * iframe is (re)loaded by also advancing `loadUrl`; when false the entry is
 * recorded but the iframe is left alone (the page already navigated itself).
 */
function commitNavigation(url: string, load: boolean, tabId = getActiveTabId()) {
  if (tabId === getActiveTabId()) setCurrentUrlStore(url);
  previewTabs.update((tabs) => tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const loadPatch = load ? { loadUrl: url } : {};
    if (tab.history[tab.historyIndex] === url) {
      return {
        ...tab,
        url,
        ...loadPatch,
        title: derivePreviewTabTitle(url),
      };
    }
    const history = tab.history.slice(0, tab.historyIndex + 1);
    history.push(url);
    return {
      ...tab,
      url,
      ...loadPatch,
      title: derivePreviewTabTitle(url),
      history,
      historyIndex: history.length - 1,
    };
  }));
}

/** Explicit navigation (typed URL, link we drive) — records history and loads. */
export function navigatePreviewTab(url: string) {
  commitNavigation(url, true);
}

/**
 * Record a navigation the iframe performed itself (link click, a site's own
 * search box, a local-dev route change) without reloading it. This is what lets
 * Back return to the page the user was actually on rather than skipping to the
 * last URL we explicitly loaded.
 */
export function commitInternalNavigation(url: string, tabId = getActiveTabId()) {
  commitNavigation(url, false, tabId);
}

/**
 * Replace the active tab's *current* history entry in place — no new entry, no
 * reload. Used when a load we drove (typed URL, Back/Forward, refresh) lands on a
 * different final URL than requested because the server issued a redirect: we
 * rewrite the entry to the final URL instead of pushing a duplicate, matching how
 * real browsers collapse a redirect's source out of session history. `loadUrl` is
 * deliberately left untouched so this doesn't retrigger an iframe reload.
 */
export function replaceCurrentNavigation(url: string, tabId = getActiveTabId()) {
  if (tabId === getActiveTabId()) setCurrentUrlStore(url);
  previewTabs.update((tabs) => tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    if (tab.history[tab.historyIndex] === url) {
      return { ...tab, url, title: derivePreviewTabTitle(url) };
    }
    const history = tab.history.slice();
    history[tab.historyIndex] = url;
    return {
      ...tab,
      url,
      title: derivePreviewTabTitle(url),
      history,
    };
  }));
}

export function goBackPreviewTab() {
  let nextUrl: string | null = null;
  replaceActiveTab((tab) => {
    if (tab.historyIndex <= 0) return tab;
    const nextHistoryIndex = tab.historyIndex - 1;
    nextUrl = tab.history[nextHistoryIndex];
    return {
      ...tab,
      url: nextUrl,
      loadUrl: nextUrl,
      title: derivePreviewTabTitle(nextUrl),
      historyIndex: nextHistoryIndex,
    };
  });
  if (nextUrl) {
    setCurrentUrlStore(nextUrl);
  }
}

export function goForwardPreviewTab() {
  let nextUrl: string | null = null;
  replaceActiveTab((tab) => {
    if (tab.historyIndex >= tab.history.length - 1) return tab;
    const nextHistoryIndex = tab.historyIndex + 1;
    nextUrl = tab.history[nextHistoryIndex];
    return {
      ...tab,
      url: nextUrl,
      loadUrl: nextUrl,
      title: derivePreviewTabTitle(nextUrl),
      historyIndex: nextHistoryIndex,
    };
  });
  if (nextUrl) {
    setCurrentUrlStore(nextUrl);
  }
}

export function createPreviewBrowserTab(url = '/', partition?: string) {
  const nextTab = createPreviewTab(url, partition);
  previewTabs.update((tabs) => [...tabs, nextTab]);
  activePreviewTabId.set(nextTab.id);
  setCurrentUrlStore(url);
  return nextTab.id;
}

/** Add a page without showing it or moving the active tab. */
export function addPreviewTabBehind(url: string, options: { id?: string; partition?: string } = {}): string {
  const tab = createPreviewTab(url, options.partition);
  if (options.id) tab.id = options.id;
  if (!get(previewTabs).some((item) => item.id === tab.id)) previewTabs.update((tabs) => [...tabs, tab]);
  return tab.id;
}

export function markAgentPreviewTab(tabId: string, ownerChatId?: string) {
  previewTabs.update((tabs) => tabs.map((tab) => tab.id === tabId
    ? { ...tab, agentLive: true, ...(ownerChatId ? { ownerChatId } : {}) }
    : tab));
}

/** Whether an agent in a chat other than the one on screen opened this page. */
export function isOtherChatsPreviewTab(tab: PreviewTab, chatId = get(chatOnScreen)?.chatId): boolean {
  return Boolean(tab.ownerChatId && tab.ownerChatId !== chatId);
}

/** Leave another chat's page for one that may be seen here. */
export function leaveOtherChatsPreviewTab() {
  const tabs = get(previewTabs);
  const active = tabs.find((tab) => tab.id === getActiveTabId());
  if (!active || !isOtherChatsPreviewTab(active)) return;
  const own = tabs.filter((tab) => !isOtherChatsPreviewTab(tab)).at(-1);
  if (own) selectPreviewBrowserTab(own.id);
  else createPreviewBrowserTab('/');
}

export function createBlankPreviewBrowserTab() {
  return createPreviewBrowserTab(BLANK_PREVIEW_URL);
}

export function selectPreviewBrowserTab(tabId: string) {
  const tab = get(previewTabs).find((item) => item.id === tabId);
  if (!tab) return;
  activePreviewTabId.set(tabId);
  setCurrentUrlStore(tab.url);
}

export function closePreviewBrowserTab(tabId: string) {
  const tabs = get(previewTabs);
  if (tabs.length <= 1) {
    previewTabs.set([createPreviewTab('/')]);
    const onlyTab = get(previewTabs)[0];
    activePreviewTabId.set(onlyTab.id);
    setCurrentUrlStore(onlyTab.url);
    return;
  }

  const closingIndex = tabs.findIndex((tab) => tab.id === tabId);
  if (closingIndex === -1) return;
  const remaining = tabs.filter((tab) => tab.id !== tabId);
  previewTabs.set(remaining);

  if (getActiveTabId() === tabId) {
    const fallbackIndex = Math.max(0, closingIndex - 1);
    const fallbackTab = remaining[fallbackIndex] || remaining[0];
    activePreviewTabId.set(fallbackTab.id);
    setCurrentUrlStore(fallbackTab.url);
    leaveOtherChatsPreviewTab();
  }
}

function isAllowedTabUrl(url: string): boolean {
  if (!url) return false;
  if (url === BLANK_PREVIEW_URL) return true;
  if (url.startsWith('/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function restorePreviewTabsState(tabs: PreviewTab[] | null | undefined, activeTabId?: string | null) {
  if (!tabs?.length) {
    const defaultTab = createPreviewTab('/');
    previewTabs.set([defaultTab]);
    activePreviewTabId.set(defaultTab.id);
    setCurrentUrlStore(defaultTab.url);
    return;
  }

  const safeTabs = tabs.filter((tab) => isAllowedTabUrl(tab.url));
  if (!safeTabs.length) {
    const defaultTab = createPreviewTab('/');
    previewTabs.set([defaultTab]);
    activePreviewTabId.set(defaultTab.id);
    setCurrentUrlStore(defaultTab.url);
    return;
  }

  previewTabs.set(
    safeTabs.map((tab) => ({
      ...tab,
      agentLive: undefined,
      title: derivePreviewTabTitle(tab.url),
      // Load the displayed page fresh on restore (ignore any stale loadUrl).
      loadUrl: tab.url,
      history: tab.history?.length ? tab.history : [tab.url],
      historyIndex: Math.min(
        Math.max(tab.historyIndex ?? 0, 0),
        (tab.history?.length ? tab.history.length : 1) - 1
      ),
    }))
  );

  const resolvedActiveId = safeTabs.some((tab) => tab.id === activeTabId) ? activeTabId! : safeTabs[0].id;
  activePreviewTabId.set(resolvedActiveId);
  syncCurrentUrlFromActiveTab();
}

export function resetPreviewTabsState() {
  const defaultTab = createPreviewTab('/');
  previewTabs.set([defaultTab]);
  activePreviewTabId.set(defaultTab.id);
  setCurrentUrlStore(defaultTab.url);
}

export function parseLocalPreviewUrl(url: string): { host: string; port: number; path: string } | null {
  try {
    const parsed = new URL(url);
    const isLocalHost =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '0.0.0.0';

    if (!isLocalHost || !parsed.port) {
      return null;
    }

    const port = Number(parsed.port);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      return null;
    }

    return {
      host: parsed.hostname,
      port,
      path: `${parsed.pathname}${parsed.search}${parsed.hash}` || '/',
    };
  } catch {
    return null;
  }
}

export async function ensureProxyRunning(): Promise<number | null> {
  const currentPort = get(proxyPort);
  if (currentPort) return currentPort;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const port = await invoke<number>('preview_start_proxy');
    proxyPort.set(port);
    return port;
  } catch (err) {
    console.error('Failed to ensure proxy is running:', err);
    return null;
  }
}

export async function ensureLocalDevProxy(port: number, host = 'localhost'): Promise<number | null> {
  // With a remote workspace active, "localhost" means the box: dev servers run
  // there, next to the code. Forward the box's port to a local one first
  // (`remote_tunnel_forward`), then proxy that like any local dev server.
  const { remoteTarget } = await import('./remoteWorkspace');
  const remote = get(remoteTarget);
  const onBox = Boolean(remote) && ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(host);
  const key = onBox ? `remote:${remote!.url}:${localDevProxyKey(host, port)}` : localDevProxyKey(host, port);
  const existing = get(localDevProxyPorts)[key];
  if (existing) return existing;

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    let targetPort = port;
    let targetHost = host;
    if (onBox) {
      targetPort = await invoke<number>('remote_tunnel_forward', { url: remote!.url, token: remote!.token, remotePort: port });
      targetHost = '127.0.0.1';
    }
    const proxy = await invoke<number>('preview_start_local_proxy', { port: targetPort, host: targetHost });
    localDevProxyPorts.update((ports) => ({ ...ports, [key]: proxy }));
    return proxy;
  } catch (err) {
    console.error('Failed to ensure local dev proxy is running:', err);
    return null;
  }
}

export async function loadProxyState() {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const activeProxyPort = await invoke<number | null>('preview_get_proxy_port');
    if (!isElectronRuntime()) {
      targetPort.set(await invoke<number>('preview_get_target_port'));
    }
    if (activeProxyPort) {
      proxyPort.set(activeProxyPort);
    } else {
      proxyPort.set(null);
    }
  } catch (err) {
    console.error('Failed to load proxy state:', err);
  }
}

export async function startProxy() {
  if (get(proxyStarted)) return;
  if (get(isConnecting)) return;
  isConnecting.set(true);
  try {
    const port = await ensureProxyRunning();
    if (port) {
      proxyStarted.set(true);
      showToast(`Dev server connection started`, 'success');
    }
  } catch (err: any) {
    console.error('Failed to start dev connection:', err);
    showToast(`Failed to start dev connection: ${err?.message || err}`, 'error');
  } finally {
    isConnecting.set(false);
  }
}

export async function stopProxy() {
  // We do not stop the background proxy server, so that external websites still work.
  // We just mark the dev server connection as stopped/inactive.
  proxyStarted.set(false);
  showToast('Dev server connection stopped', 'info');
}

export async function setTargetPort(port: number, options?: { silent?: boolean }) {
  if (get(targetPort) === port) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_set_target_port', { port });
    targetPort.set(port);
    if (!options?.silent) {
      showToast(`Target dev port updated to ${port}`, 'info');
    }
  } catch (err: any) {
    console.error('Failed to set target port:', err);
    showToast(`Failed to update target port: ${err?.message || err}`, 'error');
  }
}

export async function setPreferredLocalHost(host: string | null) {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    host ??= get(browserPreferredHost);
    await invoke('preview_set_preferred_local_host', { host });
    preferredLocalHost.set(host);
  } catch (err) {
    console.error('Failed to set preferred local host:', err);
  }
}

export async function clearPreviewData(): Promise<boolean> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_clear_browsing_data');
    showToast('Preview cookies & cache cleared', 'success');
    return true;
  } catch (err: any) {
    console.error('Failed to clear preview cookies & cache:', err);
    showToast(`Failed to clear cookies & cache: ${err?.message || err}`, 'error');
    return false;
  }
}

export async function clearProxyTarget() {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_clear_proxy_target');
  } catch (err) {
    console.error('Failed to clear proxy target:', err);
  }
}

/**
 * Show a URL without replacing a page that is already open: it gets a new tab,
 * unless the active tab is empty or already on that URL.
 */
function openInPreviewTab(url: string) {
  const activeUrl = get(previewTabs).find((tab) => tab.id === getActiveTabId())?.url;
  if (activeUrl === '/' || activeUrl === BLANK_PREVIEW_URL || activeUrl === url) {
    navigatePreviewTab(url);
  } else {
    createPreviewBrowserTab(url);
  }
}

/**
 * Route a clicked web link using the saved browser preferences.
 */
export async function openUrlInPreviewPanel(
  url: string,
  options: { inApp?: boolean; newTab?: boolean; partition?: string; snapToSidebar?: boolean; background?: boolean } = {},
): Promise<void> {
  if (get(arenaOpen) || options.partition?.startsWith('spacron-arena-')) return;
  url = url.trim();
  const isBlankAllowed = Boolean(options.inApp && url === BLANK_PREVIEW_URL);
  if (!isBlankAllowed && !/^https?:\/\//i.test(url)) return;
  const { useLayoutStore } = await import('./zustand/layout');
  // A background open adds the tab without touching what is on screen.
  const fromSettings = !options.background && useLayoutStore.getState().settingsOpen;
  if (fromSettings) useLayoutStore.getState().dismissSettingsForBrowser();
  if (!isElectronRuntime() && !options.inApp && !options.background && get(browserOpenLinksIn) === 'external') {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_open_in_browser', { url });
    return;
  }
  // Electron's blank guest attaches directly, including while the local proxy is starting.
  if (!isBlankAllowed || !isElectronRuntime()) await ensureProxyRunning();
  if (get(arenaOpen)) return;
  if (options.background || (!options.inApp && !fromSettings && get(browserOpenLinksInBackground))) {
    const tab = createPreviewTab(url, options.partition);
    previewTabs.update((tabs) => [...tabs, tab]);
    return;
  }
  if (options.newTab || options.partition) {
    const [start, ...others] = get(previewTabs);
    createPreviewBrowserTab(url, options.partition);
    // The Browser opened just for this tab: drop the empty tab it starts with.
    if (options.snapToSidebar && options.partition && !others.length && !start.partition
      && start.history.length === 1 && start.url === '/' && !useLayoutStore.getState().previewVisible) {
      closePreviewBrowserTab(start.id);
    }
  } else {
    openInPreviewTab(url);
  }
  // A closed Preview opens at the side, so a link never takes the stage from
  // what you were doing. One already on the stage stays where you put it,
  // unless an agent explicitly asks to snap it into the right sidebar.
  const layout = useLayoutStore.getState();
  if (options.snapToSidebar || !layout.previewVisible) layout.setPreviewDocked(true);
  useLayoutStore.getState().revealPreview();
  if (fromSettings && typeof window !== 'undefined') {
    // Let Settings release its focus trap and Preview mount before focusing the address bar.
    window.requestAnimationFrame(() => {
      if (useLayoutStore.getState().settingsOpen) return;
      Array.from(document.querySelectorAll<HTMLInputElement>('.preview-panel .address-input'))
        .find((input) => input.getClientRects().length && getComputedStyle(input).visibility === 'visible')
        ?.focus({ preventScroll: true });
    });
  }
}

export async function revealPreviewInSidebar(tabId?: string): Promise<void> {
  const { useLayoutStore } = await import('./zustand/layout');
  if (get(arenaOpen)) return;
  if (tabId) selectPreviewBrowserTab(tabId);
  const layout = useLayoutStore.getState();
  if (layout.settingsOpen) layout.dismissSettingsForBrowser();
  if (!layout.previewVisible || !layout.previewDocked) {
    layout.setPreviewDocked(true);
  }
  useLayoutStore.getState().revealPreview();
}

/**
 * Update the project root path in the proxy so the `/local-file` route can
 * serve files from the correct directory.  Call this whenever the active
 * project changes.
 */
export async function setPreviewProjectRoot(rootPath: string | null) {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_set_project_root', { path: rootPath });
  } catch (err) {
    console.error('Failed to set preview project root:', err);
  }
}

/**
 * Show in the preview panel a local file served through the proxy's
 * `/local-file` route.  Ensures the background proxy is running first so the
 * iframe `src` resolves immediately.
 *
 * Returns the full URL the preview was navigated to, or `null` on failure.
 */
export async function previewLocalFile(filePath: string): Promise<string | null> {
  try {
    if (get(arenaOpen)) return null;
    const port = await ensureProxyRunning();
    if (get(arenaOpen)) return null;
    let url: string | null = null;
    if (port) {
      const encoded = encodeURIComponent(filePath);
      url = `http://127.0.0.1:${port}/local-file?path=${encoded}`;
      // Opening an HTML file again returns to its tab instead of adding another.
      const existing = get(previewTabs).find((tab) => tab.url === url);
      if (existing) selectPreviewBrowserTab(existing.id);
      openInPreviewTab(url);
    } else {
      // Proxy unavailable — show a blank page so the panel appears
      openInPreviewTab(BLANK_PREVIEW_URL);
    }
    // Always reveal the preview panel so it appears on screen, even when
    // the proxy isn't available (browser mode, Tauri not loaded).
    const { useLayoutStore } = await import('./zustand/layout');
    useLayoutStore.getState().revealPreview();
    return url;
  } catch (err: any) {
    console.error('Failed to preview local file:', err);
    showToast(`Failed to preview file: ${err?.message || err}`, 'error');
    return null;
  }
}
