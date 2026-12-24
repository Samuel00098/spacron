/**
 * Settings > Chat > "Continue chats automatically when a usage limit resets",
 * for chats that are not always on screen: project list chats and standalone
 * chats. Only the selected one of those is drawn, so a timer inside the chat
 * view would never fire for the rest.
 *
 * Grid chats and terminal chats keep the timer in `TerminalChatView`: their
 * view stays mounted with their pane.
 *
 * - One timer per chat record, sending "Continue where you left off." one minute
 *   after the limit resets. Sending starts the agent if it is not running.
 * - The limit continued is saved on the record (`continuedLimitId`), so a
 *   restart never sends it twice; a chat still waiting gets its timer back.
 * - Switching agent, a new message, archiving or turning the setting off cancels
 *   the wait.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { chatUsageAutoContinue } from '$lib/stores/chatViewSettings';
import { trailingUsageLimit } from '$lib/services/terminal-chat-rich';
import { structuredChatProvider } from './registry';
import {
  findPaneForRecord,
  recordForPane,
  recordItemsSnapshot,
  structuredSessions,
  subscribeStructuredEvents,
  updateStandaloneStructuredRecord,
  whenJournalsLoaded,
  type StructuredSessionRecord,
} from './session-store';
import { sendStandaloneStructuredMessage } from './standalone-structured';

export const CONTINUE_PROMPT = 'Continue where you left off.';
/** Wait this long past the reset, so the provider has really reset. */
const AFTER_RESET_MS = 60_000;
/** Journals load from IndexedDB after startup; look for waiting chats once they have. */
const STARTUP_SCAN_DELAY_MS = 3_000;

/** When each waiting chat will continue (epoch ms), by record id. */
export const usageContinueAt = writable<Record<string, number>>({});

interface Pending {
  limitId: string;
  provider: string;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, Pending>();
let stopWatching: (() => void) | null = null;

/** The chats this service owns: the ones that are not drawn all the time. */
export function ownsUsageContinue(record: Pick<StructuredSessionRecord, 'listChat' | 'standalone' | 'side'> | null | undefined): boolean {
  return Boolean(record && !record.side && (record.listChat || record.standalone));
}

function setContinueAt(recordId: string, at: number | null): void {
  usageContinueAt.update((all) => {
    if (at === null) {
      if (!(recordId in all)) return all;
      const next = { ...all };
      delete next[recordId];
      return next;
    }
    return all[recordId] === at ? all : { ...all, [recordId]: at };
  });
}

function cancel(recordId: string): void {
  const entry = pending.get(recordId);
  if (entry) clearTimeout(entry.timer);
  pending.delete(recordId);
  setContinueAt(recordId, null);
}

/** Look at one chat and start, keep or cancel its wait. */
export function evaluateUsageContinue(recordId: string): void {
  const record = get(structuredSessions)[recordId];
  if (!record || !ownsUsageContinue(record) || record.archived || !get(chatUsageAutoContinue)) {
    cancel(recordId);
    return;
  }
  const paneId = findPaneForRecord(recordId);
  const live = paneId !== null ? structuredChatProvider(record.provider)?.get(paneId) ?? null : null;
  if (live && (live.status === 'working' || live.status === 'starting')) {
    cancel(recordId);
    return;
  }
  // A running agent holds its own turns; before it starts, the journal has them.
  const items = live?.items.length ? live.items : recordItemsSnapshot(recordId);
  const limit = trailingUsageLimit(items);
  if (!limit?.resetsAt || record.continuedLimitId === limit.id) {
    cancel(recordId);
    return;
  }
  const existing = pending.get(recordId);
  if (existing && existing.limitId === limit.id) {
    if (existing.provider === record.provider) return;
    // The agent changed while this chat waited: the new one gets the handover,
    // not a "continue" meant for the old one.
    cancel(recordId);
    updateStandaloneStructuredRecord(recordId, { continuedLimitId: limit.id });
    return;
  }
  cancel(recordId);
  const at = limit.resetsAt + AFTER_RESET_MS;
  const timer = setTimeout(() => { void fire(recordId, limit.id, record.provider); }, Math.min(Math.max(0, at - Date.now()), 2_000_000_000));
  pending.set(recordId, { limitId: limit.id, provider: record.provider, timer });
  setContinueAt(recordId, at);
}

async function fire(recordId: string, limitId: string, provider: string): Promise<void> {
  pending.delete(recordId);
  setContinueAt(recordId, null);
  const record = get(structuredSessions)[recordId];
  // The agent changed since the limit: the new one picked up through the handover.
  if (!record || record.provider !== provider || record.archived || record.continuedLimitId === limitId) return;
  if (!get(chatUsageAutoContinue)) return;
  updateStandaloneStructuredRecord(recordId, { continuedLimitId: limitId });
  try {
    await sendStandaloneStructuredMessage(recordId, CONTINUE_PROMPT);
  } catch (error) {
    console.warn('Could not continue the chat after its usage limit reset', recordId, error);
  }
}

/** Every owned chat, e.g. at startup or when the setting is turned on. */
export function scanUsageContinue(): void {
  for (const record of Object.values(get(structuredSessions))) {
    if (ownsUsageContinue(record)) evaluateUsageContinue(record.id);
  }
}

/** Start watching. Safe to call more than once. */
export function startUsageContinue(): () => void {
  if (stopWatching) return stopWatching;
  const offEvents = subscribeStructuredEvents((paneId) => {
    const record = recordForPane(paneId);
    if (ownsUsageContinue(record)) evaluateUsageContinue(record!.id);
  });
  // An agent switch, archive or delete changes the record: look again at the waiting ones.
  const offRecords = structuredSessions.subscribe(() => {
    for (const recordId of [...pending.keys()]) evaluateUsageContinue(recordId);
  });
  let first = true;
  const offSetting = chatUsageAutoContinue.subscribe((on) => {
    if (first) { first = false; return; }
    if (on) scanUsageContinue();
    else for (const recordId of [...pending.keys()]) cancel(recordId);
  });
  // A chat still being read back from disk looks empty, so its limit would be missed.
  const startup = setTimeout(() => {
    whenJournalsLoaded(() => { if (stopWatching) scanUsageContinue(); });
  }, STARTUP_SCAN_DELAY_MS);
  stopWatching = () => {
    offEvents();
    offRecords();
    offSetting();
    clearTimeout(startup);
    for (const recordId of [...pending.keys()]) cancel(recordId);
    stopWatching = null;
  };
  return stopWatching;
}
