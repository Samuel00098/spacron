import { persisted } from '$lib/stores/chatViewSettings';

/**
 * The long-conversation warning. Every reply resends the conversation so far,
 * so past a point a new chat is much cheaper than carrying on.
 */
export const LONG_CHAT_LIMITS = [0, 80_000, 120_000, 200_000, 300_000] as const;

/** Context size (tokens) that raises the warning; 0 turns it off. */
export const longChatLimit = persisted<number>('spacron_long_chat_limit_v1', 120_000, (raw) =>
  (LONG_CHAT_LIMITS as readonly unknown[]).includes(raw) ? (raw as number) : 120_000);

/**
 * Whether to warn. `keptAt` is the size at which the user last chose to keep
 * going: they are asked again once the chat has grown by half the limit more.
 */
export function shouldWarn(used: number | null, limit: number, keptAt: number | null): boolean {
  if (!limit || used == null || used < limit) return false;
  return keptAt == null || used >= keptAt + limit / 2;
}
