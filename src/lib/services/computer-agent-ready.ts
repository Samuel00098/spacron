/**
 * Keeps the picked agent started with an empty chat while the pill is waiting
 * for a task, so the first message does not wait for it to load.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { computerUseSupported } from '$lib/stores/computerUse';
import { accountsState, activeAccount, refreshAccounts } from '$lib/stores/agentAccounts';
import {
  detachStructuredPaneForRecord, structuredSessions, updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import {
  createDraftStandaloneStructuredChat, ensureStandaloneRecordStarted, removeStandaloneStructuredChat,
} from '$lib/services/structured-chat/standalone-structured';
import type { ComputerAgentChoice } from './computer-agent';

const STORAGE_KEY = 'spacron_computer_agent_ready';

interface ReadyChat { recordId: string; key: string }

/** True while the agent is loading, for the pill to say so. */
export const computerAgentLoading = writable(false);

/** The empty chat. Saved, so a restart uses it again instead of leaving it behind. */
let ready: ReadyChat | null = readSaved();
/** From before a restart: its session was never saved, so it cannot be resumed. */
let leftover = ready !== null;
let accountsLoaded = false;
/** A pick that would not start is not tried again and again. */
let failedKey: string | null = null;
let wanted: ComputerAgentChoice | null = null;
/** Changes run one after another; each acts on the latest pick. */
let queue: Promise<void> = Promise.resolve();
let queued = false;
/** The start of the latest pick. */
let loading: Promise<void> = Promise.resolve();

function readSaved(): ReadyChat | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return typeof saved?.recordId === 'string' && typeof saved.key === 'string' ? saved : null;
  } catch { return null; }
}

function setReady(next: ReadyChat | null): void {
  ready = next;
  try {
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* restricted storage */ }
}

/** The agents known to take a thinking level. One whose model has none ignores it. */
export function thinkingCanBeSet(provider: ComputerAgentChoice['provider']): boolean {
  return ['claude', 'codex', 'antigravity', 'opencode'].includes(provider);
}

/** Clicking through an app is many small steps, so think briefly on each unless told otherwise. */
function effortFor(choice: ComputerAgentChoice): string | null {
  if (!thinkingCanBeSet(choice.provider) || choice.thinking === 'agent') return null;
  return choice.thinking || 'low';
}

/** An empty chat for the pill, on the picked agent. */
export function createComputerAgentChat(choice: ComputerAgentChoice): string {
  const { id } = createDraftStandaloneStructuredChat({
    provider: choice.provider, model: choice.model, access: choice.access, effort: effortFor(choice), fromPill: true,
  });
  if (choice.fast) updateStandaloneStructuredRecord(id, { fast: true });
  return id;
}

/** The account too: a chat keeps the one it was made with. */
function keyOf(choice: ComputerAgentChoice): string {
  return JSON.stringify([choice.provider, choice.model, choice.access, effortFor(choice), choice.fast === true, activeAccount(get(accountsState), choice.provider)?.id ?? null]);
}

/** Have this agent started and waiting, or (null) stop the one that is. */
export function keepComputerAgentReady(choice: ComputerAgentChoice | null): void {
  wanted = choice;
  if (queued) return;
  queued = true;
  queue = queue.then(settle).catch((error) => console.error('[computer-agent] could not start the agent early:', error));
}

async function settle(): Promise<void> {
  queued = false;
  // The chat keeps the account it is made with, so know the accounts first.
  if (wanted && !accountsLoaded) {
    accountsLoaded = true;
    await refreshAccounts();
  }
  if (ready && !get(structuredSessions)[ready.recordId]) setReady(null);
  if (ready && wanted && ready.key !== keyOf(wanted)) {
    const old = ready.recordId;
    setReady(null);
    // The new agent need not wait for the old one to load and close.
    void removeStandaloneStructuredChat(old).catch((error) => console.error('[computer-agent] could not remove the unused chat:', error));
  }
  if (!wanted) {
    failedKey = null;
    if (ready) {
      const { recordId } = ready;
      await loading;
      if (!wanted && ready?.recordId === recordId) await stopChatAgent(recordId);
    }
    return;
  }
  // Also lets the switch reach the tool server, which the agent asks for its tools.
  if (!await computerUseSupported() || !wanted) return;
  const key = keyOf(wanted);
  // Picked again while that was checked: the next round is already queued.
  if (key === failedKey || (ready && ready.key !== key)) return;
  if (ready && leftover) updateStandaloneStructuredRecord(ready.recordId, { nativeSessionId: null });
  leftover = false;
  if (!ready) setReady({ key, recordId: createComputerAgentChat(wanted) });
  computerAgentLoading.set(true);
  // Not waited for, so another pick starts at once. A failure is not shown: the
  // first task tries again and says what is wrong.
  const mine: Promise<void> = ensureStandaloneRecordStarted(ready!.recordId, 'Computer agent')
    .then(() => {}, () => { if (wanted && keyOf(wanted) === key) failedKey = key; })
    .finally(() => { if (loading === mine) computerAgentLoading.set(false); });
  loading = mine;
}

/** The waiting chat, for its first task. It may still be loading; sending waits for that. */
export function takeReadyChat(choice: ComputerAgentChoice): string | null {
  if (!ready || ready.key !== keyOf(choice) || !get(structuredSessions)[ready.recordId]) return null;
  const { recordId } = ready;
  setReady(null);
  return recordId;
}

/** Free a pill chat's agent. The chat stays and starts again when it is used. */
export async function stopChatAgent(recordId: string): Promise<void> {
  const blank = ready?.recordId === recordId;
  await detachStructuredPaneForRecord(recordId);
  // Agents do not save a session nothing was said in, so there is none to resume.
  if (blank) updateStandaloneStructuredRecord(recordId, { nativeSessionId: null });
}
