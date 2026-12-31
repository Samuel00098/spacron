import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import { useStore } from '$lib/react/useStore';
import { useAgentBrowserAddress } from '$lib/react/useAgentBrowserAddress';
import { getElectronBridge } from '$lib/platform/bridge';
import { activeTheme } from '$lib/stores/theme';
import { browserThemeMode } from '$lib/stores/settings';
import {
  activeBotBrowserTabId,
  botBrowserTabs,
  botBrowserWidth,
  closeAllBotBrowserTabs,
  closeBotBrowserTab,
  navigateBotBrowserTab,
  openBotBrowserTab,
  openOrFocusBotBrowserUrl,
  selectBotBrowserTab,
  setBotBrowserOpen,
  setBotBrowserWidth,
  updateBotBrowserTabLoading,
  updateBotBrowserTabNav,
} from '$lib/stores/botBrowser';
import ElectronBrowserHost from '$lib/components/preview/ElectronBrowserHost';
import { noteAddressPress, openAddressMenu } from '$lib/components/preview/browserMenus';
import NewTabSites from '$lib/components/preview/NewTabSites';
import { BOT_HISTORY, browsingHistory, recordHistoryFavicon, recordHistoryVisit, visitedSites } from '$lib/stores/previewHistory';
import { PanelSnow } from '$lib/components/shared/HolidaySnow';
import './BotBrowserPane.css';

interface BotBrowserPaneProps {
  visible: boolean;
}

export default function BotBrowserPane({ visible }: BotBrowserPaneProps) {
  const tabs = useStore(botBrowserTabs);
  const activeId = useStore(activeBotBrowserTabId);
  const width = useStore(botBrowserWidth);
  const theme = useStore(activeTheme);
  const themeMode = useStore(browserThemeMode);
  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null;
  const pageUrl = activeTab?.url;
  const history = useStore(browsingHistory);
  // Bots use the default profile's sign-ins, so its sites belong here as well.
  const sites = activeTab?.url === 'about:blank'
    ? visitedSites(history.filter((entry) => !entry.profile || entry.profile === BOT_HISTORY))
    : [];

  const selectedTab = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (visible) selectedTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [visible, activeTab?.id]);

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
      setBotBrowserWidth(drag.startWidth + delta);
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
    // A narrow workspace can constrain the saved width. Drag from the visible edge.
    dragRef.current = { startX: e.clientX, startWidth: e.currentTarget.parentElement?.offsetWidth || width };
    setResizing(true);
  };

  const handleUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeTab) return;
    navigateBotBrowserTab(activeTab.id, urlDraft);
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

  const hostTabs = tabs.map((t) => ({
    id: t.id,
    url: t.url,
    title: t.title,
    navNonce: t.navNonce,
    partition: t.partition,
  }));

  return (
    <aside
      className={`bot-browser-dock${visible ? ' is-visible' : ' is-hidden'}${resizing ? ' is-resizing' : ''}`}
      style={{ '--bot-browser-width': `${width}px` } as React.CSSProperties}
      aria-label="Bot Browser"
      aria-hidden={!visible || undefined}
      inert={!visible ? true : undefined}
    >
      <div
        className="bot-browser-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Bot Browser"
        onPointerDown={handleResizeStart}
      />

      <div className="bot-browser-surface">
        <header className="bot-browser-header">
          <div className="bot-browser-heading">
            <span className="bot-browser-dot" aria-hidden="true" />
            <span className="bot-browser-title">Bot Browser{activeTab?.botName && ' · ' + activeTab.botName}</span>
          </div>
          <div className="bot-browser-header-actions">
            {tabs.length > 1 && (
              <button
                type="button"
                className="bot-browser-action-btn"
                title="Close all bot browser tabs"
                onClick={closeAllBotBrowserTabs}
              >
                Close all
              </button>
            )}
            <button
              type="button"
              className="bot-browser-icon-btn"
              aria-label="Hide Bot Browser"
              title="Hide side browser (bot keeps running)"
              onClick={() => setBotBrowserOpen(false)}
            >
              ×
            </button>
          </div>
        </header>

        <div className="preview-tabs">
          <div className="preview-tab-list" role="tablist" aria-label="Bot browser tabs">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  ref={isActive ? selectedTab : undefined}
                  title={[tab.botName, tab.title, tab.url].filter(Boolean).join('\n')}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      selectBotBrowserTab(tab.id);
                    }
                  }}
                  aria-selected={isActive}
                  className={`preview-tab${isActive ? ' active' : ''}`}
                  onClick={() => selectBotBrowserTab(tab.id)}
                >
                  <span className="preview-tab-icon" aria-hidden="true">
                    {tab.favicon && /^(https:\/\/|data:image\/)/i.test(tab.favicon) && (
                      <img key={tab.favicon} src={tab.favicon} alt="" referrerPolicy="no-referrer"
                        onError={(event) => { event.currentTarget.hidden = true; }} />
                    )}
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" />
                    </svg>
                  </span>
                  <span className="preview-tab-title">
                    {tab.isLoading ? 'Loading…' : tab.title}
                  </span>
                  <button
                    type="button"
                    className="preview-tab-close"
                    aria-label={`Close ${tab.title}`}
                    title="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeBotBrowserTab(tab.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="preview-tab-add"
            aria-label="New bot browser tab"
            title="New tab"
            disabled={!activeTab}
            onClick={() => {
              if (!activeTab) return;
              openBotBrowserTab('about:blank', { partition: activeTab.partition, botName: activeTab.botName });
              setUrlDraft('');
              address.current?.focus();
            }}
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
            ref={address}
            className="bot-browser-url"
            value={agentAddress ?? urlDraft}
            placeholder="Waiting for bot navigation…"
            aria-label="Bot browser address"
            onFocus={() => setUrlFocused(true)}
            onBlur={() => setUrlFocused(false)}
            onChange={(e) => setUrlDraft(e.target.value)}
            onMouseDown={noteAddressPress}
            onContextMenu={(e) => void openAddressMenu(e, (url) => {
              if (activeTab) navigateBotBrowserTab(activeTab.id, url);
            })}
          />
          {pageUrl && /^https?:\/\//i.test(pageUrl) && (
            <button
              type="button"
              className="bot-browser-nav-btn"
              aria-label="Open in system browser"
              title="Open in system browser to sign in or complete verification"
              onClick={() => {
                void invoke('preview_open_in_browser', { url: pageUrl }).catch(() =>
                  showToast('Could not open the page in your system browser.', 'error'),
                );
              }}
            >
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3" />
              </svg>
            </button>
          )}
        </form>

        <div className="bot-browser-stage">
          {resizing && <div className="bot-browser-drag-shield" />}
          <ElectronBrowserHost
            scope="bot"
            tabs={hostTabs}
            activeTabId={activeTab?.id ?? null}
            inspectMode={false}
            pageTheme={pageTheme}
            deviceMode={false}
            viewportSize={{ width: 1280, height: 800 }}
            onTabNavigated={(tabId, url, title) => {
              updateBotBrowserTabNav(tabId, url, title);
              recordHistoryVisit(url, title ?? '', BOT_HISTORY);
            }}
            onTabLoadingChange={(tabId, isLoading, nav) => {
              updateBotBrowserTabLoading(tabId, isLoading, nav);
              recordHistoryFavicon(nav.url, nav.favicon, BOT_HISTORY);
            }}
            onNewTabRequested={(url, partition, agentName) => {
              if (!partition) return;
              const opts = { partition, botName: agentName };
              openOrFocusBotBrowserUrl(url, opts) ?? openBotBrowserTab(url, opts);
            }}
          />
          {activeTab && (
            <NewTabSites sites={sites} theme={pageTheme} onOpen={(url) => navigateBotBrowserTab(activeTab.id, url)} />
          )}
        </div>
        {visible && <PanelSnow />}
      </div>
    </aside>
  );
}
