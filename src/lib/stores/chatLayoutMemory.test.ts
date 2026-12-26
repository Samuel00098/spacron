// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatLayout } from './chatLayoutMemory';

const layout = (over: Partial<ChatLayout> = {}): ChatLayout => ({
  open: true, expanded: false, tab: 'preview', tool: null, activeTabId: 'rtab-2', drawerWidth: 400, wideDrawerWidth: 700, activeFile: null,
  tabs: [{ id: 'rtab-1', surface: 'files' }, { id: 'rtab-2', surface: 'preview', previewTabId: 'p1' }],
  ...over,
});

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
  vi.resetModules();
});

afterEach(() => { vi.unstubAllGlobals(); });

it('updates expansion immediately, defers storage, and flushes on page hide', async () => {
  const idle = vi.fn(() => 42);
  vi.stubGlobal('requestIdleCallback', idle);
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  const memory = await import('./chatLayoutMemory');
  memory.saveChatLayout('a', layout());
  const before = localStorage.getItem('spacron.chatLayouts.v1');
  memory.saveChatLayout('a', layout({ expanded: true }));
  expect(memory.loadChatLayout('a')?.expanded).toBe(true);
  expect(idle).toHaveBeenCalledOnce();
  expect(localStorage.getItem('spacron.chatLayouts.v1')).toBe(before);
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  expect((await import('./chatLayoutMemory')).loadChatLayout('a')?.expanded).toBe(true);
});

it('keeps each chat its own layout, across a reload', async () => {
  const first = await import('./chatLayoutMemory');
  first.saveChatLayout('a', layout());
  first.saveChatLayout('b', layout({ open: false, tabs: [], activeTabId: null }));
  vi.resetModules();
  const again = await import('./chatLayoutMemory');
  expect(again.loadChatLayout('a')).toMatchObject(layout());
  expect(again.loadChatLayout('b')).toMatchObject({ open: false, tabs: [] });
  expect(again.loadChatLayout('c')).toBeNull();
});

it('restores expansion per chat without changing the normal drawer widths', async () => {
  const first = await import('./chatLayoutMemory');
  first.saveChatLayout('wide', layout({ expanded: true }));
  first.saveChatLayout('normal', layout());
  vi.resetModules();
  const { loadChatLayout, resolveChatLayout } = await import('./chatLayoutMemory');
  const restore = (id: string) => resolveChatLayout(loadChatLayout(id)!, [], ['p1']);
  expect(restore('wide')).toMatchObject(layout({ expanded: true }));
  expect(restore('normal')).toMatchObject(layout());
  expect(restore('wide').expanded).toBe(true);
});

it('defaults older layouts to normal and clears expansion when the only page is gone', async () => {
  localStorage.setItem('spacron.chatLayouts.v1', JSON.stringify({ old: layout({ expanded: undefined }) }));
  const { loadChatLayout, resolveChatLayout } = await import('./chatLayoutMemory');
  expect(loadChatLayout('old')?.expanded).toBe(false);
  const saved = layout({ expanded: true, tabs: layout().tabs.slice(1) });
  expect(resolveChatLayout(saved, [], [])).toMatchObject({ open: false, expanded: false });
});

it('ignores damaged storage', async () => {
  localStorage.setItem('spacron.chatLayouts.v1', '{"a":{"open":true},"b":null}');
  const { loadChatLayout } = await import('./chatLayoutMemory');
  expect(loadChatLayout('a')).toBeNull();
  expect(loadChatLayout('b')).toBeNull();
});

it('restores the same tab while its page is still open', async () => {
  const { resolveChatLayout } = await import('./chatLayoutMemory');
  expect(resolveChatLayout(layout(), [], ['p1'])).toEqual(layout());
});

it('falls back to a remaining tab when the page was closed', async () => {
  const { resolveChatLayout } = await import('./chatLayoutMemory');
  expect(resolveChatLayout(layout(), [], [])).toMatchObject({ open: true, activeTabId: 'rtab-1', tab: 'files', tool: null });
  const only = layout({ tabs: [{ id: 'rtab-2', surface: 'preview', previewTabId: 'p1' }] });
  expect(resolveChatLayout(only, [], [])).toMatchObject({ open: false, tabs: [], activeTabId: null, tab: 'files' });
});

it('keeps running side chats and drops ended ones', async () => {
  const { resolveChatLayout } = await import('./chatLayoutMemory');
  const saved = layout({ tabs: [...layout().tabs, { id: 'rtab-side-1', surface: 'sidechat', sidePaneId: 1 }] });
  const live = { id: 'rtab-side-2', surface: 'sidechat', sidePaneId: 2 };
  expect(resolveChatLayout(saved, [live], ['p1']).tabs).toEqual([...layout().tabs, live]);
});

it('starts a new chat closed and empty, whatever the last chat had open', async () => {
  const { newChatLayout, resolveChatLayout } = await import('./chatLayoutMemory');
  expect(resolveChatLayout(newChatLayout(400, 700), [], ['p1']))
    .toMatchObject({ open: false, tabs: [], activeTabId: null, tool: null, tab: 'files', drawerWidth: 400 });
});


it('merges legacy saved git tabs into review and deduplicates them', async () => {
  const { resolveChatLayout } = await import('./chatLayoutMemory');
  const saved = layout({
    tab: 'git' as ChatLayout['tab'],
    tool: null,
    activeTabId: 'rtab-git',
    tabs: [
      { id: 'rtab-rev', surface: 'review' },
      { id: 'rtab-git', surface: 'git' },
    ],
  });
  expect(resolveChatLayout(saved, [], [])).toMatchObject({
    open: true,
    tab: 'review',
    tool: 'review',
    activeTabId: 'rtab-rev',
    tabs: [{ id: 'rtab-rev', surface: 'review' }],
  });
});
