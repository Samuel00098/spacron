import { createElement, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { getElectronBridge, type SitePermissionRequest, type SpacronBrowserTabInfo } from '$lib/platform/bridge';
import type { SelectedElementInfo } from '$lib/services/element-prompt';
import { sharedPartition as DEFAULT_PARTITION, storagePartition } from '$lib/stores/browserProfiles';
import { isBotPartition } from '$lib/stores/botBrowser';
import { pushConsoleLog } from '$lib/stores/previewConsole';
import { useStore } from '$lib/react/useStore';
import { get } from '$lib/stores/storeCompat';
import { resolveBrowserSearchEngine } from '$lib/services/browser-search';
import { browserSearchEngine, showAgentBrowserCursor } from '$lib/stores/settings';
import { AgentBrowserCursor } from './AgentBrowserCursor';
import { SitePermissionPrompt } from './SitePermissionPrompt';
import { pagesToLoad, wakeAddress } from './browserSleep';

const agentActivityLabels = {
  thinking: 'Thinking…',
  scrolling: 'Scrolling…',
  typing: 'Typing…',
  clicking: 'Clicking…',
  waiting: 'Waiting for page…',
} as const;

type AgentActivity = keyof typeof agentActivityLabels;

interface AgentTabStatus {
  owner: SpacronBrowserTabInfo['ownerAgent'];
  paused: boolean;
  loading: boolean;
  activity?: AgentActivity;
}

export interface ElectronBrowserTabInput {
  id: string;
  url: string;
  title?: string;
  navNonce?: number;
  partition?: string;
  /** When an agent last asked for this page. */
  agentAskedAt?: number;
}

export interface BrowserTabNav {
  canGoBack: boolean;
  canGoForward: boolean;
  title?: string;
  favicon?: string;
  /** Address the favicon belongs to. */
  url?: string;
}

function tabNav(info: SpacronBrowserTabInfo): BrowserTabNav {
  return {
    canGoBack: Boolean(info.canGoBack),
    canGoForward: Boolean(info.canGoForward),
    title: info.title?.trim(),
    favicon: info.favicon,
    url: info.url,
  };
}

export interface ElectronBrowserHostProps {
  tabs: ElectronBrowserTabInput[];
  activeTabId: string | null;
  inspectMode: boolean;
  pageTheme: 'light' | 'dark';
  overlayBlocked?: boolean;
  deviceMode: boolean;
  viewportSize: { width: number; height: number };
  zoomFactor?: number;
  partition?: string;
  /** Project whose tabs these are, so a paired phone can show only that project's browser. */
  projectId?: string;
  openProjects?: readonly string[];
  switchingProject?: boolean;
  /** Isolates project Browser tabs from global Bot Browser tabs when both hosts are mounted. */
  scope?: 'project' | 'bot';
  onTabNavigated?: (tabId: string, url: string, title?: string) => void;
  onTabLoadingChange?: (
    tabId: string,
    isLoading: boolean,
    nav: BrowserTabNav,
  ) => void;
  onTabLoadError?: (
    tabId: string,
    error: { errorCode: number; errorDescription: string; url: string },
  ) => void;
  onNewTabRequested?: (url: string, partition?: string, agentName?: string) => void;
  onDesignSelect?: (info: SelectedElementInfo, screenshotDataUrl: string | null) => void;
  onDesignCancel?: () => void;
}

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  partition: string;
  getWebContentsId(): number;
  getURL(): string;
  isLoading?(): boolean;
  loadURL(url: string): Promise<void>;
  isCurrentlyAudible?(): boolean;
}

/** Where a page was when it went to sleep, and the address it had been given by then. */
interface SleptPage {
  command: string;
  navNonce: number;
  at: string;
}

interface WebviewTabProps {
  tab: ElectronBrowserTabInput;
  isActive: boolean;
  allowActivate: boolean;
  partition: string;
  projectId?: string;
  inspectMode: boolean;
  deviceMode: boolean;
  viewportSize: { width: number; height: number };
  zoomFactor: number;
  pageTheme: 'light' | 'dark';
  lastReportedUrlRef: MutableRefObject<Map<string, string>>;
  sleptPagesRef: MutableRefObject<Map<string, SleptPage>>;
  onWebviewUnsupported?: () => void;
}

function ElectronWebviewTab({
  tab,
  isActive,
  allowActivate,
  partition,
  projectId,
  inspectMode,
  deviceMode,
  viewportSize,
  zoomFactor,
  pageTheme,
  lastReportedUrlRef,
  sleptPagesRef,
  onWebviewUnsupported,
}: WebviewTabProps) {
  // Fixed at mount: during a project switch the old tabs outlive the active project id.
  const projectIdRef = useRef(projectId);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  // A parked sidebar inherits the next thread's dimensions. Remember each
  // page's own viewport so Chromium needn't reflow it while it's off screen.
  useLayoutEffect(() => {
    const page = webviewRef.current;
    if (!page || !isActive || !page.closest('.right-sidebar-preview, .bot-browser-dock')) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height || page.closest('.is-parked, .bot-browser-dock.is-hidden')) return;
      page.style.setProperty('--last-page-width', `${width}px`);
      page.style.setProperty('--last-page-height', `${height}px`);
    });
    observer.observe(page);
    return () => observer.disconnect();
  }, [isActive]);
  const [firstCommand] = useState(() => ({ url: tab.url?.trim() || 'about:blank', navNonce: tab.navNonce ?? 0 }));
  const lastCommandRef = useRef<{ url: string; navNonce: number }>(firstCommand);
  // A page waking up goes back to where it was, unless it was sent somewhere else meanwhile.
  const [{ initialUrl, src }] = useState(() => {
    const slept = sleptPagesRef.current.get(tab.id);
    return slept && slept.command === firstCommand.url && slept.navNonce === firstCommand.navNonce
      ? { initialUrl: slept.at, src: getElectronBridge()?.browser.prepareSleep ? wakeAddress(tab.id, slept.at) : slept.at }
      : { initialUrl: firstCommand.url, src: firstCommand.url };
  });
  const attachedWcIdRef = useRef<number | null>(null);
  const [registeredWcId, setRegisteredWcId] = useState<number | null>(null);
  const pageThemeRef = useRef(pageTheme);
  pageThemeRef.current = pageTheme;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const allowActivateRef = useRef(allowActivate);
  allowActivateRef.current = allowActivate;
  const inspectModeRef = useRef(inspectMode);
  inspectModeRef.current = inspectMode;
  const onWebviewUnsupportedRef = useRef(onWebviewUnsupported);
  onWebviewUnsupportedRef.current = onWebviewUnsupported;

  // Register this <webview>'s real Chromium WebContents with BrowserManager on did-attach / dom-ready.
  useEffect(() => {
    const wv = webviewRef.current;
    const bridge = getElectronBridge();
    if (!wv || !bridge) return;

    const attachIfReady = () => {
      if (typeof wv.getWebContentsId !== 'function') return;
      try {
        const wcId = wv.getWebContentsId();
        if (!wcId) return;
        if (attachedWcIdRef.current === wcId) {
          void bridge.browser.setPageTheme?.(tab.id, pageThemeRef.current).catch(() => {});
          return;
        }
        attachedWcIdRef.current = wcId;
        const command = lastCommandRef.current;
        const desiredUrl = command === firstCommand ? initialUrl : command.url;
        void bridge.browser
          .attachTab(tab.id, wcId, {
            url: desiredUrl,
            partition,
            projectId: projectIdRef.current,
            activate: allowActivateRef.current && isActiveRef.current,
            pageTheme: pageThemeRef.current,
          })
          .then((info) => {
            if (attachedWcIdRef.current !== wcId) return;
            if (info) setRegisteredWcId(wcId);
            void bridge.browser.setPageTheme?.(tab.id, pageThemeRef.current).catch(() => {});
            // Chromium can still report about:blank while the initial src is loading.
            if (
              command === lastCommandRef.current &&
              info && !info.isLoading &&
              desiredUrl &&
              desiredUrl !== 'about:blank' &&
              (!info.url || info.url === 'about:blank')
            ) {
              // The attach reply is a snapshot. The guest may have started or
              // completed a redirect while the reply travelled back over IPC.
              try {
                const liveUrl = wv.getURL?.();
                if (!wv.isLoading?.() && (!liveUrl || liveUrl === 'about:blank')) {
                  void bridge.browser.navigate(tab.id, desiredUrl).catch(() => {});
                }
              } catch {
                // Guest is no longer available. Never replay a speculative load.
              }
            }
            if (isActiveRef.current && inspectModeRef.current) {
              void bridge.browser.setDesignMode(tab.id, true);
            }
          })
          .catch(() => {
            // Reset so a subsequent dom-ready can retry if the main process IPC failed.
            attachedWcIdRef.current = null;
          });
      } catch {
        // webview not yet attached to guest WebContents
      }
    };

    wv.addEventListener('did-attach', attachIfReady);
    wv.addEventListener('dom-ready', attachIfReady);
    const checkWebviewSupport = () => {
      if (typeof wv.getWebContentsId !== 'function') onWebviewUnsupportedRef.current?.();
    };
    // A renderer mounted early can see the element before Electron upgrades it.
    if (document.readyState === 'complete') checkWebviewSupport();
    else window.addEventListener('load', checkWebviewSupport, { once: true });
    // In case did-attach/dom-ready already fired before effect ran:
    attachIfReady();

    return () => {
      window.removeEventListener('load', checkWebviewSupport);
      wv.removeEventListener('did-attach', attachIfReady);
      wv.removeEventListener('dom-ready', attachIfReady);
      attachedWcIdRef.current = null;
      const at = lastReportedUrlRef.current.get(tab.id);
      if (at && at !== 'about:blank') {
        sleptPagesRef.current.set(tab.id, { command: lastCommandRef.current.url, navNonce: lastCommandRef.current.navNonce, at });
      }
      void bridge.browser.detachTab(tab.id).catch(() => {});
    };
    // The rest are refs and values fixed at mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, partition]);

  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge || !attachedWcIdRef.current) return;
    void bridge.browser.setPageTheme?.(tab.id, pageTheme).catch(() => {});
  }, [tab.id, pageTheme]);

  // Explicit navigation commands from React (address bar / Browse Web / Dev toggle).
  // Never driven by Chromium redirects/link-clicks or agent CDP navigation, so there
  // is zero reload loop or double-navigation echo.
  useEffect(() => {
    const targetUrl = tab.url?.trim() || 'about:blank';
    const navNonce = tab.navNonce ?? 0;
    const prev = lastCommandRef.current;
    if (prev.url === targetUrl && prev.navNonce === navNonce) return;
    const command = { url: targetUrl, navNonce };
    lastCommandRef.current = command;

    if (prev.navNonce === navNonce && lastReportedUrlRef.current.get(tab.id) === targetUrl) {
      return;
    }

    if (targetUrl === 'about:blank') return;

    const bridge = getElectronBridge();
    if (attachedWcIdRef.current && bridge) {
      void bridge.browser.navigate(tab.id, targetUrl).catch(() => {});
    } else if (webviewRef.current) {
      const wv = webviewRef.current;
      try {
        if (typeof wv.loadURL === 'function') {
          void wv.loadURL(targetUrl).catch((error) => {
            // A redirect or newer navigation can cancel this load. Replaying it
            // through src would send the tab back to the old address.
            if (webviewRef.current !== wv || lastCommandRef.current !== command ||
                error?.code === 'ERR_ABORTED' || error?.errno === -3 ||
                /\bERR_ABORTED\b/.test(error?.message ?? '')) return;
            wv.setAttribute('src', targetUrl);
          });
        } else {
          wv.setAttribute('src', targetUrl);
        }
      } catch {
        wv.setAttribute('src', targetUrl);
      }
    }
  }, [tab.id, tab.url, tab.navNonce]);

  // Sync Design Mode (Alt+D) to this tab's isolated world when active.
  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge || !attachedWcIdRef.current) return;
    void bridge.browser.setDesignMode(tab.id, isActive && inspectMode);
  }, [tab.id, isActive, inspectMode]);

  // Sync Device Emulation when active.
  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge || !registeredWcId || registeredWcId !== attachedWcIdRef.current || !isActive) return;
    void bridge.browser.setDeviceEmulation(tab.id, {
      enabled: deviceMode,
      width: viewportSize.width,
      height: viewportSize.height,
      mobile: deviceMode && viewportSize.width < 600,
    });
  }, [tab.id, registeredWcId, isActive, deviceMode, viewportSize.width, viewportSize.height]);

  // Sync Zoom factor when active.
  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge || !attachedWcIdRef.current || !isActive) return;
    void bridge.browser.setZoomFactor(tab.id, zoomFactor);
  }, [tab.id, isActive, zoomFactor]);

  // Keep `partition` and `allowpopups` before `src` so Electron configures the guest
  // session before initial navigation, and hide inactive tabs with visibility/opacity
  // (never `display: none`) so background tabs keep their live Chromium compositor surface.
  return createElement('webview', {
    ref: (node: ElectronWebviewElement | null) => {
      webviewRef.current = node;
    },
    // Keep the routing partition in tab metadata while using the saved browser profile.
    partition: storagePartition(partition),
    allowpopups: '',
    src,
    'data-tab-id': tab.id,
    'data-blank-page': !tab.url?.trim() || tab.url.trim() === 'about:blank' ? '' : undefined,
    className: `electron-browser-webview${isActive ? ' is-active' : ''}`,
    style: {
      position: 'absolute',
      inset: 0,
      width: 'var(--parked-page-width, 100%)',
      height: 'var(--parked-page-height, 100%)',
      border: 'none',
      background: pageTheme === 'dark' ? '#121212' : '#ffffff',
      visibility: isActive ? 'visible' : 'hidden',
      opacity: isActive ? 1 : 0,
      pointerEvents: isActive ? 'auto' : 'none',
      zIndex: isActive ? 1 : 0,
    },
  });
}

/**
 * Hosts real Chromium `<webview>` tabs embedded directly inside the React DOM.
 *
 * Unlike a native OS `WebContentsView` overlay, `<webview>` participates in
 * Chromium's own compositor tree: it clips cleanly to its pane, resizes smoothly
 * with sidebars, scales in Device Mode, and naturally sits underneath Spacron's
 * dropdowns, modals, floating prompt bar, Design Mode inspector, and Draw canvas.
 *
 * Each `<webview>` registers its `WebContents` ID with the main-process
 * `BrowserManager`, so Agent CDP 1.3, OAuth popups, DevTools, Design Mode
 * isolated-world inspection, and crisp `capturePage()` screenshots all work natively.
 */
export default function ElectronBrowserHost({
  tabs: incomingTabs,
  activeTabId: incomingActiveId,
  openProjects,
  switchingProject,
  inspectMode,
  pageTheme,
  overlayBlocked,
  deviceMode,
  viewportSize,
  zoomFactor = 1,
  partition = DEFAULT_PARTITION,
  scope = 'project',
  projectId,
  onTabNavigated,
  onTabLoadingChange,
  onTabLoadError,
  onNewTabRequested,
  onDesignSelect,
  onDesignCancel,
}: ElectronBrowserHostProps) {
  // Keep project order stable. Moving an attached webview destroys its Chromium guest.
  // A switch publishes the incoming project id before restoring its own tabs.
  const retained = useRef(new Map<string, ElectronBrowserTabInput[]>());
  const groups = new Map(retained.current);
  if (openProjects) {
    for (const id of groups.keys()) {
      if (id !== projectId && !openProjects.includes(id)) groups.delete(id);
    }
    if (projectId && !switchingProject) groups.set(projectId, incomingTabs);
  }
  useLayoutEffect(() => { retained.current = groups; });
  const owners = new Map<string, string>();
  const tabs: ElectronBrowserTabInput[] = [];
  for (const [id, pages] of groups) {
    for (const page of pages) {
      owners.set(page.id, id);
      tabs.push(page);
    }
  }
  if (!openProjects || (!projectId && !switchingProject)) tabs.push(...incomingTabs);
  const activeTabId = switchingProject ? null : incomingActiveId;
  const parked = tabs.filter(t => switchingProject || (openProjects && owners.get(t.id) !== projectId)).map(t => t.id);
  const parkedKey = JSON.stringify(parked);
  const parkedRef = useRef(new Set<string>());
  parkedRef.current = new Set(parked);
  const backgroundUpdates = useRef(new Map<string, SpacronBrowserTabInfo>());
  const [agentTabs, setAgentTabs] = useState<Record<string, AgentTabStatus>>({});
  const [permissionRequests, setPermissionRequests] = useState<SitePermissionRequest[]>([]);
  const [webviewUnsupported, setWebviewUnsupported] = useState(false);

  const lastReportedUrlRef = useRef<Map<string, string>>(new Map());
  const lastActiveTabIdRef = useRef<string | null>(null);
  const tabIdsRef = useRef<Set<string>>(new Set());
  tabIdsRef.current = new Set(tabs.map((t) => t.id));
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sleptPagesRef = useRef<Map<string, SleptPage>>(new Map());
  const usedAtRef = useRef<Map<string, number>>(new Map());
  const [loadedIds, setLoadedIds] = useState<ReadonlySet<string>>(new Set());
  const loadedIdsRef = useRef(loadedIds);
  loadedIdsRef.current = loadedIds;
  const [wakeCount, setWakeCount] = useState(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const callbacksRef = useRef({
    onTabNavigated,
    onTabLoadingChange,
    onTabLoadError,
    onNewTabRequested,
    onDesignSelect,
    onDesignCancel,
  });
  callbacksRef.current = {
    onTabNavigated,
    onTabLoadingChange,
    onTabLoadError,
    onNewTabRequested,
    onDesignSelect,
    onDesignCancel,
  };

  // Replay background navigation only once the owning project's stores are restored.
  useEffect(() => {
    for (const [id, info] of backgroundUpdates.current) {
      if (parkedRef.current.has(id)) continue;
      backgroundUpdates.current.delete(id);
      if (!tabIdsRef.current.has(id)) continue;
      callbacksRef.current.onTabLoadingChange?.(id, Boolean(info.isLoading), tabNav(info));
      if (info.url) callbacksRef.current.onTabNavigated?.(id, info.url, info.title);
    }
  }, [parkedKey]);

  // Share the recent-page budget across projects; bots' own pages are left alone.
  const pageKey = JSON.stringify(tabs.map((tab) => [tab.id, tab.agentAskedAt ?? 0]));
  const agentKey = Object.keys(agentTabs).sort().join('|');
  useEffect(() => {
    if (scope !== 'project') return;
    const now = Date.now();
    const usedAt = usedAtRef.current;
    if (activeTabId) usedAt.set(activeTabId, now);
    const audible = (id: string) => {
      const page = hostRef.current?.querySelector<ElectronWebviewElement>(`webview[data-tab-id="${CSS.escape(id)}"]`);
      try {
        return Boolean(page?.isCurrentlyAudible?.());
      } catch {
        return false; // not attached yet
      }
    };
    const next = pagesToLoad((JSON.parse(pageKey) as [string, number][]).map(([id, askedAt]) => ({
      id,
      usedAt: Math.max(askedAt, usedAt.get(id) ?? 0),
      busy: id === activeTabId || agentKey.split('|').includes(id) || audible(id),
    })), now);
    const show = (ids: ReadonlySet<string>) => {
      setLoadedIds((previous) => (previous.size === ids.size && [...ids].every((id) => previous.has(id)) ? previous : ids));
    };
    // A page is saved before it is unloaded, and stays when it has unsaved typing.
    const leaving = [...loadedIdsRef.current].filter((id) => !next.has(id) && tabIdsRef.current.has(id));
    const prepareSleep = getElectronBridge()?.browser.prepareSleep;
    if (!leaving.length || !prepareSleep) {
      show(next);
      return;
    }
    show(new Set([...next, ...leaving]));
    let stale = false;
    void Promise.all(leaving.map((id) => prepareSleep(id).catch(() => false))).then((ready) => {
      if (!stale) show(new Set([...next, ...leaving.filter((_, i) => !ready[i])]));
    });
    return () => {
      stale = true;
    };
  }, [scope, pageKey, agentKey, activeTabId, wakeCount]);

  const isLoaded = (id: string) => scope !== 'project' || id === activeTabId || loadedIds.has(id);
  const asleepKey = JSON.stringify(tabs.filter((tab) => !isLoaded(tab.id)).map((tab) => ({
    id: tab.id,
    url: lastReportedUrlRef.current.get(tab.id) ?? tab.url,
    title: tab.title ?? '',
    partition: tab.partition || partition,
    projectId: owners.get(tab.id) ?? projectId,
  })));
  useEffect(() => {
    if (scope !== 'project') return;
    void getElectronBridge()?.browser.setSleepingTabs?.(JSON.parse(asleepKey), JSON.parse(parkedKey)).catch(() => {});
  }, [scope, asleepKey, parkedKey]);
  useEffect(() => {
    if (scope !== 'project') return;
    const bridge = getElectronBridge();
    const stop = bridge?.listen('browser:wake-tab', (raw) => {
      const tabId = (raw as { tabId?: string } | null)?.tabId;
      if (!tabId || !tabIdsRef.current.has(tabId)) return;
      usedAtRef.current.set(tabId, Date.now());
      setWakeCount((count) => count + 1);
    });
    return () => {
      stop?.();
      void bridge?.browser.setSleepingTabs?.([]).catch(() => {});
    };
  }, [scope]);

  // Notify BrowserManager when active project tab changes (for DevTools & Agent CDP).
  // Dedicated (bot) hosts never touch BrowserManager's project `activeTabId`.
  useEffect(() => {
    if (scope !== 'project') return;
    const bridge = getElectronBridge();
    if (!bridge) return;
    if (activeTabId && lastActiveTabIdRef.current !== activeTabId) {
      lastActiveTabIdRef.current = activeTabId;
      void bridge.browser.selectTab(activeTabId);
    } else if (!activeTabId) {
      lastActiveTabIdRef.current = null;
    }
  }, [activeTabId, scope]);

  // Subscribe to Electron browser events (navigation, console, new-tab, design-select, agent-control).
  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge) return;

    const unsubs = [
      bridge.listen('browser:tab-updated', (raw) => {
        const info = raw as SpacronBrowserTabInfo;
        if (!info?.id || !tabIdsRef.current.has(info.id)) return;
        setAgentTabs((previous) => {
          const current = previous[info.id];
          if (!info.ownerAgent && !info.agentPaused) {
            if (!current) return previous;
            const next = { ...previous };
            delete next[info.id];
            return next;
          }
          return {
            ...previous,
            [info.id]: {
              owner: info.ownerAgent,
              paused: Boolean(info.agentPaused),
              loading: info.isLoading,
              activity: current?.owner?.sessionId === info.ownerAgent?.sessionId ? current?.activity : undefined,
            },
          };
        });
        if (parkedRef.current.has(info.id)) {
          backgroundUpdates.current.set(info.id, info);
          if (info.url) lastReportedUrlRef.current.set(info.id, info.url);
          return;
        }
        callbacksRef.current.onTabLoadingChange?.(info.id, Boolean(info.isLoading), tabNav(info));
        if (info.url && info.url !== lastReportedUrlRef.current.get(info.id)) {
          lastReportedUrlRef.current.set(info.id, info.url);
          callbacksRef.current.onTabNavigated?.(info.id, info.url, info.title);
        }
      }),
      bridge.listen('browser:load-error', (raw) => {
        const err = raw as {
          tabId?: string;
          errorCode?: number;
          errorDescription?: string;
          url?: string;
        };
        if (!err?.tabId || parkedRef.current.has(err.tabId) || !tabIdsRef.current.has(err.tabId)) return;
        callbacksRef.current.onTabLoadError?.(err.tabId, {
          errorCode: err.errorCode ?? -1,
          errorDescription: err.errorDescription ?? 'ERR_FAILED',
          url: err.url ?? '',
        });
      }),
      bridge.listen('browser:new-tab-requested', (raw) => {
        const payload = raw as { sourceTabId?: string; url?: string; search?: string; partition?: string; agentName?: string };
        const url = payload?.search
          ? resolveBrowserSearchEngine(get(browserSearchEngine), true).query + encodeURIComponent(payload.search)
          : payload?.url;
        if (!url) return;
        if (payload.sourceTabId && (!tabIdsRef.current.has(payload.sourceTabId) ||
            parkedRef.current.has(payload.sourceTabId))) return;
        const botScoped = isBotPartition(payload.partition);
        const targetScope = botScoped ? 'bot' : 'project';
        if (scopeRef.current !== targetScope) return;
        callbacksRef.current.onNewTabRequested?.(url, payload.partition, payload.agentName);
      }),
      bridge.listen('browser:agent-activity', (raw) => {
        const event = raw as { tabId: string; activity: AgentActivity } | null;
        if (!event || !tabIdsRef.current.has(event.tabId) || !Object.prototype.hasOwnProperty.call(agentActivityLabels, event.activity)) return;
        setAgentTabs((previous) => {
          const current = previous[event.tabId];
          if (!current?.owner || current.activity === event.activity) return previous;
          return { ...previous, [event.tabId]: { ...current, activity: event.activity } };
        });
      }),
      bridge.listen('browser:permission-requested', (raw) => {
        const request = raw as SitePermissionRequest;
        if (tabIdsRef.current.has(request.tabId)) setPermissionRequests((previous) => [...previous, request]);
      }),
      bridge.listen('browser:permission-closed', (raw) => {
        const { id } = raw as { id: string };
        setPermissionRequests((previous) => previous.filter((request) => request.id !== id));
      }),
      bridge.listen('browser:tab-closed', (raw) => {
        const event = raw as { tabId?: string } | null;
        const tabId = event?.tabId;
        if (!tabId) return;
        setAgentTabs((previous) => {
          if (!(tabId in previous)) return previous;
          const next = { ...previous };
          delete next[tabId];
          return next;
        });
      }),
    ];

    if (scope === 'project') {
      unsubs.push(
        bridge.listen('browser:console', (raw) => {
          const entry = raw as {
            tabId?: string;
            level?: 'log' | 'info' | 'warn' | 'error' | 'debug';
            message?: string;
            url?: string;
            timestamp?: string;
          };
          if (entry?.tabId && (parkedRef.current.has(entry.tabId) || !tabIdsRef.current.has(entry.tabId))) return;
          if (entry?.message) {
            pushConsoleLog({
              level: entry.level ?? 'log',
              message: entry.message,
              url: entry.url,
              timestamp: entry.timestamp ?? new Date().toISOString(),
            });
          }
        }),
        bridge.listen('browser:design-select', (raw) => {
          const data = raw as {
            selector: string;
            tag: string;
            text: string;
            html: string;
            styles: Record<string, string>;
            attributes: Record<string, string>;
            classes?: string[];
            ancestorPath?: string[];
            breadcrumbs?: string[];
            page?: { url: string; title: string };
            rect?: { x: number; y: number; width: number; height: number };
            screenshotDataUrl?: string;
          };
          if (!data?.selector) return;
          const info: SelectedElementInfo = {
            selector: data.selector,
            tag: data.tag,
            text: data.text,
            html: data.html,
            styles: data.styles,
            attributes: data.attributes,
            classes: data.classes,
            ancestorPath: data.ancestorPath ?? data.breadcrumbs,
            page: data.page,
            rect: data.rect ?? { x: 0, y: 0, width: 1, height: 1 },
          };
          callbacksRef.current.onDesignSelect?.(info, data.screenshotDataUrl ?? null);
        }),
        bridge.listen('browser:design-cancel', () => {
          callbacksRef.current.onDesignCancel?.();
        }),
      );
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [scope]);

  const agentTab = activeTabId ? agentTabs[activeTabId] : undefined;
  const agentActivity = agentTab?.loading ? 'waiting' : agentTab?.activity ?? 'thinking';
  const showCursor = useStore(showAgentBrowserCursor);
  const permissionRequest = permissionRequests.find((request) => request.tabId === activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);

  return (
    <div
      ref={hostRef}
      className="electron-browser-host"
      style={{
        position: 'relative',
        display: 'flex',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      {tabs.filter((tab) => isLoaded(tab.id)).map((tab) => (
        <ElectronWebviewTab
          key={tab.id}
          tab={tab}
          projectId={owners.get(tab.id) ?? projectId}
          isActive={tab.id === activeTabId}
          allowActivate={scope === 'project'}
          partition={tab.partition || partition}
          inspectMode={inspectMode}
          pageTheme={pageTheme}
          deviceMode={deviceMode}
          viewportSize={viewportSize}
          zoomFactor={zoomFactor}
          lastReportedUrlRef={lastReportedUrlRef}
          sleptPagesRef={sleptPagesRef}
          onWebviewUnsupported={() => setWebviewUnsupported(true)}
        />
      ))}

      {showCursor && !overlayBlocked && activeTab && (
        <AgentBrowserCursor
          key={activeTab.id}
          tabId={activeTab.id}
        />
      )}

      {permissionRequest && <SitePermissionPrompt key={permissionRequest.id} request={permissionRequest} />}

      {webviewUnsupported && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 50,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 24,
            textAlign: 'center',
            background: 'var(--bg-secondary, #181a22)',
            color: 'var(--text-primary, #f8fafc)',
          }}
        >
          <strong style={{ fontSize: 14 }}>Restart Electron to activate the embedded browser</strong>
          <p style={{ margin: 0, maxWidth: 380, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted, #94a3b8)' }}>
            This window is still running an older Electron main process without <code>&lt;webview&gt;</code> support. Close Spacron and run <code>npm run dev:electron</code> again.
          </p>
        </div>
      )}

      {agentTab && activeTabId && (
        <div className="electron-agent-control-badge">
          <span
            className="electron-agent-control-dot"
            data-loading={agentActivity === 'waiting' && !agentTab.paused}
            data-paused={agentTab.paused}
            aria-hidden="true"
          />
          <span className="electron-agent-control-label" role="status">
            {agentTab.paused ? <strong>You’re in control</strong> : (
              <><strong>{agentTab.owner?.name}</strong> · {agentActivityLabels[agentActivity]}</>
            )}
          </span>
          <button
            type="button"
            className="electron-agent-control-button"
            onClick={() => {
              const browser = getElectronBridge()?.browser;
              if (agentTab.paused) void browser?.resumeAgentControl?.(activeTabId);
              else void browser?.pauseAgentControl(activeTabId);
            }}
          >
            {agentTab.paused ? 'Resume agent' : 'Take over'}
          </button>
        </div>
      )}
    </div>
  );
}
