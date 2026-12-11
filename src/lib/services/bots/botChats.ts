import { get } from '$lib/stores/storeCompat';
import { persisted } from '$lib/stores/chatViewSettings';
import { stripFollowUp } from '$lib/services/follow-up-suggestions';
import type { BotRun } from './bots';

/**
 * A bot's chats. The runner only knows runs, so a chat is a span of time: it
 * starts at a recorded timestamp and holds every run from then until the next
 * chat starts. The first chat starts at 0. Archiving only hides a chat from the
 * list; nothing is deleted.
 */
export interface BotChatState { starts: number[]; archived: number[] }
type ChatMap = Record<string, BotChatState>;

function normalize(raw: unknown): ChatMap {
  const out: ChatMap = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, value] of Object.entries(raw as Record<string, Partial<BotChatState>>)) {
    const nums = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is number => Number.isFinite(n) && n > 0) : []);
    const archived = value?.archived;
    out[id] = {
      starts: [...new Set(nums(value?.starts))].sort((a, b) => a - b),
      archived: Array.isArray(archived) ? archived.filter((n): n is number => Number.isFinite(n) && n >= 0) : [],
    };
  }
  return out;
}

export const botChats = persisted<ChatMap>('spacron_bot_chats_v1', {}, normalize);

export interface BotChat {
  /** When the chat started (0 for the first); also its id. */
  id: number;
  runs: BotRun[];
  /** The first thing said in it, for the picker. */
  title: string;
  archived: boolean;
  /** The newest chat: the only one that takes new messages. */
  current: boolean;
}

/** Split a bot's runs (newest first) into chats, newest first. The current chat is always listed, even when empty. */
export function splitChats(state: BotChatState | undefined, runs: BotRun[]): BotChat[] {
  const starts = [0, ...(state?.starts ?? [])];
  const chats: BotChat[] = starts.map((id) => ({ id, runs: [], title: '', archived: state?.archived.includes(id) ?? false, current: false }));
  for (const run of runs) {
    let i = starts.length - 1;
    while (i > 0 && run.startedAt < starts[i]) i--;
    chats[i].runs.push(run);
  }
  for (const chat of chats) {
    // Saved messages can carry the hidden follow-up instruction.
    const first = [...chat.runs].reverse().map((r) => stripFollowUp(r.message ?? '').trim()).find(Boolean);
    chat.title = (first ?? '').replace(/\s+/g, ' ').slice(0, 60) || 'New chat';
  }
  chats[chats.length - 1].current = true;
  return chats.filter((c) => c.current || c.runs.length > 0).reverse();
}

function update(botId: string, change: (s: BotChatState) => BotChatState) {
  botChats.update((all) => ({ ...all, [botId]: change(all[botId] ?? { starts: [], archived: [] }) }));
}

/** Begin a fresh chat with this bot; returns its id. A current chat with nothing in it is reused. */
export function newBotChat(botId: string, runs: BotRun[], now = Date.now()): number {
  const current = splitChats(get(botChats)[botId], runs).find((c) => c.current)!;
  if (!current.runs.length && !current.archived) return current.id;
  const id = Math.max(now, Math.max(0, ...(get(botChats)[botId]?.starts ?? [])) + 1);
  update(botId, (s) => ({ ...s, starts: [...s.starts, id] }));
  return id;
}

/** Bots whose previous chat is archived automatically when a new chat starts. Off unless chosen in the bot's settings. */
export const botAutoArchive = persisted<Record<string, boolean>>('spacron_bot_auto_archive_v1', {}, (raw) => {
  const out: Record<string, boolean> = {};
  if (raw && typeof raw === 'object') for (const [id, on] of Object.entries(raw)) if (on === true) out[id] = true;
  return out;
});

/** Start the next conversation using this bot's desktop chat preferences. */
export function startNextBotChat(botId: string, runs: BotRun[]): number {
  const current = splitChats(get(botChats)[botId], runs)[0];
  if (get(botAutoArchive)[botId] && current.runs.length) setBotChatArchived(botId, current.id, true);
  return newBotChat(botId, runs);
}

export function setBotAutoArchive(botId: string, on: boolean) {
  botAutoArchive.update((all) => {
    const next = { ...all };
    if (on) next[botId] = true; else delete next[botId];
    return next;
  });
}

export function setBotChatArchived(botId: string, chatId: number, archived: boolean) {
  update(botId, (s) => ({ ...s, archived: archived ? [...new Set([...s.archived, chatId])] : s.archived.filter((id) => id !== chatId) }));
}

/**
 * Forget a chat thread's place in the list (its start time and archived mark).
 * The runs themselves are deleted by the runner (`deleteBotChat`). The first
 * chat starts at 0 and has no entry, so it simply empties.
 */
export function removeBotChat(botId: string, chatId: number) {
  update(botId, (s) => ({ starts: s.starts.filter((id) => id !== chatId), archived: s.archived.filter((id) => id !== chatId) }));
}

/**
 * The chats as one timeline, oldest first. Only the newest `limit` runs are
 * drawn; the current chat is always there (its divider marks a fresh start),
 * and archived chats only when asked for.
 */
export function botTimeline(chats: BotChat[], showArchived: boolean, limit: number): { sections: { chat: BotChat; runs: BotRun[] }[]; hidden: number } {
  const sections: { chat: BotChat; runs: BotRun[] }[] = [];
  let room = limit;
  let hidden = 0;
  for (const chat of chats) {
    if (chat.archived && !chat.current && !showArchived) continue;
    const runs = chat.runs.slice(0, room).reverse();
    room -= runs.length;
    hidden += chat.runs.length - runs.length;
    if (runs.length || chat.current) sections.unshift({ chat, runs });
  }
  return { sections, hidden };
}
