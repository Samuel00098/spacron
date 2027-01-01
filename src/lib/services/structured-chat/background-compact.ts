/**
 * Non-blocking background context compaction coordinator for structured chats.
 *
 * Handles three paths cleanly from one state machine per pane:
 * 1. Immediate background compact (`startBackgroundCompact` while idle).
 * 2. Deferred/queued compact while mid-turn (`/compact` or button click during
 *    `working` -> runs automatically the moment the turn reaches `ready`).
 * 3. Optional auto background compact at >= 80% context window (`maybeAutoBackgroundCompact`).
 */
import { get, writable } from '$lib/stores/storeCompat';
import { backgroundAutoCompact } from '$lib/stores/settings';
import { showToast } from '$lib/stores/notification';
import { formatTokens } from '$lib/services/terminal-chat';
import { offersCompact } from './auto-compact';
import { compactStructuredSession } from './session-store';
import {
  compactStructuredChat,
  getStructuredChat,
  structuredChatProvider,
  subscribeStructuredChat,
} from './registry';
import type { StructuredChatState } from './provider';

export type BackgroundCompactStatus = 'idle' | 'queued' | 'running' | 'done' | 'failed';

export interface BackgroundCompactEntry {
  paneId: number;
  agent: string;
  status: BackgroundCompactStatus;
  tokensBefore: number | null;
  tokensAfter: number | null;
  automatic: boolean;
  error?: string;
  updatedAt: number;
}

export const AUTO_COMPACT_TRIGGER_RATIO = 0.8;
const AUTO_COMPACT_RESET_RATIO = 0.7;

export const backgroundCompactByPane = writable<Record<number, BackgroundCompactEntry>>({});

const queuedWatchers = new Map<number, () => void>();
const autoCompactedHighWater = new Set<number>();

function setEntry(paneId: number, entry: BackgroundCompactEntry | null): void {
  backgroundCompactByPane.update((map) => {
    const next = { ...map };
    if (entry) next[paneId] = entry;
    else delete next[paneId];
    return next;
  });
}

function stopWatcher(paneId: number): void {
  const unsub = queuedWatchers.get(paneId);
  if (unsub) {
    queuedWatchers.delete(paneId);
    try { unsub(); } catch { /* ignore */ }
  }
}

export function getBackgroundCompact(paneId: number): BackgroundCompactEntry | null {
  return get(backgroundCompactByPane)[paneId] ?? null;
}

/** True when this structured agent can compact (natively, via `/compact`, or locally). */
export function canBackgroundCompact(agent: string | null | undefined, state?: StructuredChatState | null): boolean {
  if (!agent) return false;
  const provider = structuredChatProvider(agent);
  if (!provider) return false;
  if (provider.capabilities?.compact === 'native') return true;
  if (offersCompact(state?.availableCommands)) return true;
  return provider.capabilities?.compact !== 'unsupported';
}

/** Format a compact before/after summary such as `142k → 34k (-76%)`. */
export function formatCompactSavings(before: number | null, after: number | null): string | null {
  if (before == null || before <= 0) return null;
  if (after == null || after >= before) return `${formatTokens(before)} tokens`;
  const pct = Math.round(((before - after) / before) * 100);
  return `${formatTokens(before)} → ${formatTokens(after)} (-${pct}%)`;
}

async function runCompactNow(agent: string, paneId: number, automatic: boolean): Promise<boolean> {
  stopWatcher(paneId);
  const provider = structuredChatProvider(agent);
  if (!provider) return false;

  const beforeState = getStructuredChat(agent, paneId);
  const tokensBefore = beforeState?.contextUsed ?? null;

  setEntry(paneId, {
    paneId,
    agent,
    status: 'running',
    tokensBefore,
    tokensAfter: null,
    automatic,
    updatedAt: Date.now(),
  });

  try {
    compactStructuredSession(paneId);
    const native = provider.capabilities?.compact === 'native' || offersCompact(beforeState?.availableCommands);
    if (native) {
      await compactStructuredChat(agent, paneId, automatic);
    }
    const afterState = getStructuredChat(agent, paneId);
    const tokensAfter = afterState?.contextUsed ?? null;
    setEntry(paneId, {
      paneId,
      agent,
      status: 'done',
      tokensBefore,
      tokensAfter,
      automatic,
      updatedAt: Date.now(),
    });
    const savings = formatCompactSavings(tokensBefore, tokensAfter);
    showToast(
      savings
        ? `${automatic ? 'Auto-compacted' : 'Compacted'} context (${savings}).`
        : `${automatic ? 'Auto-compacted' : 'Compacted'} conversation context.`,
      'success',
      4000,
    );
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setEntry(paneId, {
      paneId,
      agent,
      status: 'failed',
      tokensBefore,
      tokensAfter: null,
      automatic,
      error: message,
      updatedAt: Date.now(),
    });
    showToast(`Context compaction failed: ${message}`, 'error', 5000);
    return false;
  }
}

/**
 * Trigger context compaction in the background. If the agent is mid-turn
 * (`working`), queues compaction and runs it automatically when the turn ends.
 */
export async function startBackgroundCompact(
  agent: string,
  paneId: number,
  options?: { automatic?: boolean },
): Promise<'running' | 'queued' | 'done' | 'failed' | 'noop'> {
  const automatic = Boolean(options?.automatic);
  const existing = getBackgroundCompact(paneId);
  if (existing && (existing.status === 'running' || existing.status === 'queued')) {
    return existing.status;
  }
  const provider = structuredChatProvider(agent);
  if (!provider) return 'noop';
  const state = getStructuredChat(agent, paneId);

  if (state?.status === 'working' || state?.status === 'starting') {
    stopWatcher(paneId);
    setEntry(paneId, {
      paneId,
      agent,
      status: 'queued',
      tokensBefore: state.contextUsed ?? null,
      tokensAfter: null,
      automatic,
      updatedAt: Date.now(),
    });
    const unsub = subscribeStructuredChat(agent, () => {
      const current = getStructuredChat(agent, paneId);
      if (!current || current.status === 'closed' || current.status === 'failed') {
        cancelQueuedBackgroundCompact(paneId);
        return;
      }
      if (current.status === 'ready') {
        void runCompactNow(agent, paneId, automatic);
      }
    });
    queuedWatchers.set(paneId, unsub);
    return 'queued';
  }

  const ok = await runCompactNow(agent, paneId, automatic);
  return ok ? 'done' : 'failed';
}

/** Cancel a pending deferred compaction for `paneId`. */
export function cancelQueuedBackgroundCompact(paneId: number): void {
  stopWatcher(paneId);
  const existing = getBackgroundCompact(paneId);
  if (existing?.status === 'queued') {
    setEntry(paneId, null);
  }
}

/** Forget state and watchers for a closed/reset pane. */
export function clearBackgroundCompact(paneId: number): void {
  stopWatcher(paneId);
  autoCompactedHighWater.delete(paneId);
  setEntry(paneId, null);
}

/**
 * Evaluate whether an idle structured chat crossed the 80% context window
 * threshold while `backgroundAutoCompact` is enabled. Runs at most once per
 * high-water crossing until usage drops below 70%.
 */
export function maybeAutoBackgroundCompact(
  agent: string | null | undefined,
  paneId: number,
  state: StructuredChatState | null | undefined,
): boolean {
  if (!agent || !state || !get(backgroundAutoCompact)) return false;
  const used = state.contextUsed;
  const windowSize = state.contextWindow;
  if (!used || !windowSize || windowSize <= 0) return false;

  const ratio = used / windowSize;
  if (ratio < AUTO_COMPACT_RESET_RATIO) {
    autoCompactedHighWater.delete(paneId);
    return false;
  }
  if (ratio < AUTO_COMPACT_TRIGGER_RATIO) return false;
  if (state.status !== 'ready') return false;
  if (autoCompactedHighWater.has(paneId)) return false;
  if (!canBackgroundCompact(agent, state)) return false;

  const existing = getBackgroundCompact(paneId);
  if (existing && (existing.status === 'running' || existing.status === 'queued')) return false;

  autoCompactedHighWater.add(paneId);
  void startBackgroundCompact(agent, paneId, { automatic: true });
  return true;
}

/** For unit tests. */
export function __resetBackgroundCompactForTests(): void {
  for (const paneId of [...queuedWatchers.keys()]) stopWatcher(paneId);
  autoCompactedHighWater.clear();
  backgroundCompactByPane.set({});
}
