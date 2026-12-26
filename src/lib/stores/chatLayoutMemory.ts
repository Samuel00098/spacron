import type { ChatDiffRequest } from './chatDiffReview';
import {
  RIGHT_DRAWER_TOOLS,
  RIGHT_SIDEBAR_NAVIGATOR_TABS,
  sanitiseRightDrawerTool,
  sanitiseRightSidebarTab,
  type RightDrawerTool,
  type RightSidebarTab,
} from './layout';

const STORAGE_KEY = 'spacron.chatLayouts.v1';
const MAX_SAVED_CHATS = 200;

export interface ChatLayoutTab {
  id: string;
  surface: string;
  previewTabId?: string;
  sidePaneId?: number;
}

/** What the right sidebar looked like the last time a chat was on screen. */
export interface ChatLayout {
  open: boolean;
  expanded: boolean;
  tab: RightSidebarTab;
  tool: RightDrawerTool | null;
  tabs: ChatLayoutTab[];
  activeTabId: string | null;
  drawerWidth: number;
  wideDrawerWidth: number;
  activeFile: string | null;
}

type Stored = Record<string, ChatLayout & { updatedAt: number }>;

let cache: Stored | null = null;
// A diff request carries a callback, so it lasts for this session only.
const reviews = new Map<string, ChatDiffRequest>();

function readAll(): Stored {
  if (cache) return cache;
  cache = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    for (const [id, entry] of Object.entries((parsed ?? {}) as Stored)) {
      if (Array.isArray(entry?.tabs)) cache[id] = { ...entry, expanded: entry.expanded === true };
    }
  } catch {
    // Unreadable storage only means no remembered layouts.
  }
  return cache;
}

export function loadChatLayout(chatId: string): ChatLayout | null {
  return readAll()[chatId] ?? null;
}

/** Whether another chat's sidebar has this browser page, so closing it here must leave the page open. */
export function pageInOtherLayout(previewTabId: string, chatId: string | null): boolean {
  return Object.entries(readAll()).some(([id, layout]) =>
    id !== chatId && layout.tabs.some((tab) => tab.previewTabId === previewTabId));
}

/** A chat opened for the first time starts with its sidebar closed, not with the last chat's. */
export function newChatLayout(drawerWidth: number, wideDrawerWidth: number): ChatLayout {
  return {
    open: false, expanded: false, tab: 'files', tool: null, tabs: [], activeTabId: null, drawerWidth, wideDrawerWidth, activeFile: null,
  };
}

export function loadChatReview(chatId: string): ChatDiffRequest | null {
  return reviews.get(chatId) ?? null;
}

let pendingWrite: number | undefined;

function writeLayouts(): void {
  if (pendingWrite !== undefined) {
    window.cancelIdleCallback(pendingWrite);
    window.removeEventListener('pagehide', writeLayouts);
    pendingWrite = undefined;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // The in-memory copy still works for this session.
  }
}

export function saveChatLayout(chatId: string, layout: ChatLayout, review: ChatDiffRequest | null = null): void {
  if (review) reviews.set(chatId, review);
  else reviews.delete(chatId);
  const previous = readAll()[chatId];
  const entries = Object.entries({ ...readAll(), [chatId]: { ...layout, updatedAt: Date.now() } })
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_SAVED_CHATS);
  cache = Object.fromEntries(entries);
  // A thread switch can read the new size immediately. Let Chromium paint
  // the resized page before serializing up to 200 layouts on the UI thread.
  if (previous && previous.expanded !== layout.expanded && typeof requestIdleCallback === 'function') {
    if (pendingWrite === undefined) {
      window.addEventListener('pagehide', writeLayouts);
      pendingWrite = window.requestIdleCallback(writeLayouts, { timeout: 250 });
    }
    return;
  }
  writeLayouts();
}

/**
 * Fit a saved layout to what still exists: closed browser pages are dropped,
 * and side chats follow this chat's running ones rather than the ones saved.
 */
export function resolveChatLayout(
  saved: ChatLayout,
  sideTabs: readonly ChatLayoutTab[],
  previewTabIds: readonly string[],
): ChatLayout {
  const side = sideTabs.filter((tab) => tab.surface === 'sidechat');
  const seenReview = new Set<string>();
  let remappedActiveId = saved.activeTabId;
  const kept = saved.tabs.flatMap((tab) => {
    if (tab.surface === 'sidechat') return side.filter((live) => live.id === tab.id);
    if (tab.previewTabId && !previewTabIds.includes(tab.previewTabId)) return [];
    // Source Control merged into Diff ('review'): migrate legacy 'git' tabs and deduplicate.
    const normalizedSurface = tab.surface === 'git' ? 'review' : tab.surface;
    if (normalizedSurface === 'review') {
      const existingId = seenReview.values().next().value as string | undefined;
      if (existingId) {
        if (remappedActiveId === tab.id) remappedActiveId = existingId;
        return [];
      }
      seenReview.add(tab.id);
    }
    return [normalizedSurface === tab.surface ? tab : { ...tab, surface: normalizedSurface }];
  });
  const tabs = [...kept, ...side.filter((live) => !kept.some((tab) => tab.id === live.id))];
  const active = tabs.find((tab) => tab.id === remappedActiveId)
    ?? (remappedActiveId ? kept.at(-1) : undefined);
  const surface = active?.surface;

  // The layout stores must name the same surface as the active tab, or the
  // sidebar would follow them to another one.
  let tab = sanitiseRightSidebarTab(saved.tab);
  let tool = sanitiseRightDrawerTool(saved.tool);
  if (surface && (RIGHT_DRAWER_TOOLS as readonly string[]).includes(surface)) {
    tab = surface as RightSidebarTab;
    tool = surface as RightDrawerTool;
  } else if (surface === 'preview' || (RIGHT_SIDEBAR_NAVIGATOR_TABS as readonly string[]).includes(surface ?? '')) {
    tab = surface as RightSidebarTab;
    tool = null;
  } else if (tab === 'preview' && !tabs.some((entry) => entry.surface === 'preview')) {
    tab = 'files';
  }

  // Everything it was showing is gone: stay closed instead of opening empty.
  const open = saved.open && (Boolean(active) || !saved.activeTabId);
  return {
    ...saved,
    open,
    expanded: open && saved.expanded,
    tab,
    tool,
    tabs,
    activeTabId: active?.id ?? null,
  };
}
