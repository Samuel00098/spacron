import { beforeEach, describe, expect, it } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  activeBotBrowserTabId,
  botBrowserOpen,
  botBrowserTabs,
  botBrowserWidth,
  closeAllBotBrowserTabs,
  closeBotBrowserTab,
  isBotPartition,
  navigateBotBrowserTab,
  openBotBrowserTab,
  openOrFocusBotBrowserUrl,
  openOrShowBotBrowser,
  resetBotBrowserState,
  selectBotBrowserTab,
  setBotBrowserOpen,
  setBotBrowserWidth,
  updateBotBrowserTabLoading,
  updateBotBrowserTabNav,
} from './botBrowser';

describe('botBrowser store', () => {
  beforeEach(() => {
    resetBotBrowserState();
  });

  it('opens another path in the same bot site tab before using a blank tab', () => {
    const opts = { partition: 'spacron-bot-scout' };
    const id = openBotBrowserTab('https://example.com/start', opts);
    openBotBrowserTab('about:blank', opts);
    expect(openOrFocusBotBrowserUrl('https://example.com/docs', opts)).toBe(id);
    expect(get(activeBotBrowserTabId)).toBe(id);
    expect(get(botBrowserTabs).map(t => t.url)).toEqual(['https://example.com/docs', 'about:blank']);
  });

  it('recognises only spacron-bot-* partitions as bot partitions', () => {
    expect(isBotPartition('spacron-bot-run-123')).toBe(true);
    expect(isBotPartition('persist:spacron-browser')).toBe(false);
    expect(isBotPartition('')).toBe(false);
    expect(isBotPartition(undefined)).toBe(false);
  });

  it('opens isolated bot tabs without touching project preview state and tracks active selection', () => {
    const id1 = openBotBrowserTab('about:blank', {
      partition: 'spacron-bot-run-1',
      botName: 'Research Bot',
    });
    expect(get(botBrowserOpen)).toBe(true);
    expect(get(activeBotBrowserTabId)).toBe(id1);
    expect(get(botBrowserTabs)).toHaveLength(1);
    expect(get(botBrowserTabs)[0]).toMatchObject({
      id: id1,
      url: 'about:blank',
      title: 'Research Bot',
      partition: 'spacron-bot-run-1',
      botName: 'Research Bot',
    });

    const id2 = openBotBrowserTab('https://example.com/docs', {
      partition: 'spacron-bot-run-2',
      botName: 'Signup Bot',
    });
    expect(get(activeBotBrowserTabId)).toBe(id2);
    expect(get(botBrowserTabs).map((t) => t.id)).toEqual([id1, id2]);

    selectBotBrowserTab(id1);
    expect(get(activeBotBrowserTabId)).toBe(id1);

    updateBotBrowserTabNav(id1, 'https://news.ycombinator.com', 'Hacker News');
    updateBotBrowserTabLoading(id1, false, { canGoBack: true, canGoForward: false });
    expect(get(botBrowserTabs)[0]).toMatchObject({
      url: 'https://news.ycombinator.com',
      title: 'Hacker News',
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
    });
  });

  it('normalizes manual navigation and bumps navNonce', () => {
    const id = openBotBrowserTab('about:blank', { partition: 'spacron-bot-run-1' });
    navigateBotBrowserTab(id, 'example.com/login');
    expect(get(botBrowserTabs)[0]).toMatchObject({
      url: 'https://example.com/login',
      navNonce: 1,
    });

    navigateBotBrowserTab(id, 'localhost:3000/app');
    expect(get(botBrowserTabs)[0]).toMatchObject({
      url: 'http://localhost:3000/app',
      navNonce: 2,
    });
  });

  it('closes tabs cleanly and closes the dock when the last tab is removed', () => {
    const id1 = openBotBrowserTab('https://a.example', { partition: 'spacron-bot-run-1' });
    const id2 = openBotBrowserTab('https://b.example', { partition: 'spacron-bot-run-2' });

    closeBotBrowserTab(id2);
    expect(get(botBrowserTabs).map((t) => t.id)).toEqual([id1]);
    expect(get(activeBotBrowserTabId)).toBe(id1);
    expect(get(botBrowserOpen)).toBe(true);

    // Collapsing preserves tabs so running webviews stay alive.
    setBotBrowserOpen(false);
    expect(get(botBrowserOpen)).toBe(false);
    expect(get(botBrowserTabs)).toHaveLength(1);

    setBotBrowserOpen(true);
    expect(get(botBrowserOpen)).toBe(true);

    closeBotBrowserTab(id1);
    expect(get(botBrowserTabs)).toHaveLength(0);
    expect(get(activeBotBrowserTabId)).toBeNull();
    expect(get(botBrowserOpen)).toBe(false);

    // Cannot open when empty.
    setBotBrowserOpen(true);
    expect(get(botBrowserOpen)).toBe(false);
  });

  it('clamps pane width and supports closeAllBotBrowserTabs', () => {
    setBotBrowserWidth(100);
    expect(get(botBrowserWidth)).toBe(320);
    setBotBrowserWidth(5000);
    expect(get(botBrowserWidth)).toBe(920);
    setBotBrowserWidth(540);
    expect(get(botBrowserWidth)).toBe(540);

    openBotBrowserTab('https://a.example', { partition: 'spacron-bot-run-1' });
    openBotBrowserTab('https://b.example', { partition: 'spacron-bot-run-2' });
    closeAllBotBrowserTabs();
    expect(get(botBrowserTabs)).toHaveLength(0);
    expect(get(botBrowserOpen)).toBe(false);
  });

  it('focuses an already-open page instead of opening a duplicate tab, and reuses blank tabs', () => {
    const blankId = openBotBrowserTab('about:blank', { partition: 'spacron-bot-1', botName: 'Scout' });
    const reused = openOrFocusBotBrowserUrl('https://Example.COM/guide/', {
      partition: 'spacron-bot-1',
      botName: 'Scout',
    });
    expect(reused).toBe(blankId);
    expect(get(botBrowserTabs)).toHaveLength(1);
    const nonceAfterLoad = get(botBrowserTabs)[0].navNonce;

    // Opening a second different URL creates a second tab.
    const secondId = openOrFocusBotBrowserUrl('https://other.example/page', {
      partition: 'spacron-bot-1',
      botName: 'Scout',
    });
    expect(secondId).not.toBe(blankId);
    expect(get(botBrowserTabs)).toHaveLength(2);
    expect(get(activeBotBrowserTabId)).toBe(secondId);

    // Hide the pane, then click the first URL again (with normalized casing/slash):
    // it focuses the existing tab and shows the browser without adding or reloading.
    setBotBrowserOpen(false);
    const focused = openOrFocusBotBrowserUrl('https://example.com:443/guide', {
      partition: 'spacron-bot-2',
      botName: 'Scout',
    });
    expect(focused).toBe(blankId);
    expect(get(botBrowserTabs)).toHaveLength(2);
    expect(get(activeBotBrowserTabId)).toBe(blankId);
    expect(get(botBrowserOpen)).toBe(true);
    expect(get(botBrowserTabs)[0].navNonce).toBe(nonceAfterLoad);
  });

  it('opens a fresh blank tab when openOrShowBotBrowser is called with no tabs', () => {
    openOrShowBotBrowser({ partition: 'spacron-bot-helper', botName: 'Helper' });
    expect(get(botBrowserTabs)).toHaveLength(1);
    expect(get(botBrowserTabs)[0]).toMatchObject({
      url: 'about:blank',
      partition: 'spacron-bot-helper',
      botName: 'Helper',
    });
    expect(get(botBrowserOpen)).toBe(true);
  });
});
