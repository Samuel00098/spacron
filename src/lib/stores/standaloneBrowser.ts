import { writable, get } from '$lib/stores/storeCompat';
import { browserAddressTarget, canonicalizeBrowserUrl } from '$lib/services/browser-search';
import { browserSearchEngine } from '$lib/stores/settings';

export const STANDALONE_CHAT_PARTITION_PREFIX = 'spacron-chat-';
export const DEFAULT_STANDALONE_BROWSER_WIDTH = 500;
export const MIN_STANDALONE_BROWSER_WIDTH = 320;
export const MAX_STANDALONE_BROWSER_WIDTH = 920;

const WIDTH_STORAGE_KEY = 'spacron:standalone-browser-width';

export interface StandaloneBrowserTab {
  id: string;
  url: string;
  title: string;
  partition: string;
  chatName?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  navNonce: number;
}

export function isStandaloneChatPartition(partition?: string | null): boolean {
  return Boolean(partition && partition.startsWith(STANDALONE_CHAT_PARTITION_PREFIX));
}

function deriveChatTabTitle(url: string, chatName?: string): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed === 'about:blank') {
    return chatName || 'Chat Browser';
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.host.replace(/^www\./i, '');
    return host || chatName || 'Chat Browser';
  } catch {
    return chatName || 'Chat Browser';
  }
}

function clampWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_STANDALONE_BROWSER_WIDTH;
  return Math.max(
    MIN_STANDALONE_BROWSER_WIDTH,
    Math.min(MAX_STANDALONE_BROWSER_WIDTH, Math.round(width)),
  );
}

function loadSavedWidth(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_STANDALONE_BROWSER_WIDTH;
    const raw = localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_STANDALONE_BROWSER_WIDTH;
    return clampWidth(Number(raw));
  } catch {
    return DEFAULT_STANDALONE_BROWSER_WIDTH;
  }
}

let tabCounter = 1;
function nextStandaloneTabId(): string {
  return `chat-tab-${Date.now()}-${tabCounter++}`;
}

/**
 * Global, project-independent store for Standalone Chat's dedicated browser pane.
 *
 * Kept completely separate from `preview.ts`, `workspace.ts`, and `botBrowser.ts` so:
 * - Switching to a project or Bots never unmounts a live Standalone Chat `<webview>`.
 * - Standalone Chat browsing never touches any project's Browser room (`previewDocked`)
 *   or persisted `previewTabs`, and never collides with Bots' browser tabs.
 */
export const standaloneBrowserTabs = writable<StandaloneBrowserTab[]>([]);
export const activeStandaloneBrowserTabId = writable<string | null>(null);
export const standaloneBrowserOpen = writable<boolean>(false);
export const standaloneBrowserWidth = writable<number>(loadSavedWidth());

export function openStandaloneBrowserTab(
  rawUrl: string,
  opts: { partition?: string; chatName?: string } = {},
): string {
  const url = rawUrl.trim() || 'about:blank';
  const partition =
    opts.partition?.trim() && isStandaloneChatPartition(opts.partition.trim())
      ? opts.partition.trim()
      : `${STANDALONE_CHAT_PARTITION_PREFIX}default`;
  const id = nextStandaloneTabId();
  const tab: StandaloneBrowserTab = {
    id,
    url,
    title: deriveChatTabTitle(url, opts.chatName),
    partition,
    chatName: opts.chatName,
    isLoading: url !== 'about:blank',
    canGoBack: false,
    canGoForward: false,
    navNonce: 0,
  };
  standaloneBrowserTabs.update((tabs) => [...tabs, tab]);
  activeStandaloneBrowserTabId.set(id);
  standaloneBrowserOpen.set(true);
  return id;
}

export function openOrFocusStandaloneBrowserUrl(
  rawUrl: string,
  opts: { partition?: string; chatName?: string } = {},
): string | null {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const targetKey = canonicalizeBrowserUrl(url);
  const tabs = get(standaloneBrowserTabs);
  const existing = tabs.find((tab) => canonicalizeBrowserUrl(tab.url) === targetKey);
  if (existing) {
    selectStandaloneBrowserTab(existing.id);
    return existing.id;
  }
  const activeId = get(activeStandaloneBrowserTabId);
  const blankTab =
    tabs.find((tab) => tab.id === activeId && tab.url === 'about:blank')
    ?? tabs.find((tab) => tab.url === 'about:blank');
  if (blankTab) {
    navigateStandaloneBrowserTab(blankTab.id, url);
    selectStandaloneBrowserTab(blankTab.id);
    return blankTab.id;
  }
  return openStandaloneBrowserTab(url, opts);
}

export function openOrShowStandaloneBrowser(opts: { partition?: string; chatName?: string } = {}): void {
  if (get(standaloneBrowserTabs).length === 0) {
    openStandaloneBrowserTab('about:blank', opts);
    return;
  }
  standaloneBrowserOpen.set(true);
}

export function selectStandaloneBrowserTab(tabId: string): void {
  const exists = get(standaloneBrowserTabs).some((t) => t.id === tabId);
  if (!exists) return;
  activeStandaloneBrowserTabId.set(tabId);
  standaloneBrowserOpen.set(true);
}

export function normalizeStandaloneUrl(input: string): string | null {
  return browserAddressTarget(input, get(browserSearchEngine), true);
}

export function navigateStandaloneBrowserTab(tabId: string, rawUrl: string): void {
  const url = normalizeStandaloneUrl(rawUrl);
  if (!url) return;
  standaloneBrowserTabs.update((tabs) =>
    tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            url,
            title: deriveChatTabTitle(url, tab.chatName),
            navNonce: tab.navNonce + 1,
          }
        : tab,
    ),
  );
}

export function updateStandaloneBrowserTabNav(tabId: string, url: string, title?: string): void {
  const trimmed = url.trim();
  standaloneBrowserTabs.update((tabs) =>
    tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      const nextUrl = trimmed || tab.url;
      const cleanTitle = title?.trim();
      return {
        ...tab,
        url: nextUrl,
        title:
          cleanTitle && cleanTitle !== 'about:blank'
            ? cleanTitle
            : deriveChatTabTitle(nextUrl, tab.chatName),
      };
    }),
  );
}

export function updateStandaloneBrowserTabLoading(
  tabId: string,
  isLoading: boolean,
  nav: { canGoBack: boolean; canGoForward: boolean },
): void {
  standaloneBrowserTabs.update((tabs) =>
    tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            isLoading,
            canGoBack: nav.canGoBack,
            canGoForward: nav.canGoForward,
          }
        : tab,
    ),
  );
}

export function closeStandaloneBrowserTab(tabId: string): void {
  const tabs = get(standaloneBrowserTabs);
  const idx = tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const remaining = tabs.filter((t) => t.id !== tabId);
  standaloneBrowserTabs.set(remaining);
  if (remaining.length === 0) {
    activeStandaloneBrowserTabId.set(null);
    standaloneBrowserOpen.set(false);
    return;
  }
  if (get(activeStandaloneBrowserTabId) === tabId) {
    const next = remaining[Math.min(idx, remaining.length - 1)];
    activeStandaloneBrowserTabId.set(next.id);
  }
}

export function closeAllStandaloneBrowserTabs(): void {
  standaloneBrowserTabs.set([]);
  activeStandaloneBrowserTabId.set(null);
  standaloneBrowserOpen.set(false);
}

export function setStandaloneBrowserOpen(open: boolean): void {
  if (open && get(standaloneBrowserTabs).length === 0) {
    standaloneBrowserOpen.set(false);
    return;
  }
  standaloneBrowserOpen.set(open);
}

export function setStandaloneBrowserWidth(width: number): void {
  const clamped = clampWidth(width);
  standaloneBrowserWidth.set(clamped);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
    }
  } catch {
    // ignore storage errors
  }
}

export function resetStandaloneBrowserState(): void {
  standaloneBrowserTabs.set([]);
  activeStandaloneBrowserTabId.set(null);
  standaloneBrowserOpen.set(false);
  standaloneBrowserWidth.set(DEFAULT_STANDALONE_BROWSER_WIDTH);
}
