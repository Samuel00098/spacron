import { writable, get } from '$lib/stores/storeCompat';
import { browserAddressTarget, canonicalizeBrowserUrl } from '$lib/services/browser-search';
import { browserSearchEngine } from '$lib/stores/settings';

export const BOT_PARTITION_PREFIX = 'spacron-bot-';
export const DEFAULT_BOT_BROWSER_WIDTH = 500;
export const MIN_BOT_BROWSER_WIDTH = 320;
export const MAX_BOT_BROWSER_WIDTH = 920;

const WIDTH_STORAGE_KEY = 'spacron:bot-browser-width';

export interface BotBrowserTab {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  partition: string;
  botName?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  navNonce: number;
}

export function isBotPartition(partition?: string | null): boolean {
  return Boolean(partition && partition.startsWith(BOT_PARTITION_PREFIX));
}

function deriveBotTabTitle(url: string, botName?: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed === 'about:blank') {
    return botName || 'Bot Browser';
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.host.replace(/^www\./i, '');
    return host || botName || 'Bot Browser';
  } catch {
    return botName || 'Bot Browser';
  }
}

function clampWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_BOT_BROWSER_WIDTH;
  return Math.max(MIN_BOT_BROWSER_WIDTH, Math.min(MAX_BOT_BROWSER_WIDTH, Math.round(width)));
}

function loadSavedWidth(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_BOT_BROWSER_WIDTH;
    const raw = localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_BOT_BROWSER_WIDTH;
    return clampWidth(Number(raw));
  } catch {
    return DEFAULT_BOT_BROWSER_WIDTH;
  }
}

let tabCounter = 1;
function nextBotTabId(): string {
  return `bot-tab-${Date.now()}-${tabCounter++}`;
}

/**
 * Global, project-independent store for visible bot browser tabs.
 *
 * Kept completely separate from `preview.ts` and `workspace.ts` so:
 * - Switching projects never unmounts a running visible bot's `<webview>`.
 * - A visible bot never flips a project's Browser room (`previewDocked`) or
 *   writes bot tabs into any project's persisted `previewTabs`.
 */
export const botBrowserTabs = writable<BotBrowserTab[]>([]);
export const activeBotBrowserTabId = writable<string | null>(null);
export const botBrowserOpen = writable<boolean>(false);
export const botBrowserWidth = writable<number>(loadSavedWidth());

export function openBotBrowserTab(
  rawUrl: string,
  opts: { partition: string; botName?: string },
): string {
  const url = rawUrl.trim() || 'about:blank';
  const id = nextBotTabId();
  const tab: BotBrowserTab = {
    id,
    url,
    title: deriveBotTabTitle(url, opts.botName),
    partition: opts.partition,
    botName: opts.botName,
    isLoading: url !== 'about:blank',
    canGoBack: false,
    canGoForward: false,
    navNonce: 0,
  };
  botBrowserTabs.update((tabs) => [...tabs, tab]);
  activeBotBrowserTabId.set(id);
  botBrowserOpen.set(true);
  return id;
}

export function openOrFocusBotBrowserUrl(
  rawUrl: string,
  opts: { partition: string; botName?: string },
): string | null {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const targetKey = canonicalizeBrowserUrl(url);
  const tabs = get(botBrowserTabs);
  const existing = tabs.find((tab) => canonicalizeBrowserUrl(tab.url) === targetKey);
  if (existing) {
    selectBotBrowserTab(existing.id);
    return existing.id;
  }
  const activeId = get(activeBotBrowserTabId);
  const ownTabs = tabs.filter((tab) => tab.partition === opts.partition);
  const siteTab = ownTabs.find((tab) => {
    try {
      return new URL(tab.url).origin === new URL(url).origin;
    } catch {
      return false;
    }
  });
  const reusable = siteTab
    ?? ownTabs.find((tab) => tab.id === activeId && tab.url === 'about:blank')
    ?? ownTabs.find((tab) => tab.url === 'about:blank');
  if (reusable) {
    navigateBotBrowserTab(reusable.id, url);
    selectBotBrowserTab(reusable.id);
    return reusable.id;
  }
  return openBotBrowserTab(url, opts);
}

export function openOrShowBotBrowser(opts: { partition?: string; botName?: string } = {}): void {
  if (get(botBrowserTabs).length === 0) {
    const partition =
      opts.partition?.trim() && isBotPartition(opts.partition.trim())
        ? opts.partition.trim()
        : `${BOT_PARTITION_PREFIX}default`;
    openBotBrowserTab('about:blank', { partition, botName: opts.botName });
    return;
  }
  botBrowserOpen.set(true);
}

export function selectBotBrowserTab(tabId: string): void {
  const exists = get(botBrowserTabs).some((t) => t.id === tabId);
  if (!exists) return;
  activeBotBrowserTabId.set(tabId);
  botBrowserOpen.set(true);
}

export function normalizeBotUrl(input: string): string | null {
  return browserAddressTarget(input, get(browserSearchEngine), true);
}

export function navigateBotBrowserTab(tabId: string, rawUrl: string): void {
  const url = normalizeBotUrl(rawUrl);
  if (!url) return;
  botBrowserTabs.update((tabs) =>
    tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            url,
            title: deriveBotTabTitle(url, tab.botName),
            navNonce: tab.navNonce + 1,
          }
        : tab,
    ),
  );
}

export function updateBotBrowserTabNav(tabId: string, url: string, title?: string): void {
  const trimmed = url.trim();
  botBrowserTabs.update((tabs) =>
    tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      const nextUrl = trimmed || tab.url;
      const cleanTitle = title?.trim();
      return {
        ...tab,
        url: nextUrl,
        title: cleanTitle && cleanTitle !== 'about:blank' ? cleanTitle : deriveBotTabTitle(nextUrl, tab.botName),
      };
    }),
  );
}

export function updateBotBrowserTabLoading(
  tabId: string,
  isLoading: boolean,
  nav: { canGoBack: boolean; canGoForward: boolean; favicon?: string },
): void {
  botBrowserTabs.update((tabs) =>
    tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            isLoading,
            favicon: nav.favicon,
            canGoBack: nav.canGoBack,
            canGoForward: nav.canGoForward,
          }
        : tab,
    ),
  );
}

export function closeBotBrowserTab(tabId: string): void {
  const tabs = get(botBrowserTabs);
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const remaining = tabs.filter((t) => t.id !== tabId);
  botBrowserTabs.set(remaining);
  if (remaining.length === 0) {
    activeBotBrowserTabId.set(null);
    botBrowserOpen.set(false);
    return;
  }
  if (get(activeBotBrowserTabId) === tabId) {
    const next = remaining[Math.min(idx, remaining.length - 1)];
    activeBotBrowserTabId.set(next.id);
  }
}

export function closeAllBotBrowserTabs(): void {
  botBrowserTabs.set([]);
  activeBotBrowserTabId.set(null);
  botBrowserOpen.set(false);
}

export function setBotBrowserOpen(open: boolean): void {
  if (open && get(botBrowserTabs).length === 0) {
    botBrowserOpen.set(false);
    return;
  }
  botBrowserOpen.set(open);
}

export function setBotBrowserWidth(width: number): void {
  const clamped = clampWidth(width);
  botBrowserWidth.set(clamped);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
    }
  } catch {
    // ignore storage errors
  }
}

export function resetBotBrowserState(): void {
  botBrowserTabs.set([]);
  activeBotBrowserTabId.set(null);
  botBrowserOpen.set(false);
  botBrowserWidth.set(DEFAULT_BOT_BROWSER_WIDTH);
}
