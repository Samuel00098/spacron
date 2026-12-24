import type { TerminalChatItem } from '$lib/services/terminal-chat';

/** One line of a chat as the server kept it while no desktop was connected (chat_host.rs). */
export interface HostedItem {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'notice';
  text: string;
  status?: string;
  at: number;
}

const spoken = (kind: string) => kind === 'user' || kind === 'assistant';

/** The desktop may hold only the start of a reply, and the server's copy of a prompt may carry added context. */
function sameLine(local: TerminalChatItem, hosted: HostedItem): boolean {
  if (local.id === hosted.id) return true;
  if (local.kind !== hosted.kind) return false;
  const mine = local.text.trim();
  const theirs = hosted.text.trim();
  if (!mine) return false;
  return theirs.startsWith(mine) || (local.kind === 'user' && theirs.endsWith(mine));
}

function toLocal(item: HostedItem): TerminalChatItem {
  const time = new Date(item.at).toISOString();
  if (item.kind !== 'tool') return { id: item.id, kind: item.kind, text: item.text, time };
  const failed = /error|fail/i.test(item.status ?? '');
  return { id: item.id, kind: 'tool', text: item.text, toolName: item.text, toolStatus: failed ? 'error' : 'done', time };
}

/**
 * What this desktop has to add to (or finish in) a chat that carried on on the
 * server without it. The two copies name their lines differently, so they are
 * lined up on the last thing said here: the place on the server where the
 * longest run of lines before it also matches. With no such place, only lines
 * newer than anything here are taken.
 */
export function missedItems(history: readonly TerminalChatItem[], hosted: readonly HostedItem[]): TerminalChatItem[] {
  if (!hosted.length) return [];
  const mine = history.filter((item) => spoken(item.kind) && item.text.trim());
  const said = hosted.map((item, index) => ({ item, index })).filter(({ item }) => spoken(item.kind));
  let best = -1;
  let bestRun = 0;
  for (let end = 0; end < said.length; end += 1) {
    let run = 0;
    while (run <= end && run < mine.length && sameLine(mine[mine.length - 1 - run], said[end - run].item)) run += 1;
    if (run > 0 && run >= bestRun) { best = end; bestRun = run; }
  }

  const out: TerminalChatItem[] = [];
  let rest: readonly HostedItem[];
  if (best >= 0) {
    const last = mine[mine.length - 1];
    const match = said[best].item;
    // The desktop left in the middle of this reply.
    if (last.kind === 'assistant' && match.text.trim().length > last.text.trim().length) out.push({ ...last, text: match.text });
    rest = hosted.slice(said[best].index + 1);
  } else {
    const newest = history.reduce((max, item) => Math.max(max, item.time ? Date.parse(item.time) || 0 : 0), 0);
    rest = hosted.filter((item) => item.at > newest);
  }
  const known = new Map(history.map((item) => [item.id, item]));
  for (const item of rest) {
    const existing = known.get(item.id);
    if (!existing) out.push(toLocal(item));
    else if (existing.kind === 'tool' && existing.toolStatus === 'running') out.push({ ...existing, toolStatus: toLocal(item).toolStatus });
  }
  return out;
}

/** The history with those lines put in: finished in place, or added at the end. */
export function withMissed(history: readonly TerminalChatItem[], missed: readonly TerminalChatItem[]): TerminalChatItem[] {
  const byId = new Map(missed.map((item) => [item.id, item]));
  const known = new Set(history.map((item) => item.id));
  return [...history.map((item) => byId.get(item.id) ?? item), ...missed.filter((item) => !known.has(item.id))];
}
