import { beforeEach, describe, expect, it } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  activeStandaloneBrowserTabId,
  closeAllStandaloneBrowserTabs,
  closeStandaloneBrowserTab,
  isStandaloneChatPartition,
  MAX_STANDALONE_BROWSER_WIDTH,
  MIN_STANDALONE_BROWSER_WIDTH,
  navigateStandaloneBrowserTab,
  openOrFocusStandaloneBrowserUrl,
  openOrShowStandaloneBrowser,
  openStandaloneBrowserTab,
  resetStandaloneBrowserState,
  selectStandaloneBrowserTab,
  setStandaloneBrowserOpen,
  setStandaloneBrowserWidth,
  standaloneBrowserOpen,
  standaloneBrowserTabs,
  standaloneBrowserWidth,
  updateStandaloneBrowserTabLoading,
  updateStandaloneBrowserTabNav,
} from './standaloneBrowser';

describe('standaloneBrowser store', () => {
  beforeEach(() => {
    resetStandaloneBrowserState();
  });

  it('recognizes standalone chat partitions only', () => {
    expect(isStandaloneChatPartition('spacron-chat-abc')).toBe(true);
    expect(isStandaloneChatPartition('spacron-bot-123')).toBe(false);
    expect(isStandaloneChatPartition('persist:spacron-browser')).toBe(false);
    expect(isStandaloneChatPartition(undefined)).toBe(false);
  });

  it('opens tabs in isolated partitions, activates them, and opens the pane', () => {
    const id = openStandaloneBrowserTab('https://www.example.com/docs', {
      partition: 'spacron-chat-1',
      chatName: 'Codex',
    });

    expect(id.startsWith('chat-tab-')).toBe(true);
    expect(get(standaloneBrowserOpen)).toBe(true);
    expect(get(activeStandaloneBrowserTabId)).toBe(id);
    expect(get(standaloneBrowserTabs)).toEqual([
      expect.objectContaining({
        id,
        url: 'https://www.example.com/docs',
        title: 'example.com',
        partition: 'spacron-chat-1',
        chatName: 'Codex',
        isLoading: true,
      }),
    ]);
  });

  it('creates a blank tab when opened manually with no existing tabs', () => {
    openOrShowStandaloneBrowser({ partition: 'spacron-chat-manual', chatName: 'Chat' });
    expect(get(standaloneBrowserOpen)).toBe(true);
    expect(get(standaloneBrowserTabs)).toHaveLength(1);
    expect(get(standaloneBrowserTabs)[0].url).toBe('about:blank');
  });

  it('supports switching, navigating, updating metadata, and closing tabs', () => {
    const first = openStandaloneBrowserTab('https://a.test', { partition: 'spacron-chat-1', chatName: 'Chat A' });
    const second = openStandaloneBrowserTab('https://b.test', { partition: 'spacron-chat-2', chatName: 'Chat B' });

    selectStandaloneBrowserTab(first);
    expect(get(activeStandaloneBrowserTabId)).toBe(first);

    navigateStandaloneBrowserTab(first, 'news.ycombinator.com');
    expect(get(standaloneBrowserTabs)[0]).toMatchObject({
      url: 'https://news.ycombinator.com',
      navNonce: 1,
    });

    updateStandaloneBrowserTabNav(first, 'https://news.ycombinator.com/', 'Hacker News');
    updateStandaloneBrowserTabLoading(first, false, { canGoBack: true, canGoForward: false });
    expect(get(standaloneBrowserTabs)[0]).toMatchObject({
      title: 'Hacker News',
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
    });

    closeStandaloneBrowserTab(first);
    expect(get(activeStandaloneBrowserTabId)).toBe(second);
    expect(get(standaloneBrowserOpen)).toBe(true);

    closeAllStandaloneBrowserTabs();
    expect(get(standaloneBrowserTabs)).toEqual([]);
    expect(get(activeStandaloneBrowserTabId)).toBeNull();
    expect(get(standaloneBrowserOpen)).toBe(false);
  });

  it('keeps the pane closed when there are no tabs and clamps width', () => {
    setStandaloneBrowserOpen(true);
    expect(get(standaloneBrowserOpen)).toBe(false);

    setStandaloneBrowserWidth(100);
    expect(get(standaloneBrowserWidth)).toBe(MIN_STANDALONE_BROWSER_WIDTH);
    setStandaloneBrowserWidth(4000);
    expect(get(standaloneBrowserWidth)).toBe(MAX_STANDALONE_BROWSER_WIDTH);
  });

  it('focuses an already-open page instead of opening a duplicate tab, and reuses blank tabs', () => {
    openOrShowStandaloneBrowser({ partition: 'spacron-chat-1', chatName: 'Research' });
    const blankId = get(standaloneBrowserTabs)[0].id;

    const reused = openOrFocusStandaloneBrowserUrl('https://example.com/restaurants/', {
      partition: 'spacron-chat-1',
      chatName: 'Research',
    });
    expect(reused).toBe(blankId);
    expect(get(standaloneBrowserTabs)).toHaveLength(1);
    const nonceAfterLoad = get(standaloneBrowserTabs)[0].navNonce;

    const secondId = openOrFocusStandaloneBrowserUrl('https://example.com/restaurants?city=lagos', {
      partition: 'spacron-chat-1',
      chatName: 'Research',
    });
    expect(secondId).not.toBe(blankId);
    expect(get(standaloneBrowserTabs)).toHaveLength(2);

    setStandaloneBrowserOpen(false);
    const focused = openOrFocusStandaloneBrowserUrl('https://EXAMPLE.com/restaurants', {
      partition: 'spacron-chat-1',
      chatName: 'Research',
    });
    expect(focused).toBe(blankId);
    expect(get(standaloneBrowserTabs)).toHaveLength(2);
    expect(get(activeStandaloneBrowserTabId)).toBe(blankId);
    expect(get(standaloneBrowserOpen)).toBe(true);
    expect(get(standaloneBrowserTabs)[0].navNonce).toBe(nonceAfterLoad);
  });
});
