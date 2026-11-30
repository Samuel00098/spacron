/**
 * Settings > Agents > Auto-compact for agents with no size setting of their own
 * (Claude Code and Codex have one, see token-limits). Spacron asks them to
 * compact after a turn that ends over the size.
 */
import { get } from '$lib/stores/storeCompat';
import { autoCompactLimit } from '$lib/services/token-limits';
import type { TerminalChatItem } from '$lib/services/terminal-chat';

/** Sessions already asked, until a reading comes back under the size. */
const asked = new Set<number>();

/** True once each time a conversation goes over the chosen size. */
export function autoCompactDue(sessionId: number, used: number | null | undefined): boolean {
  const limit = get(autoCompactLimit);
  if (!used) return false;
  if (!limit || used < limit) {
    asked.delete(sessionId);
    return false;
  }
  // Compacting did not get it under the size: asking again every turn would only cost more.
  if (asked.has(sessionId)) return false;
  asked.add(sessionId);
  return true;
}

export function resetAutoCompact(sessionId: number): void {
  asked.delete(sessionId);
}

export function autoCompactNotice(sessionId: number, used: number): TerminalChatItem {
  return {
    id: `auto-compact-${sessionId}-${Date.now()}`,
    kind: 'notice',
    text: `Auto-compact: this conversation reached ${Math.round(used / 1000)}k tokens, so it is being compacted.`,
    time: new Date().toISOString(),
  };
}

export function offersCompact(commands: readonly { name: string }[] | undefined): boolean {
  return Boolean(commands?.some((command) => command.name.replace(/^\//, '') === 'compact'));
}
