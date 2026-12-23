/**
 * Browser pages belong to the project and every chat in it can open them; what
 * belongs to a chat is its layout. While an agent's chat is not on screen its
 * pages open behind it: they load and work, but the sidebar you are looking at
 * does not move. Its own chat has the browser open when you go there.
 */
import { get } from './storeCompat';
import { chatOnScreen, previewOpenedBehind } from './chatOnScreen';
import { loadChatLayout, loadChatReview, newChatLayout, saveChatLayout } from './chatLayoutMemory';
import {
  activePreviewTabId, addPreviewTabBehind, markAgentPreviewTab, openUrlInPreviewPanel, previewTabs, revealPreviewInSidebar,
} from './preview';
import { useLayoutStore } from './zustand/layout';
import { arenaOpen } from './arenaOpen';
import { sessions } from './terminal';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import { recordForPane, structuredSessions } from '$lib/services/structured-chat/session-store';
import { sideChatOwner, sideChats } from '$lib/services/structured-chat/side-chats';

type ChatRecord = NonNullable<ReturnType<typeof recordForPane>>;
/** `behind`: same project, so its page can load unseen. `elsewhere`: another project's tabs are loaded. */
export type AgentChatPlace = 'behind' | 'elsewhere';

function ownerOfPane(paneId: number): ChatRecord | null {
  const { list } = get(sideChats);
  const side = list.find((chat) => chat.paneId === paneId);
  if (side) return sideChatOwner(side, list, recordForPane);
  const record = recordForPane(paneId);
  return record && !record.side && (record.listChat || record.standalone) ? record : null;
}

/** Every running agent that works in a chat, by the id its browser calls carry (`src-tauri/src/mcp/mod.rs`). */
export function agentChats(identityOf: (paneId: number) => number): Map<string, ChatRecord> {
  const shown = get(chatOnScreen)?.chatId;
  const owners = new Map<string, ChatRecord>();
  const panes = new Set([...Object.keys(get(structuredChatPanes)).map(Number), ...get(sessions).map((session) => session.id)]);
  for (const paneId of panes) {
    const owner = ownerOfPane(paneId);
    if (!owner) continue;
    owners.set(`agent-${identityOf(paneId)}`, owner);
    const own = recordForPane(paneId);
    if (!own) continue;
    // Chats sharing one workspace share this id; the one on screen speaks for it.
    const shared = `standalone-${own.standaloneWorkspaceId || own.id}`;
    if (owners.get(shared)?.id !== shown || !shown) owners.set(shared, owner);
  }
  return owners;
}

/** Where a chat is when it is not the one on screen, or null when it is. */
export function chatPlace(owner: ChatRecord | undefined): AgentChatPlace | null {
  const screen = get(chatOnScreen);
  if (!owner || !screen || owner.id === screen.chatId) return null;
  return owner.standalone || (owner.projectId ?? null) === screen.projectId ? 'behind' : 'elsewhere';
}

function keepInLayout(owner: ChatRecord, previewTabId: string): void {
  const { rightDrawerWidth, previewDrawerWidth } = useLayoutStore.getState();
  const theirs = loadChatLayout(owner.id) ?? newChatLayout(rightDrawerWidth, previewDrawerWidth);
  const tab = theirs.tabs.find((entry) => entry.previewTabId === previewTabId)
    ?? { id: `rtab-agent-${previewTabId}`, surface: 'preview', previewTabId };
  saveChatLayout(owner.id, {
    ...theirs,
    open: true,
    tab: 'preview',
    tool: null,
    tabs: theirs.tabs.includes(tab) ? theirs.tabs : [...theirs.tabs, tab],
    activeTabId: tab.id,
  }, loadChatReview(owner.id));
}

export async function openAgentPreview(
  request: { url: string; tabId?: string; partition?: string; newTab?: boolean; snapToSidebar?: boolean },
  owner: ChatRecord | undefined,
): Promise<void> {
  if (get(arenaOpen)) return;
  const place = chatPlace(owner);
  if (place === 'elsewhere') return;
  if (owner && place === 'behind') {
    const tabId = addPreviewTabBehind(request.url, { id: request.tabId, partition: request.partition });
    markAgentPreviewTab(tabId);
    keepInLayout(owner, tabId);
    if (!useLayoutStore.getState().previewVisible) {
      previewOpenedBehind.current = true;
      useLayoutStore.setState({ previewVisible: true, previewDocked: true });
    }
    return;
  }
  if (request.tabId) {
    // Its chat came on screen after the browser asked for this exact tab.
    const tabId = addPreviewTabBehind(request.url, { id: request.tabId, partition: request.partition });
    if (owner) markAgentPreviewTab(tabId);
    await revealPreviewInSidebar(tabId);
    return;
  }
  await openUrlInPreviewPanel(request.url, {
    inApp: true, newTab: request.newTab, partition: request.partition, snapToSidebar: request.snapToSidebar,
  });
  if (owner) markAgentPreviewTab(get(activePreviewTabId));
}

export async function revealAgentPreview(tabId: string | undefined, owner: ChatRecord | undefined): Promise<void> {
  const place = chatPlace(owner);
  if (place === 'elsewhere') return;
  const known = tabId && get(previewTabs).some((tab) => tab.id === tabId);
  if (known) markAgentPreviewTab(tabId);
  if (owner && place === 'behind') {
    if (known) keepInLayout(owner, tabId);
    return;
  }
  await revealPreviewInSidebar(tabId);
}

/** Tell the browser which agents are out of sight, so they never take over the page on screen. */
export function watchAgentChats(
  identityOf: (paneId: number) => number,
  send: (places: Record<string, AgentChatPlace>) => void,
): () => void {
  let last = '{}';
  let queued = false;
  const publish = () => {
    queued = false;
    const places: Record<string, AgentChatPlace> = {};
    for (const [agentId, owner] of agentChats(identityOf)) {
      const place = chatPlace(owner);
      if (place) places[agentId] = place;
    }
    const next = JSON.stringify(places);
    if (next === last) return;
    last = next;
    send(places);
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(publish);
  };
  const stops = [
    chatOnScreen.subscribe(queue), structuredChatPanes.subscribe(queue), structuredSessions.subscribe(queue),
    sideChats.subscribe(queue), sessions.subscribe(queue),
  ];
  return () => stops.forEach((stop) => stop());
}
