import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { persisted } from '$lib/stores/chatViewSettings';

/**
 * The long-conversation warning. Every reply resends the conversation so far,
 * so past a point a new chat is much cheaper than carrying on.
 */
export const LONG_CHAT_LIMITS = [0, 80_000, 120_000, 200_000, 300_000] as const;

/** Context size (tokens) that raises the warning; 0 turns it off. */
export const longChatLimit = persisted<number>('spacron_long_chat_limit_v1', 120_000, (raw) =>
  (LONG_CHAT_LIMITS as readonly unknown[]).includes(raw) ? (raw as number) : 120_000);

// An item is replaced, not mutated, when it changes, so its size can be kept.
const itemChars = new WeakMap<TerminalChatItem, number>();

function charsIn(item: TerminalChatItem): number {
  let chars = itemChars.get(item);
  if (chars == null) {
    const tool = (item.toolInput?.length ?? 0) + (item.toolOutput?.length ?? 0);
    chars = (item.text?.length ?? 0) + (tool || (item.toolData ? JSON.stringify(item.toolData).length : 0));
    itemChars.set(item, chars);
  }
  return chars;
}

/**
 * A rough context size from what the chat shows, at about four characters a
 * token, for an agent that reports none. It leaves out the system prompt and
 * tool definitions, so it usually reads low: a warning from it is late rather
 * than false. A chat the agent has compacted is the exception.
 */
export function estimateContext(items: TerminalChatItem[]): number {
  return Math.round(items.reduce((sum, item) => sum + charsIn(item), 0) / 4);
}

/**
 * Whether to warn. `keptAt` is the size at which the user last chose to keep
 * going: they are asked again once the chat has grown by half the limit more.
 */
export function shouldWarn(used: number | null, limit: number, keptAt: number | null): boolean {
  if (!limit || used == null || used < limit) return false;
  return keptAt == null || used >= keptAt + limit / 2;
}
