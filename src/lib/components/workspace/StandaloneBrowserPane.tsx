import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore } from '$lib/react/useStore';
import { useAgentBrowserAddress } from '$lib/react/useAgentBrowserAddress';
import { getElectronBridge } from '$lib/platform/bridge';
import { activeTheme } from '$lib/stores/theme';
import { browserThemeMode } from '$lib/stores/settings';
import {
  activeStandaloneBrowserTabId,
  closeAllStandaloneBrowserTabs,
  closeStandaloneBrowserTab,
  navigateStandaloneBrowserTab,
  openStandaloneBrowserTab,
  selectStandaloneBrowserTab,
  setStandaloneBrowserOpen,
  setStandaloneBrowserWidth,
  STANDALONE_CHAT_PARTITION_PREFIX,
  standaloneBrowserTabs,
  standaloneBrowserWidth,
  updateStandaloneBrowserTabLoading,
  updateStandaloneBrowserTabNav,
} from '$lib/stores/standaloneBrowser';
import ElectronBrowserHost from '$lib/components/preview/ElectronBrowserHost';
import '$lib/components/bots/BotBrowserPane.css';

interface StandaloneBrowserPaneProps {
  visible: boolean;
}

export default function StandaloneBrowserPane({ visible }: StandaloneBrowserPaneProps) {
  const tabs = useStore(standaloneBrowserTabs);
  const activeId = useStore(activeStandaloneBrowserTabId);
  const width = useStore(standaloneBrowserWidth);
  const theme = useStore(activeTheme);
  const themeMode = useStore(browserThemeMode);
  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null;

  const [urlDraft, setUrlDraft] = useState(activeTab?.url ?? '');
  const [urlFocused, setUrlFocused] = useState(false);
  const agentAddress = useAgentBrowserAddress(visible && !urlFocused ? activeTab?.id ?? null : null);
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const pageTheme: 'light' | 'dark' = themeMode !== 'system' ? themeMode :
    theme?.type ??
    (typeof document !== 'undefined' && document.documentElement.classList.contains('light-theme')
      ? 'light'
      : 'dark');

  useEffect(() => {
    if (!urlFocused) {
      setUrlDraft(activeTab?.url === 'about:blank' ? '' : (activeTab?.url ?? ''));
    }
  }, [activeTab?.id, activeTab?.url, urlFocused]);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = drag.startX - e.clientX;
      setStandaloneBrowserWidth(drag.startWidth + delta);
    };
    const onUp = () => {
      dragRef.current = null;
      setResizing(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [resizing]);

  const handleResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: width };
    setResizing(true);
  };

  const handleUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeTab) return;
    navigateStandaloneBrowserTab(activeTab.id, urlDraft);
    setUrlFocused(false);
  };

  const handleBack = () => {
    if (!activeTab) return;
    void getElectronBridge()?.browser.goBack(activeTab.id).catch(() => {});
  };

  const handleForward = () => {
    if (!activeTab) return;
    void getElectronBridge()?.browser.goForward(activeTab.id).catch(() => {});
  };

  const handleReload = () => {
    if (!activeTab) return;
    const bridge = getElectronBridge();
    if (!bridge) return;
    if (activeTab.isLoading) {
      void bridge.browser.stop(activeTab.id).catch(() => {});
    } else {
      void bridge.browser.reload(activeTab.id).catch(() => {});
    }
  };

  const handleNewTab = () => {
    openStandaloneBrowserTab('about:blank', {
      partition: activeTab?.partition ?? `${STANDALONE_CHAT_PARTITION_PREFIX}default`,
      chatName: activeTab?.chatName ?? 'Chat',
    });
  };

  const hostTabs = tabs.map((t) => ({
    id: t.id,
    url: t.url,
    title: t.title,
    navNonce: t.navNonce,
    partition: t.partition,
  }));

  return (
    <aside
      className={`bot-browser-dock standalone-browser-dock${visible ? ' is-visible' : ' is-hidden'}${resizing ? ' is-resizing' : ''}`}
      style={{ '--bot-browser-width': `${width}px` } as React.CSSProperties}
      aria-label="Chat Browser"
      aria-hidden={!visible || undefined}
      inert={!visible ? true : undefined}
    >
      <div
        className="bot-browser-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Chat Browser"
        onPointerDown={handleResizeStart}
      />

      <div className="bot-browser-surface">
        <header className="bot-browser-header">
          <div className="bot-browser-heading">
            <span className="bot-browser-dot" aria-hidden="true" />
            <span className="bot-browser-title">Chat Browser</span>
            <span
              className="bot-browser-badge"
              title="Dedicated browser for Standalone Chat — separate from project Preview and Bots"
            >
              Isolated
            </span>
          </div>
          <div className="bot-browser-header-actions">
            {tabs.length > 1 && (
              <button
                type="button"
                className="bot-browser-action-btn"
                title="Close all chat browser tabs"
                onClick={closeAllStandaloneBrowserTabs}
              >
                Close all
              </button>
            )}
            <button
              type="button"
              className="bot-browser-icon-btn"
              aria-label="Hide Chat Browser"
              title="Hide side browser (tabs stay alive)"
              onClick={() => setStandaloneBrowserOpen(false)}
            >
              ×
            </button>
          </div>
        </header>

        <div className="bot-browser-tabs" role="tablist" aria-label="Chat browser tabs">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={`bot-browser-tab${isActive ? ' is-active' : ''}`}
                onClick={() => selectStandaloneBrowserTab(tab.id)}
              >
                {tab.chatName && <span className="bot-browser-tab-bot">{tab.chatName}</span>}
                <span className="bot-browser-tab-label" title={tab.url}>
                  {tab.isLoading ? 'Loading…' : tab.title}
                </span>
                <button
                  type="button"
                  className="bot-browser-tab-close"
                  aria-label={`Close ${tab.title}`}
                  title="Close tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeStandaloneBrowserTab(tab.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="bot-browser-icon-btn"
            aria-label="New chat browser tab"
            title="New tab"
            onClick={handleNewTab}
          >
            +
          </button>
        </div>

        <form className="bot-browser-toolbar" onSubmit={handleUrlSubmit}>
          <button
            type="button"
            className="bot-browser-nav-btn"
            aria-label="Back"
            title="Back"
            disabled={!activeTab?.canGoBack}
            onClick={handleBack}
          >
            ←
          </button>
          <button
            type="button"
            className="bot-browser-nav-btn"
            aria-label="Forward"
            title="Forward"
            disabled={!activeTab?.canGoForward}
            onClick={handleForward}
          >
            →
          </button>
          <button
            type="button"
            className="bot-browser-nav-btn"
            aria-label={activeTab?.isLoading ? 'Stop' : 'Reload'}
            title={activeTab?.isLoading ? 'Stop' : 'Reload'}
            disabled={!activeTab}
            onClick={handleReload}
          >
            {activeTab?.isLoading ? '✕' : '↻'}
          </button>
          <input
            type="text"
            className="bot-browser-url"
            value={agentAddress ?? urlDraft}
            placeholder="Enter URL or ask chat to browse…"
            aria-label="Chat browser address"
            onFocus={() => setUrlFocused(true)}
            onBlur={() => setUrlFocused(false)}
            onChange={(e) => setUrlDraft(e.target.value)}
          />
        </form>

        <div className="bot-browser-stage">
          {resizing && <div className="bot-browser-drag-shield" />}
          <ElectronBrowserHost
            scope="standalone"
            tabs={hostTabs}
            activeTabId={activeTab?.id ?? null}
            inspectMode={false}
            pageTheme={pageTheme}
            deviceMode={false}
            viewportSize={{ width: 1280, height: 800 }}
            onTabNavigated={(tabId, url, title) => updateStandaloneBrowserTabNav(tabId, url, title)}
            onTabLoadingChange={(tabId, isLoading, nav) =>
              updateStandaloneBrowserTabLoading(tabId, isLoading, nav)
            }
            onNewTabRequested={(url, partition, agentName) =>
              openStandaloneBrowserTab(url, {
                partition: partition || activeTab?.partition || `${STANDALONE_CHAT_PARTITION_PREFIX}default`,
                chatName: agentName || activeTab?.chatName || 'Chat',
              })
            }
          />
        </div>
      </div>
    </aside>
  );
}
