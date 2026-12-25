/**
 * What a saved chat gives up when it outgrows its limits. A conversation's own
 * messages go last: tool details are shortened first, then old steps are
 * dropped, and only then the oldest messages.
 */
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { lineDiff, withContext, type DiffLine } from '$lib/services/terminal-chat-rich';

/** Characters of JSON one tool call's structured data may take in a journal. */
const MAX_TOOL_DATA = 16_000;
/** What an old tool call keeps of each field once its chat is too large. */
const SLIM_FIELD = 300;
const SLIM_TOOL_NAME = 500;
const SLIM_TOOL_DATA = 1_200;
const SHORTENED = '\n[shortened]';

const TEXT_PAIRS = [['oldText', 'newText'], ['old_string', 'new_string'], ['oldString', 'newString']] as const;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sizeOf = (value: unknown): number => JSON.stringify(value)?.length ?? 0;

/** `text` cut to at most `max` characters, marker included, so cutting twice changes nothing. */
function cut(text: string, max: number): string {
  if (text.length <= max || max <= SHORTENED.length) return text.length <= max ? text : text.slice(0, max);
  return text.slice(0, max - SHORTENED.length) + SHORTENED;
}

/** Whole-file before/after texts reduced to the changed lines and a little context. */
function changedPartsOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(changedPartsOnly);
  if (!isRecord(value)) return value;
  const out: Json = {};
  for (const [key, entry] of Object.entries(value)) out[key] = changedPartsOnly(entry);
  for (const [oldKey, newKey] of TEXT_PAIRS) {
    const before = out[oldKey];
    const after = out[newKey];
    if (typeof before !== 'string' || typeof after !== 'string' || !before || !after) continue;
    const lines = withContext(lineDiff(before, after)).filter((line): line is DiffLine => line !== null);
    if (!lines.length) continue;
    out[oldKey] = lines.filter((line) => line.type !== 'add').map((line) => line.text).join('\n');
    out[newKey] = lines.filter((line) => line.type !== 'del').map((line) => line.text).join('\n');
  }
  return out;
}

function bounded(value: unknown, maxText: number, maxEntries: number): unknown {
  if (typeof value === 'string') return cut(value, maxText);
  if (Array.isArray(value)) return value.slice(0, maxEntries).map((entry) => bounded(entry, maxText, maxEntries));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, bounded(entry, maxText, maxEntries)]));
}

/** Tool data within `max` characters. Data already small enough is returned as is. */
export function limitToolData(data: unknown, max = MAX_TOOL_DATA): unknown {
  if (data == null || sizeOf(data) <= max) return data;
  const changes = changedPartsOnly(data);
  if (sizeOf(changes) <= max) return changes;
  for (const [text, entries] of [[8_000, 200], [2_000, 100], [500, 40], [200, 15], [100, 5]] as const) {
    const smaller = bounded(changes, text, entries);
    if (sizeOf(smaller) <= max) return smaller;
  }
  return undefined;
}

/** Load-time repair of items saved before tool data was limited. */
export function withLimitedToolData(item: TerminalChatItem): TerminalChatItem {
  const toolData = limitToolData(item.toolData);
  return toolData === item.toolData ? item : { ...item, toolData };
}

function slimTool(item: TerminalChatItem): TerminalChatItem {
  if (item.kind !== 'tool') return item;
  const out: TerminalChatItem = { ...item };
  if (item.toolName) out.toolName = cut(item.toolName, SLIM_TOOL_NAME);
  if (item.toolInput) out.toolInput = cut(item.toolInput, SLIM_FIELD);
  if (item.toolOutput) out.toolOutput = cut(item.toolOutput, SLIM_FIELD);
  if (item.toolData != null) out.toolData = limitToolData(item.toolData, SLIM_TOOL_DATA);
  return out;
}

/** Shorten the tool details of `items`, oldest first, until `excess` characters are gone. */
export function slimOldTools(items: TerminalChatItem[], excess: number): { items: TerminalChatItem[]; freed: number } {
  let freed = 0;
  const out = items.map((item) => {
    if (freed >= excess || item.kind !== 'tool') return item;
    const slim = slimTool(item);
    const saved = sizeOf(item) - sizeOf(slim);
    if (saved <= 0) return item;
    freed += saved;
    return slim;
  });
  return { items: out, freed };
}

const isStep = (item: TerminalChatItem): boolean => item.kind === 'tool' || item.kind === 'reasoning';

/**
 * Drop the oldest items while `needsMore` says so: tool steps and reasoning
 * first, then messages. The newest `keep` items always stay.
 */
export function dropOldest(items: TerminalChatItem[], keep: number, needsMore: (dropped: TerminalChatItem | null) => boolean): TerminalChatItem[] {
  if (!needsMore(null)) return items;
  const end = Math.max(0, items.length - keep);
  const dropped = new Set<number>();
  let more = true;
  for (const steps of [true, false]) {
    for (let i = 0; more && i < end; i += 1) {
      if (isStep(items[i]) !== steps) continue;
      dropped.add(i);
      more = needsMore(items[i]);
    }
  }
  return items.filter((_, i) => !dropped.has(i));
}

/** At most `max` items, giving up old steps before messages. */
export function limitItems(items: TerminalChatItem[], max: number): TerminalChatItem[] {
  let excess = items.length - max;
  return dropOldest(items, Math.floor(max / 4), (dropped) => {
    if (dropped) excess -= 1;
    return excess > 0;
  });
}

/** Items that together save about `excess` characters less, keeping the newest ten. */
export function dropToFit(items: TerminalChatItem[], excess: number): TerminalChatItem[] {
  let left = excess;
  return dropOldest(items, 10, (dropped) => {
    if (dropped) left -= sizeOf(dropped) + 1;
    return left > 0;
  });
}
