import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock Tauri-dependent notification module before importing preview
vi.mock('./notification', () => ({
  showToast: vi.fn(),
}));

// Re-import after mock is set up — stores are singletons we must reset per test
// Store references are module-level, so we use dynamic import + manual reset
import {
  BLANK_PREVIEW_URL,
  createBlankPreviewBrowserTab,
  createPreviewBrowserTab,
  previewAddressBarValue,
  previewLocalFile,
  navigatePreviewTab,
  commitInternalNavigation,
  replaceCurrentNavigation,
  goBackPreviewTab,
  goForwardPreviewTab,
  previewTabs,
  activePreviewTabId,
  currentUrl,
  openUrlInPreviewPanel,
  revealPreviewInSidebar,
  proxyPort,
  parseLocalPreviewUrl,
  parseLocalFilePreviewUrl,
  type PreviewTab,
} from './preview';
import { get } from '$lib/stores/storeCompat';
import { browserOpenLinksIn, browserOpenLinksInBackground } from './settings';
import { useLayoutStore } from './zustand/layout';
import * as runtime from '$lib/platform/bridge';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { arenaOpen } from './arenaOpen';

describe('browser link preferences', () => {
  it('keeps Arena out of project tabs and the sidebar, including background opens', async () => {
    const tabs = get(previewTabs);
    const visible = useLayoutStore.getState().previewVisible;
    arenaOpen.set(true);
    try {
      await openUrlInPreviewPanel('https://example.com', { background: true });
      await openUrlInPreviewPanel('https://example.com', { inApp: true });
      expect(await previewLocalFile('/arena/index.html')).toBeNull();
      await revealPreviewInSidebar();
    } finally {
      arenaOpen.set(false);
    }
    await openUrlInPreviewPanel('https://example.com', { partition: 'spacron-arena-ss_1' });
    expect(get(previewTabs)).toBe(tabs);
    expect(useLayoutStore.getState().previewVisible).toBe(visible);
  });
  beforeEach(resetStores);
  afterEach(() => {
    browserOpenLinksIn.set('preview');
    browserOpenLinksInBackground.set(false);
    proxyPort.set(null);
    invoke.mockClear();
    useLayoutStore.getState().closeSettings();
  });

  it('routes links to the system browser without a mounted preview', async () => {
    browserOpenLinksIn.set('external');
    useLayoutStore.getState().openSettings();
    invoke.mockImplementationOnce(async () => {
      expect(useLayoutStore.getState().settingsOpen).toBe(false);
    });
    await openUrlInPreviewPanel('https://example.com/');
    expect(invoke).toHaveBeenCalledWith('preview_open_in_browser', { url: 'https://example.com/' });
    expect(get(previewTabs)).toHaveLength(1);
  });

  it('opens links in the Electron preview even with a saved system browser preference', async () => {
    const electron = vi.spyOn(runtime, 'isElectronRuntime').mockReturnValue(true);
    try {
      browserOpenLinksIn.set('external');
      proxyPort.set(12345);
      await openUrlInPreviewPanel('https://example.com/');
      expect(invoke).not.toHaveBeenCalledWith('preview_open_in_browser', expect.anything());
      expect(get(currentUrl)).toBe('https://example.com/');
      expect(useLayoutStore.getState().previewVisible).toBe(true);
    } finally {
      electron.mockRestore();
    }
  });

  it('opens a background tab without replacing the active page', async () => {
    browserOpenLinksInBackground.set(true);
    proxyPort.set(7234);
    await openUrlInPreviewPanel('https://example.com/');
    expect(getActiveTab().id).toBe('test-tab-1');
    expect(get(currentUrl)).toBe('/');
    expect(get(previewTabs).at(-1)?.url).toBe('https://example.com/');
  });

  it('dismisses Settings and reveals its links even with background tabs enabled', async () => {
    browserOpenLinksInBackground.set(true);
    proxyPort.set(7234);
    useLayoutStore.getState().openSettings('browser');
    await openUrlInPreviewPanel('https://example.com/');
    expect(get(currentUrl)).toBe('https://example.com/');
    expect(useLayoutStore.getState()).toMatchObject({
      settingsOpen: false, settingsBrowserHandoff: true, previewVisible: true,
    });
    useLayoutStore.getState().openSettings();
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsBrowserHandoff: false });
  });

  it('opens a visual in the app when the explicit in-app action is used', async () => {
    browserOpenLinksIn.set('external');
    browserOpenLinksInBackground.set(true);
    proxyPort.set(7234);
    const visual = 'http://127.0.0.1:8080/check.html';
    await openUrlInPreviewPanel(visual, { inApp: true });
    expect(invoke).not.toHaveBeenCalledWith('preview_open_in_browser', { url: visual });
    expect(get(currentUrl)).toBe(visual);
  });

  it('gives a link its own tab instead of replacing the open page', async () => {
    proxyPort.set(7234);
    // The empty starting tab is filled rather than left behind.
    await openUrlInPreviewPanel('https://first.example/');
    expect(get(previewTabs)).toHaveLength(1);

    await openUrlInPreviewPanel('https://second.example/');
    expect(get(previewTabs).map((tab) => tab.url)).toEqual(['https://first.example/', 'https://second.example/']);
    expect(get(currentUrl)).toBe('https://second.example/');

    // Clicking the link already on screen does not duplicate it.
    await openUrlInPreviewPanel('https://second.example/');
    expect(get(previewTabs)).toHaveLength(2);
  });

  it('opens an isolated new tab with its own partition without overwriting the current tab', async () => {
    proxyPort.set(7234);
    await openUrlInPreviewPanel('https://user-page.example/');
    expect(get(previewTabs)).toHaveLength(1);

    await openUrlInPreviewPanel(BLANK_PREVIEW_URL, {
      inApp: true,
      newTab: true,
      partition: 'spacron-bot-run-1',
    });
    const tabs = get(previewTabs);
    expect(tabs).toHaveLength(2);
    expect(tabs[0].url).toBe('https://user-page.example/');
    expect(tabs[0].partition).toBeUndefined();
    expect(tabs[1].url).toBe(BLANK_PREVIEW_URL);
    expect(tabs[1].partition).toBe('spacron-bot-run-1');
    expect(get(activePreviewTabId)).toBe(tabs[1].id);
  });

  it('shows a No Project chat tab in the sidebar without a spare empty tab', async () => {
    proxyPort.set(7234);
    useLayoutStore.getState().applyLayoutState({ previewVisible: false });
    await openUrlInPreviewPanel(BLANK_PREVIEW_URL, {
      inApp: true, newTab: true, partition: 'spacron-chat-1', snapToSidebar: true,
    });
    expect(get(previewTabs).map((tab) => tab.partition)).toEqual(['spacron-chat-1']);
    expect(get(activePreviewTabId)).toBe(get(previewTabs)[0].id);
    expect(useLayoutStore.getState().previewVisible).toBe(true);
  });

  it('allows cold-start about:blank with snapToSidebar without duplicating the initial tab', async () => {
    proxyPort.set(7234);
    useLayoutStore.getState().applyLayoutState({ previewVisible: true, previewDocked: false });

    await openUrlInPreviewPanel(BLANK_PREVIEW_URL, {
      inApp: true,
      snapToSidebar: true,
    });

    expect(get(previewTabs)).toHaveLength(1);
    expect(get(previewTabs)[0].url).toBe(BLANK_PREVIEW_URL);
    expect(useLayoutStore.getState()).toMatchObject({
      previewVisible: true,
      previewDocked: true,
    });
  });

  it('snaps Preview back to the right sidebar via revealPreviewInSidebar without altering tabs', async () => {
    proxyPort.set(7234);
    await openUrlInPreviewPanel('https://user-page.example/');
    useLayoutStore.getState().applyLayoutState({ previewVisible: false, previewDocked: false });
    useLayoutStore.getState().openSettings();

    await revealPreviewInSidebar();

    expect(get(previewTabs).map((t) => t.url)).toEqual(['https://user-page.example/']);
    expect(useLayoutStore.getState()).toMatchObject({
      previewVisible: true,
      previewDocked: true,
      settingsOpen: false,
      settingsBrowserHandoff: true,
    });
  });

  it('selects the agent tab when revealing Preview', async () => {
    const agentTab = createPreviewBrowserTab('http://localhost:3000/');
    createPreviewBrowserTab('https://user-page.example/');

    await revealPreviewInSidebar(agentTab);

    expect(get(activePreviewTabId)).toBe(agentTab);
    expect(get(previewTabs).find((tab) => tab.id === agentTab)?.url).toBe('http://localhost:3000/');
  });
});

/**
 * Create a fresh singleton state for each test.
 * We reset the previewTabs and activePreviewTabId stores to a single initial tab.
 * Also resets the currentUrl private writable through the public setter.
 */
function resetStores() {
  const freshTab: PreviewTab = {
    id: 'test-tab-1',
    title: 'New Tab',
    url: '/',
    history: ['/'],
    historyIndex: 0,
  };
  previewTabs.set([freshTab]);
  activePreviewTabId.set(freshTab.id);
  currentUrl.set('/');
}

function getActiveTab(): PreviewTab {
  const tabs = get(previewTabs);
  const activeId = get(activePreviewTabId);
  return tabs.find((t) => t.id === activeId)!;
}

describe('preview navigation', () => {
  beforeEach(() => {
    resetStores();
  });

  describe('initial state', () => {
    it('starts at root with no back or forward history', () => {
      const tab = getActiveTab();
      expect(tab.url).toBe('/');
      expect(tab.history).toEqual(['/']);
      expect(tab.historyIndex).toBe(0);
      expect(tab.historyIndex).toBe(0);
      expect(tab.historyIndex <= 0).toBe(true);
      expect(tab.historyIndex >= tab.history.length - 1).toBe(true);
    });

    it('keeps home/root markers out of the address bar', () => {
      expect(previewAddressBarValue('/')).toBe('');
      expect(previewAddressBarValue(BLANK_PREVIEW_URL)).toBe('');
      expect(previewAddressBarValue(' / ')).toBe('');
      expect(previewAddressBarValue('ABOUT:BLANK')).toBe('');
      expect(previewAddressBarValue('https://example.com/')).toBe('https://example.com');
      expect(previewAddressBarValue('https://example.com/?q=search#results')).toBe('https://example.com?q=search#results');
      expect(previewAddressBarValue('/docs')).toBe('/docs');
      expect(previewAddressBarValue('/docs/')).toBe('/docs/');
      expect(previewAddressBarValue('https://example.com')).toBe('https://example.com');
    });
  });

  describe('navigatePreviewTab', () => {
    it('adds a new URL to the history', () => {
      navigatePreviewTab('/new-page');
      const tab = getActiveTab();
      expect(tab.url).toBe('/new-page');
      expect(tab.history).toEqual(['/', '/new-page']);
      expect(tab.historyIndex).toBe(1);
    });

    it('updates currentUrl to the new URL', () => {
      let url = '';
      const unsub = currentUrl.subscribe((v) => (url = v));
      navigatePreviewTab('/about');
      expect(url).toBe('/about');
      unsub();
    });

    it('navigating to the same URL does not duplicate history', () => {
      navigatePreviewTab('/same');
      navigatePreviewTab('/same');
      const tab = getActiveTab();
      expect(tab.history).toEqual(['/', '/same']);
      expect(tab.historyIndex).toBe(1);
    });

    it('truncates forward history when navigating after going back', () => {
      navigatePreviewTab('/page1');
      navigatePreviewTab('/page2');
      navigatePreviewTab('/page3');

      // Go back twice → at /page1
      goBackPreviewTab();
      goBackPreviewTab();

      // Navigate to a new branch
      navigatePreviewTab('/branch');

      const tab = getActiveTab();
      expect(tab.url).toBe('/branch');
      expect(tab.history).toEqual(['/', '/page1', '/branch']);
      expect(tab.historyIndex).toBe(2);

      // Forward should not be available
      expect(tab.historyIndex >= tab.history.length - 1).toBe(true);
    });
  });

  describe('commitInternalNavigation (in-iframe navigations)', () => {
    it('records history like a normal navigation', () => {
      commitInternalNavigation('/page-a');
      const tab = getActiveTab();
      expect(tab.url).toBe('/page-a');
      expect(tab.history).toEqual(['/', '/page-a']);
      expect(tab.historyIndex).toBe(1);
    });

    it('does NOT change loadUrl, so the iframe is not reloaded', () => {
      navigatePreviewTab('https://html.duckduckgo.com/html/?q=cats'); // explicit load
      expect(getActiveTab().loadUrl).toBe('https://html.duckduckgo.com/html/?q=cats');

      // User searches again from DuckDuckGo's own box — the iframe navigates
      // itself and we only record it.
      commitInternalNavigation('https://html.duckduckgo.com/html/?q=dogs');
      const tab = getActiveTab();
      expect(tab.url).toBe('https://html.duckduckgo.com/html/?q=dogs');
      // loadUrl stays on the previously-loaded page (no reload).
      expect(tab.loadUrl).toBe('https://html.duckduckgo.com/html/?q=cats');
    });

    it('Back returns to the in-iframe page, not the "/" main menu', () => {
      // 1. From the "/" placeholder the user opens a search (explicit load).
      navigatePreviewTab('https://html.duckduckgo.com/html/?q=cats');
      // 2. Searches again from the page's own box (iframe-driven).
      commitInternalNavigation('https://html.duckduckgo.com/html/?q=dogs');

      // 3. Back → the first search, NOT "/".
      goBackPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('https://html.duckduckgo.com/html/?q=cats');
      // Back re-drives loadUrl so the iframe actually loads the page.
      expect(tab.loadUrl).toBe('https://html.duckduckgo.com/html/?q=cats');
      expect(tab.historyIndex).toBe(1);
    });
  });

  describe('goBackPreviewTab', () => {
    it('goes back one step in history', () => {
      navigatePreviewTab('/page1');
      navigatePreviewTab('/page2');

      goBackPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('/page1');
      expect(tab.historyIndex).toBe(1);
    });

    it('can go forward again after going back', () => {
      navigatePreviewTab('/page1');
      navigatePreviewTab('/page2');

      goBackPreviewTab();
      goForwardPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('/page2');
      expect(tab.historyIndex).toBe(2);
    });

    it('is a no-op when already at the beginning of history', () => {
      // Already at index 0
      goBackPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('/');
      expect(tab.historyIndex).toBe(0);
    });

    it('stays at root when going back from a single-entry history', () => {
      navigatePreviewTab('/other');
      goBackPreviewTab();

      let tab = getActiveTab();
      expect(tab.url).toBe('/');
      expect(tab.historyIndex).toBe(0);

      // Already at the start — go back again should be a no-op
      goBackPreviewTab();
      tab = getActiveTab();
      expect(tab.url).toBe('/');
      expect(tab.historyIndex).toBe(0);
    });
  });

  describe('goForwardPreviewTab', () => {
    it('goes forward one step in history', () => {
      navigatePreviewTab('/page1');
      goBackPreviewTab();

      goForwardPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('/page1');
      expect(tab.historyIndex).toBe(1);
    });

    it('is a no-op when already at the end of history', () => {
      navigatePreviewTab('/page1');
      // At end — no forward available
      goForwardPreviewTab();
      const tab = getActiveTab();
      expect(tab.url).toBe('/page1');
      expect(tab.historyIndex).toBe(1);
    });
  });

  describe('back-and-forth integration', () => {
    it('traverses a multi-step history correctly', () => {
      navigatePreviewTab('/a');
      navigatePreviewTab('/b');
      navigatePreviewTab('/c');
      // History: ['/', '/a', '/b', '/c'], index=3, url='/c'

      // Back three steps: /c → /b → /a → /
      goBackPreviewTab();
      expect(getActiveTab().url).toBe('/b');
      goBackPreviewTab();
      expect(getActiveTab().url).toBe('/a');
      goBackPreviewTab();
      expect(getActiveTab().url).toBe('/');

      // Already at start — no-op
      goBackPreviewTab();
      expect(getActiveTab().url).toBe('/');

      // Forward: / → /a → /b → /c
      goForwardPreviewTab();
      expect(getActiveTab().url).toBe('/a');
      goForwardPreviewTab();
      expect(getActiveTab().url).toBe('/b');
      goForwardPreviewTab();
      expect(getActiveTab().url).toBe('/c');

      // Already at end — no-op
      goForwardPreviewTab();
      expect(getActiveTab().url).toBe('/c');
    });
  });

  describe('localhost full-URL history (Back/Forward regression)', () => {
    // Reproduces PreviewPanel.handleIframeLoad's local-dev branch. When the
    // iframe reports a path that already matches the active tab's current
    // (full localhost) URL, the component must NOT push a relative entry —
    // doing so would rewrite the entry and truncate the forward history.
    // `parseLocalPreviewUrl` here is the store twin of the component's
    // `parseLocalDevUrl`, and normalizeUrl() is the identity on full http URLs.
    function simulateLocalDevIframeLoad(loadedPath: string) {
      const tab = getActiveTab();
      const currentLocalDev = parseLocalPreviewUrl(tab.url);
      if (currentLocalDev && currentLocalDev.path === loadedPath) {
        return; // guard: page already current, skip push
      }
      // The component records iframe-driven navigations without reloading.
      commitInternalNavigation(loadedPath);
    }

    it('preserves forward history when going back to a typed-in localhost URL', () => {
      // 1. User types a full localhost URL; iframe load reports path "/"
      navigatePreviewTab('http://localhost:5173/');
      simulateLocalDevIframeLoad('/'); // guard skips → no rewrite

      // 2. User clicks a link → relative path is pushed
      simulateLocalDevIframeLoad('/about');

      let tab = getActiveTab();
      expect(tab.history).toEqual(['/', 'http://localhost:5173/', '/about']);
      expect(tab.historyIndex).toBe(2);

      // 3. Press Back → returns to the full-URL entry; iframe reloads "/"
      goBackPreviewTab();
      simulateLocalDevIframeLoad('/'); // guard skips → forward history intact

      tab = getActiveTab();
      expect(tab.url).toBe('http://localhost:5173/');
      expect(tab.history).toEqual(['/', 'http://localhost:5173/', '/about']);
      expect(tab.historyIndex).toBe(1);
      // Forward is still available
      expect(tab.historyIndex < tab.history.length - 1).toBe(true);

      // 4. Forward works
      goForwardPreviewTab();
      expect(getActiveTab().url).toBe('/about');
    });

    it('still pushes when the iframe genuinely navigates to a new path', () => {
      navigatePreviewTab('http://localhost:5173/');
      simulateLocalDevIframeLoad('/'); // matches → skip
      simulateLocalDevIframeLoad('/dashboard'); // new path → push

      const tab = getActiveTab();
      expect(tab.history).toEqual(['/', 'http://localhost:5173/', '/dashboard']);
      expect(tab.historyIndex).toBe(2);
    });
  });

  describe('multiple tabs', () => {
    it('creates ordinary new tabs on the preview home page', () => {
      navigatePreviewTab('https://example.com/docs');

      const homeTabId = createPreviewBrowserTab();
      const homeTab = get(previewTabs).find((tab) => tab.id === homeTabId)!;

      expect(get(activePreviewTabId)).toBe(homeTabId);
      expect(get(currentUrl)).toBe('/');
      expect(homeTab.url).toBe('/');
      expect(homeTab.loadUrl).toBe('/');
      expect(homeTab.history).toEqual(['/']);
    });

    it('creates blank browser tabs without inheriting the active tab URL', () => {
      navigatePreviewTab('https://example.com/docs');

      const blankTabId = createBlankPreviewBrowserTab();
      const tabs = get(previewTabs);
      const firstTab = tabs.find((t) => t.id === 'test-tab-1')!;
      const blankTab = tabs.find((t) => t.id === blankTabId)!;

      expect(get(activePreviewTabId)).toBe(blankTabId);
      expect(getActiveTab()).toBe(blankTab);
      expect(get(currentUrl)).toBe(BLANK_PREVIEW_URL);
      expect(firstTab.url).toBe('https://example.com/docs');
      expect(firstTab.history).toEqual(['/', 'https://example.com/docs']);
      expect(blankTab.url).toBe(BLANK_PREVIEW_URL);
      expect(blankTab.history).toEqual([BLANK_PREVIEW_URL]);
    });

    it('keeps a blank tab history isolated after navigation', () => {
      navigatePreviewTab('/from-tab1');
      const blankTabId = createBlankPreviewBrowserTab();

      navigatePreviewTab('/from-blank-tab');

      const tabs = get(previewTabs);
      const firstTab = tabs.find((t) => t.id === 'test-tab-1')!;
      const blankTab = tabs.find((t) => t.id === blankTabId)!;

      expect(firstTab.history).toEqual(['/', '/from-tab1']);
      expect(firstTab.historyIndex).toBe(1);
      expect(blankTab.history).toEqual([BLANK_PREVIEW_URL, '/from-blank-tab']);
      expect(blankTab.historyIndex).toBe(1);
    });

    it('navigation only affects the active tab', () => {
      // Create a second tab
      const tab2: PreviewTab = {
        id: 'test-tab-2',
        title: 'New Tab',
        url: '/',
        history: ['/'],
        historyIndex: 0,
      };
      previewTabs.update((tabs) => [...tabs, tab2]);

      // Navigate on tab1 (active)
      navigatePreviewTab('/from-tab1');

      // Switch to tab2
      activePreviewTabId.set(tab2.id);

      // Navigate on tab2
      navigatePreviewTab('/from-tab2');

      // Verify tab1 is untouched
      const tabs = get(previewTabs);
      const t1 = tabs.find((t) => t.id === 'test-tab-1')!;
      expect(t1.history).toEqual(['/', '/from-tab1']);
      expect(t1.historyIndex).toBe(1);

      // Verify tab2 is correct
      const t2 = tabs.find((t) => t.id === 'test-tab-2')!;
      expect(t2.history).toEqual(['/', '/from-tab2']);
      expect(t2.historyIndex).toBe(1);
    });
  });

  describe('local file preview URLs', () => {
    it('parses a /local-file?path= URL into file path and query', () => {
      const filePath = 'C:\\Users\\sam\\Real Projects\\site\\index.html';
      const url = `http://127.0.0.1:54321/local-file?path=${encodeURIComponent(filePath)}`;
      const parsed = parseLocalFilePreviewUrl(url);
      expect(parsed).not.toBeNull();
      expect(parsed!.filePath).toBe(filePath);
      // search preserves the encoded query so the URL can be rebuilt verbatim
      // against a different (current) proxy port.
      expect(`http://127.0.0.1:99999/local-file${parsed!.search}`).toContain(
        encodeURIComponent(filePath)
      );
    });

    it('rejects non-local-file URLs', () => {
      expect(parseLocalFilePreviewUrl('http://127.0.0.1:5173/app')).toBeNull();
      expect(parseLocalFilePreviewUrl('http://127.0.0.1:54321/local-file')).toBeNull(); // no path param
      expect(parseLocalFilePreviewUrl('https://example.com/local-file?path=x')).toBeNull(); // not loopback
      expect(parseLocalFilePreviewUrl('not a url')).toBeNull();
    });

    it('titles a local file tab with the file name', () => {
      const filePath = 'C:\\Users\\sam\\projects\\site\\index.html';
      navigatePreviewTab(
        `http://127.0.0.1:54321/local-file?path=${encodeURIComponent(filePath)}`
      );
      expect(getActiveTab().title).toBe('index.html');
    });
  });
});

describe('background tab navigation isolation', () => {
  beforeEach(resetStores);

  it('keeps background navigation and redirects out of the selected tab', () => {
    const backgroundId = get(activePreviewTabId);
    navigatePreviewTab('https://first.example/start');
    createPreviewBrowserTab('https://second.example/');
    const selectedId = get(activePreviewTabId);
    const selectedBefore = get(previewTabs).find((tab) => tab.id === selectedId);

    commitInternalNavigation('https://first.example/next', backgroundId);
    replaceCurrentNavigation('https://first.example/redirected', backgroundId);

    expect(get(currentUrl)).toBe('https://second.example/');
    expect(get(previewTabs).find((tab) => tab.id === selectedId)).toEqual(selectedBefore);
    const background = get(previewTabs).find((tab) => tab.id === backgroundId)!;
    expect(background.url).toBe('https://first.example/redirected');
    expect(background.loadUrl).toBe('https://first.example/start');
    expect(background.history.at(-1)).toBe('https://first.example/redirected');

    commitInternalNavigation('https://closed.example/', 'closed-tab');
    expect(get(currentUrl)).toBe('https://second.example/');
  });
});
