/** `null` is every chat, `NO_PROJECT` the chats outside any project, anything else a project id. */
export const NO_PROJECT = '';
export type ChatFilter = string | null;

type ListedChat = { id: string; projectId?: string | null; updatedAt?: number; pinned?: boolean };

export function matchesChatFilter(chat: { projectId?: string | null }, filter: ChatFilter): boolean {
  if (filter === null) return true;
  return filter === NO_PROJECT ? !chat.projectId : chat.projectId === filter;
}

/**
 * One list from the desktop's separate project and no-project lists: pinned first, then newest.
 * The server repeats the same chats for both requests and ignores the filter, so both are applied here.
 * Older desktops send no times; their chats keep the order they arrived in.
 */
export function mergeChats<T extends ListedChat>(lists: T[][], filter: ChatFilter): T[] {
  const unique = new Map<string, T>();
  for (const chat of lists.flat()) if (!unique.has(chat.id) && matchesChatFilter(chat, filter)) unique.set(chat.id, chat);
  return [...unique.values()].sort((a, b) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export function searchChats<T extends { title: string; sub?: string }>(chats: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  return needle ? chats.filter((chat) => `${chat.title}\n${chat.sub ?? ''}`.toLowerCase().includes(needle)) : chats;
}

export function chatAge(updatedAt: number, now: number): string {
  const minutes = Math.floor((now - updatedAt) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}
