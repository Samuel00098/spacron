/**
 * Which structured side chats are open in the right sidebar. Each one is an
 * ordinary structured pane on a hidden terminal session, so it has no room on
 * the stage; the sidebar gives it a tab. Not persisted: after a restart the
 * conversation is still in /history.
 */
import { writable } from '$lib/stores/storeCompat';
import { endSideChat } from '$lib/services/side-chat-context';

export interface SideChat {
  /** A borrowed pane stays alive when its tab closes. */
  subagent?: boolean;
  paneId: number;
  parentPaneId: number;
  /** Durable record id of the parent thread that owns this subagent/side chat. */
  parentRecordId?: string | null;
  projectId: string | null;
}

export const sideChats = writable<{
  list: SideChat[];
  /** The last request to bring one into view. */
  show: { paneId: number; nonce: number; /** Just made, not asked for by name. */ added?: boolean } | null;
}>({ list: [], show: null });

let nonce = 0;

export function showSideChat(paneId: number, added = false): boolean {
  let found = false;
  sideChats.update((state) => {
    found = state.list.some((chat) => chat.paneId === paneId);
    return found ? { ...state, show: { paneId, nonce: ++nonce, added } } : state;
  });
  return found;
}

export function addSideChat(chat: SideChat): void {
  sideChats.update((state) => ({ ...state, list: [...state.list.filter((c) => c.paneId !== chat.paneId), chat] }));
  showSideChat(chat.paneId, true);
}

/**
 * The chat a side chat was opened from, or null when it came from an agent room.
 * A side chat opened inside another one belongs to that one's chat.
 */
export function sideChatOwner<R extends { listChat?: boolean; standalone?: boolean; side?: boolean }>(
  chat: SideChat,
  list: readonly SideChat[],
  recordFor: (paneId: number) => R | null | undefined,
): R | null {
  let parent = chat.parentPaneId;
  for (let hops = 0; hops <= list.length; hops += 1) {
    const above = list.find((entry) => entry.paneId === parent);
    if (!above) break;
    parent = above.parentPaneId;
  }
  const record = recordFor(parent);
  return record && !record.side && (record.listChat || record.standalone) ? record : null;
}

export function removeSideChat(paneId: number): void {
  endSideChat(paneId);
  sideChats.update((state) => state.list.some((chat) => chat.paneId === paneId)
    ? { list: state.list.filter((chat) => chat.paneId !== paneId), show: state.show?.paneId === paneId ? null : state.show }
    : state);
}

/**
 * Decide whether a subagent side-chat tab belongs in the currently visible
 * thread/project's right sidebar. Strict ownership prevents subagents from
 * other threads (or detached/legacy rooms) from inflating the current thread's
 * subagent count.
 */
export function subagentSideChatBelongsTo(opts: {
  chat: SideChat;
  hasTrackedSubagent: boolean;
  trackedParentRecordId?: string | null;
  ownerRecordId?: string | null;
  activeLayoutChatId: string | null;
  activeProjectId: string | null;
}): boolean {
  if (!opts.hasTrackedSubagent) return false;
  const ownerId = opts.chat.parentRecordId ?? opts.trackedParentRecordId ?? opts.ownerRecordId ?? null;
  if (opts.activeLayoutChatId) {
    return ownerId === opts.activeLayoutChatId;
  }
  if (ownerId != null) return false;
  return opts.chat.projectId == null || opts.chat.projectId === opts.activeProjectId;
}
