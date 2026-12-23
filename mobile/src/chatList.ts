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
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** What a row says about its chat, in the desktop sidebar's words. */
export type ChatRowStatus = { kind: 'needs-input' | 'working' | 'failed' | 'unread' } | { kind: 'waiting'; at: number };

type StatusSource = { status?: string; unread?: boolean; continueAt?: number | null };

/** Most urgent first, as on the desktop. `status` is the label `chatPhase` gives. */
export function chatRowStatus(chat: StatusSource): ChatRowStatus | null {
  if (chat.status === 'Needs input') return { kind: 'needs-input' };
  if (chat.status === 'Running') return { kind: 'working' };
  if (chat.status === 'Failed') return { kind: 'failed' };
  if (chat.continueAt) return { kind: 'waiting', at: chat.continueAt };
  if (chat.unread) return { kind: 'unread' };
  return null;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const AUTO_SETTLE_IDLE_MS = 7 * DAY;
/** The desktop's "until I wake it" snooze. */
const SNOOZE_INDEFINITELY = 8_640_000_000_000_000;

type FiledChat = StatusSource & { id: string; updatedAt?: number; pinned?: boolean; snoozedUntil?: number | null; settledAt?: number | null };

/**
 * The desktop sidebar's groups: pinned, active, then the chats put away as Snoozed or Settled.
 * A search looks through all of them, so nothing is put away then. Older desktops send none of
 * these fields; their chats stay active.
 */
export function partitionChats<T extends FiledChat>(chats: T[], now: number, searching: boolean, openId?: string) {
  const groups = { pinned: [] as T[], active: [] as T[], snoozed: [] as T[], settled: [] as T[] };
  for (const chat of chats) {
    const kind = chatRowStatus(chat)?.kind;
    const urgent = kind === 'working' || kind === 'needs-input' || kind === 'failed';
    const shown = chat.pinned ? groups.pinned : groups.active;
    if (searching || urgent) shown.push(chat);
    else if (chat.snoozedUntil && chat.snoozedUntil > now) groups.snoozed.push(chat);
    else if (chat.settledAt) groups.settled.push(chat);
    else if (chat.pinned) groups.pinned.push(chat);
    else if (!kind && chat.id !== openId && chat.updatedAt && now - chat.updatedAt >= AUTO_SETTLE_IDLE_MS) groups.settled.push(chat);
    else groups.active.push(chat);
  }
  groups.snoozed.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0));
  return groups;
}

export function snoozeLabel(until: number, now: number): string {
  if (until >= SNOOZE_INDEFINITELY) return 'No date';
  const remaining = until - now;
  if (remaining <= 0) return 'Waking';
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(remaining / HOUR);
  if (hours < 24) return `${hours}h`;
  const target = new Date(until);
  const days = Math.round((new Date(until).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);
  if (days === 1) return 'Tomorrow';
  return target.toLocaleDateString(undefined, days <= 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
}

/** When a snoozed chat comes back, spelled out. */
export function wakeLabel(until: number, now: number): string {
  if (until >= SNOOZE_INDEFINITELY) return 'Snoozed until you wake it';
  const time = new Date(until).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = snoozeLabel(until, now);
  return `Wakes ${new Date(until).toDateString() === new Date(now).toDateString() ? 'today' : day === 'Tomorrow' ? 'tomorrow'
    : new Date(until).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}

/** Agent, model and reasoning level on one line; defaults are left out. */
export function agentLine(chat: { author?: string; model?: string | null; effort?: string; view?: 'chat' | 'terminal'; terminalSessionId?: number | null }): string {
  const mode = chat.view === 'terminal'
    ? (chat.terminalSessionId != null ? 'Terminal · Live' : 'Terminal')
    : undefined;
  return [chat.author, mode, chat.model, chat.effort && chat.effort !== 'default' ? chat.effort : undefined].filter(Boolean).join(' · ');
}

/** The message as a quote to answer, ready for the composer. */
export function quoteReply(text: string): string {
  return `${text.trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
}
