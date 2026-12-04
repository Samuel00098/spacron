import { createElement, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { getElectronBridge, type SpacronBrowserTabInfo } from '$lib/platform/bridge';
import type { SelectedElementInfo } from '$lib/services/element-prompt';
import { isBotPartition } from '$lib/stores/botBrowser';
import { pushConsoleLog } from '$lib/stores/previewConsole';
import { useStore } from '$lib/react/useStore';
import { showAgentBrowserCursor } from '$lib/stores/settings';
import { AgentBrowserCursor } from './AgentBrowserCursor';

export interface ElectronBrowserTabInput {
  id: string;
  url: string;
  title?: string;
  navNonce?: number;
  partition?: string;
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
  /** Isolates project Browser tabs from global Bot Browser tabs when both hosts are mounted. */
  scope?: 'project' | 'bot' | 'standalone';
  onTabNavigated?: (tabId: string, url: string, title?: string) => void;
  onTabLoadingChange?: (
    tabId: string,
    isLoading: boolean,
    nav: { canGoBack: boolean; canGoForward: boolean },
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
  loadURL(url: string): Promise<void>;
}

const DEFAULT_PARTITION = 'persist:spacron-browser';

interface WebviewTabProps {
  tab: ElectronBrowserTabInput;
  isActive: boolean;
  allowActivate: boolean;
  partition: string;
  inspectMode: boolean;
  deviceMode: boolean;
  viewportSize: { width: number; height: number };
  zoomFactor: number;
  pageTheme: 'light' | 'dark';
  lastReportedUrlRef: MutableRefObject<Map<string, string>>;
  onWebviewUnsupported?: () => void;
}

function ElectronWebviewTab({
  tab,
  isActive,
  allowActivate,
  partition,
  inspectMode,
  deviceMode,
  viewportSize,
  zoomFactor,
  pageTheme,
  lastReportedUrlRef,
  onWebviewUnsupported,
}: WebviewTabProps) {
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const initialUrlRef = useRef<string>(tab.url?.trim() || 'about:blank');
  const lastCommandRef = useRef<{ url: string; navNonce: number }>({
    url: initialUrlRef.current,
    navNonce: tab.navNonce ?? 0,
  });
  const attachedWcIdRef = useRef<number | null>(null);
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
        const desiredUrl = lastCommandRef.current.url;
        void bridge.browser
          .attachTab(tab.id, wcId, {
            url: desiredUrl,
            partition,
            activate: allowActivateRef.current && isActiveRef.current,
            pageTheme: pageThemeRef.current,
          })
          .then((info) => {
            void bridge.browser.setPageTheme?.(tab.id, pageThemeRef.current).catch(() => {});
            if (
              desiredUrl &&
              desiredUrl !== 'about:blank' &&
              (!info?.url || info.url === 'about:blank')
            ) {
              void bridge.browser.navigate(tab.id, desiredUrl).catch(() => {});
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
      void bridge.browser.detachTab(tab.id).catch(() => {});
    };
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
    lastCommandRef.current = { url: targetUrl, navNonce };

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
          void wv.loadURL(targetUrl).catch(() => {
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
    if (!bridge || !attachedWcIdRef.current || !isActive) return;
    void bridge.browser.setDeviceEmulation(tab.id, {
      enabled: deviceMode,
      width: viewportSize.width,
      height: viewportSize.height,
      mobile: deviceMode && viewportSize.width < 600,
    });
  }, [tab.id, isActive, deviceMode, viewportSize.width, viewportSize.height]);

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
    partition,
    allowpopups: '',
    src: initialUrlRef.current,
    'data-blank-page': !tab.url?.trim() || tab.url.trim() === 'about:blank' ? '' : undefined,
    className: `electron-browser-webview${isActive ? ' is-active' : ''}`,
    style: {
      position: 'absolute',
      inset: 0,
      width: '100%',
      height: '100%',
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
  tabs,
  activeTabId,
  inspectMode,
  pageTheme,
  overlayBlocked,
  deviceMode,
  viewportSize,
  zoomFactor = 1,
  partition = DEFAULT_PARTITION,
  scope = 'project',
  onTabNavigated,
  onTabLoadingChange,
  onTabLoadError,
  onNewTabRequested,
  onDesignSelect,
  onDesignCancel,
}: ElectronBrowserHostProps) {
  const [agentControls, setAgentControls] = useState<
    Record<string, { sessionId: string; name: string }>
  >({});
  const [webviewUnsupported, setWebviewUnsupported] = useState(false);

  const lastReportedUrlRef = useRef<Map<string, string>>(new Map());
  const lastActiveTabIdRef = useRef<string | null>(null);
  const tabIdsRef = useRef<Set<string>>(new Set());
  tabIdsRef.current = new Set(tabs.map((t) => t.id));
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

  // Notify BrowserManager when active project tab changes (for DevTools & Agent CDP).
  // Dedicated (bot/standalone) hosts never touch BrowserManager's project `activeTabId`.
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
        callbacksRef.current.onTabLoadingChange?.(info.id, Boolean(info.isLoading), {
          canGoBack: Boolean(info.canGoBack),
          canGoForward: Boolean(info.canGoForward),
        });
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
        if (!err?.tabId || !tabIdsRef.current.has(err.tabId)) return;
        callbacksRef.current.onTabLoadError?.(err.tabId, {
          errorCode: err.errorCode ?? -1,
          errorDescription: err.errorDescription ?? 'ERR_FAILED',
          url: err.url ?? '',
        });
      }),
      bridge.listen('browser:new-tab-requested', (raw) => {
        const payload = raw as { url?: string; partition?: string; agentName?: string };
        if (!payload?.url) return;
        const botScoped = isBotPartition(payload.partition);
        const standaloneScoped = Boolean(payload.partition?.startsWith('spacron-chat-'));
        const targetScope = botScoped ? 'bot' : standaloneScoped ? 'standalone' : 'project';
        if (scopeRef.current !== targetScope) return;
        callbacksRef.current.onNewTabRequested?.(payload.url, payload.partition, payload.agentName);
      }),
      bridge.listen('browser:agent-control', (raw) => {
        const payload = raw as {
          tabId: string;
          ownerAgent: { sessionId: string; name: string } | null;
        };
        if (!payload?.tabId || !tabIdsRef.current.has(payload.tabId)) return;
        setAgentControls((prev) => {
          if (!payload.ownerAgent) {
            if (!(payload.tabId in prev)) return prev;
            const next = { ...prev };
            delete next[payload.tabId];
            return next;
          }
          return { ...prev, [payload.tabId]: payload.ownerAgent };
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
          if (entry?.tabId && !tabIdsRef.current.has(entry.tabId)) return;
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

  const activeOwnerAgent = activeTabId ? agentControls[activeTabId] ?? null : null;
  const showAgentBanner = Boolean(activeTabId && activeOwnerAgent);
  const showCursor = useStore(showAgentBrowserCursor);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);

  return (
    <div
      className="electron-browser-host"
      style={{
        position: 'relative',
        display: 'flex',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      {tabs.map((tab) => (
        <ElectronWebviewTab
          key={tab.id}
          tab={tab}
          isActive={tab.id === activeTabId}
          allowActivate={scope === 'project'}
          partition={tab.partition || partition}
          inspectMode={inspectMode}
          pageTheme={pageTheme}
          deviceMode={deviceMode}
          viewportSize={viewportSize}
          zoomFactor={zoomFactor}
          lastReportedUrlRef={lastReportedUrlRef}
          onWebviewUnsupported={() => setWebviewUnsupported(true)}
        />
      ))}

      {showCursor && !overlayBlocked && activeTab && (
        <AgentBrowserCursor
          key={JSON.stringify([activeTab.id, activeTab.url, activeTab.navNonce])}
          tabId={activeTab.id}
        />
      )}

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

      {showAgentBanner && activeOwnerAgent && activeTabId && (
        <div
          className="electron-agent-control-badge"
          style={{
            position: 'absolute',
            top: 8,
            right: 12,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 10px',
            borderRadius: 999,
            background: 'rgba(15, 23, 42, 0.9)',
            color: '#e2e8f0',
            fontSize: 12,
            fontWeight: 500,
            boxShadow: '0 4px 14px rgba(0,0,0,0.35)',
            border: '1px solid rgba(99, 102, 241, 0.5)',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: '#6366f1',
              display: 'inline-block',
            }}
          />
          <span>{activeOwnerAgent.name} is browsing this tab</span>
          <button
            type="button"
            onClick={() => void getElectronBridge()?.browser.pauseAgentControl(activeTabId)}
            style={{
              background: 'rgba(99, 102, 241, 0.25)',
              color: '#c7d2fe',
              border: '1px solid rgba(99, 102, 241, 0.5)',
              borderRadius: 6,
              padding: '2px 8px',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            Pause / Take over
          </button>
        </div>
      )}
    </div>
  );
}
