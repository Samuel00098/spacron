/**
 * Settings > Chat > "Switch account when a usage limit is reached" (off by
 * default): a chat stopped by a limit moves to another saved account of the same
 * agent that still has usage left, and carries on.
 *
 * - Only a turn that ran while the app was open counts, so opening an old chat
 *   that ended on a limit never moves it.
 * - The account the user has selected for new chats is not changed.
 * - With no other account to use, the chat is left as it was, and
 *   `usage-continue` can still continue it after the reset.
 */
import { get } from '$lib/stores/storeCompat';
import { chatUsageAutoSwitchAccount } from '$lib/stores/chatViewSettings';
import { fetchAccountUsage } from '$lib/stores/agentAccounts';
import { buildAccountRoster, chooseSuccessor, findReading, isExhausted } from '$lib/services/orchestrator/agent-failover';
import { trailingUsageLimit } from '$lib/services/terminal-chat-rich';
import { sendStructuredChat, structuredChatProvider } from './registry';
import {
  findPaneForRecord,
  recordForPane,
  structuredSessions,
  subscribeStructuredEvents,
  switchStructuredAccount,
  updateStandaloneStructuredRecord,
  type StructuredSessionRecord,
} from './session-store';
import { CONTINUE_PROMPT } from './usage-continue';

/** How long a spent account is left alone when its reset time is unknown. */
const UNKNOWN_RESET_MS = 60 * 60_000;

/** Chats whose agent has worked since the app started. */
const worked = new Set<string>();
const switching = new Set<string>();
/** When each spent account can be tried again. Usage numbers lag behind a limit. */
const spentUntil = new Map<string, number>();
let stopWatching: (() => void) | null = null;

const accountKey = (command: string, accountId: string | null | undefined) => `${command}:${accountId ?? 'default'}`;

function canSwitch(record: StructuredSessionRecord | null | undefined): record is StructuredSessionRecord {
  return Boolean(record && !record.side && !record.subagent && !record.archived && !record.arenaMetrics);
}

/** The limit this chat is stopped at right now, if any. */
function stoppedAt(recordId: string) {
  const record = get(structuredSessions)[recordId];
  const paneId = canSwitch(record) ? findPaneForRecord(recordId) : null;
  const live = record && paneId !== null ? structuredChatProvider(record.provider)?.get(paneId) : null;
  if (!record || paneId === null || !live) return null;
  if (live.status === 'working' || live.status === 'starting') {
    if (live.status === 'working') worked.add(recordId);
    return null;
  }
  if (!worked.has(recordId)) return null;
  const limit = trailingUsageLimit(live.items);
  return limit && record.continuedLimitId !== limit.id ? { record, limit } : null;
}

export async function evaluateAccountSwitch(recordId: string): Promise<void> {
  const stopped = stoppedAt(recordId);
  if (!stopped || switching.has(recordId) || !get(chatUsageAutoSwitchAccount)) return;
  const { record, limit } = stopped;
  switching.add(recordId);
  // One try per limit, whether or not an account is found.
  worked.delete(recordId);
  try {
    const command = record.preset ?? record.provider;
    const accounts = buildAccountRoster([], await fetchAccountUsage(true));
    // An answer can talk about rate limits without being stopped by one. With no
    // reset time in it, the account's own numbers have to agree.
    if (!limit.resetsAt && !isExhausted(findReading(accounts, command, record.accountId ?? 'default'))) return;
    spentUntil.set(accountKey(record.provider, record.accountId), limit.resetsAt ?? Date.now() + UNKNOWN_RESET_MS);
    const roster = accounts.filter((row) => (spentUntil.get(accountKey(record.provider, row.accountId)) ?? 0) <= Date.now());
    const next = chooseSuccessor(roster, { command, accountId: record.accountId ?? 'default' }, { allowCrossProvider: false })?.candidate;
    if (!next?.accountId) return;
    // Reading usage takes a moment: the user may have written, moved or closed the chat.
    worked.add(recordId);
    const still = stoppedAt(recordId);
    worked.delete(recordId);
    if (!still || still.limit.id !== limit.id || still.record.accountId !== record.accountId || !get(chatUsageAutoSwitchAccount)) return;
    updateStandaloneStructuredRecord(recordId, { continuedLimitId: limit.id });
    if (!await switchStructuredAccount(recordId, { id: next.accountId, label: next.label })) return;
    const paneId = findPaneForRecord(recordId);
    if (paneId !== null) await sendStructuredChat(record.provider, paneId, CONTINUE_PROMPT);
  } catch (error) {
    console.warn('Could not move the chat to another account', recordId, error);
  } finally {
    switching.delete(recordId);
  }
}

/** Start watching. Safe to call more than once. */
export function startUsageAccountSwitch(): () => void {
  if (stopWatching) return stopWatching;
  const off = subscribeStructuredEvents((paneId) => {
    const record = recordForPane(paneId);
    if (record) void evaluateAccountSwitch(record.id);
  });
  stopWatching = () => {
    off();
    worked.clear();
    spentUntil.clear();
    stopWatching = null;
  };
  return stopWatching;
}
