// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => { kept.set(key, String(value)); },
    removeItem: (key: string) => { kept.delete(key); },
    clear: () => kept.clear(),
  });
});
vi.mock('./notification', () => ({ showToast: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(3999) }));

import { get } from './storeCompat';
import { chatPlace, openAgentPreview, revealAgentPreview } from './agentBrowserChats';
import { chatOnScreen, previewOpenedBehind } from './chatOnScreen';
import { loadChatLayout, pageInOtherLayout } from './chatLayoutMemory';
import {
  activePreviewTabId, addPreviewTabBehind, closePreviewBrowserTab, createPreviewBrowserTab, previewTabs,
} from './preview';
import { useLayoutStore } from './zustand/layout';

type Owner = NonNullable<Parameters<typeof chatPlace>[0]>;
const chat = (id: string, projectId: string | null = 'p1') => ({ id, projectId, listChat: true }) as unknown as Owner;
const page = { url: 'https://example.com/', tabId: 'preview-tab-agent' };

describe('one browser for the project, one layout for each chat', () => {
  beforeEach(() => {
    localStorage.clear();
    previewOpenedBehind.current = false;
    useLayoutStore.setState({ previewVisible: false, previewDocked: true });
    createPreviewBrowserTab('https://yours.example/');
    previewTabs.update((tabs) => tabs.filter((tab) => tab.id === get(activePreviewTabId)));
    chatOnScreen.set({ chatId: 'mine', projectId: 'p1' });
  });

  it('opens behind the chat you are looking at and waits in its own', async () => {
    const active = get(activePreviewTabId);
    await openAgentPreview(page, chat('theirs'));
    expect(get(activePreviewTabId)).toBe(active);
    expect(previewOpenedBehind.current).toBe(true);
    expect(get(previewTabs).find((tab) => tab.id === page.tabId)).toMatchObject({ url: page.url, agentLive: expect.any(Number) });
    expect(loadChatLayout('theirs')).toMatchObject({ open: true, tab: 'preview' });
    expect(loadChatLayout('theirs')?.tabs).toEqual([expect.objectContaining({ previewTabId: page.tabId })]);
    expect(loadChatLayout('mine')).toBeNull();

    await revealAgentPreview(page.tabId, chat('theirs'));
    expect(get(activePreviewTabId)).toBe(active);
    expect(loadChatLayout('theirs')?.tabs).toHaveLength(1);
  });

  it('shows the page when its chat is the one on screen', async () => {
    await openAgentPreview({ url: page.url, newTab: true }, chat('mine'));
    const shown = get(previewTabs).find((tab) => tab.id === get(activePreviewTabId));
    expect(shown).toMatchObject({ url: page.url });
    expect(useLayoutStore.getState().previewVisible).toBe(true);
    expect(previewOpenedBehind.current).toBe(false);
  });

  it('opens as before for an agent that is in no chat', async () => {
    await openAgentPreview({ url: page.url, newTab: true }, undefined);
    const shown = get(previewTabs).find((tab) => tab.id === get(activePreviewTabId));
    expect(shown?.url).toBe(page.url);
  });

  it('adds nothing for a chat in another project', async () => {
    const before = get(previewTabs).length;
    expect(chatPlace(chat('far', 'p2'))).toBe('elsewhere');
    await openAgentPreview(page, chat('far', 'p2'));
    expect(get(previewTabs)).toHaveLength(before);
  });

  it('shares pages between chats, and knows when another chat still shows one', async () => {
    const mine = get(activePreviewTabId);
    const theirs = addPreviewTabBehind(page.url);
    await revealAgentPreview(theirs, chat('theirs'));
    expect(pageInOtherLayout(theirs, 'mine')).toBe(true);
    expect(pageInOtherLayout(theirs, 'theirs')).toBe(false);
    expect(pageInOtherLayout(mine, 'mine')).toBe(false);

    closePreviewBrowserTab(mine);
    expect(get(activePreviewTabId)).toBe(theirs);
  });
});
