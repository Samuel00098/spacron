/**
 * Inbox — the durable read-state layer under the agent notification stack.
 *
 * The problem this solves: a toast is transient. An agent finishes while you're
 * looking at another window, its card auto-clears after ten seconds, and the
 * only trace is a chime you didn't hear. "An agent needs you" has to be a queue
 * that survives inattention, not an event you can miss.
 *
 * **This module deliberately stores no message content.** The mailbox log
 * (`mailbox.ts`) and the chat completion cards (`stores/orchestrator.ts`) are
 * already the persisted sources of truth for *what happened*; duplicating them
 * here would give us two copies to keep in step. All this file owns is per-entry
 * read, dismissed and cleared state plus the bulk-clear timestamp boundary, and
 * the pure merge that presents both sources as one time-ordered list.
 *
 * Read and dismissed are genuinely different, and conflating them is the bug
 * this feature exists to fix:
 *
 * - **dismissed** — drop it from the floating stack. Set when the user clicks
 *   the card's close button, *and* when a finished card auto-clears on its
 *   timer.
 * - **read** — the user actually saw it. Set only by a deliberate act (closing
 *   the card, or opening the inbox). An auto-clear is precisely the case where
 *   the user was not looking, so it must NOT mark read — the entry leaves the
 *   corner and stays bold in the inbox.
 *
 * Persistence mirrors `mailbox.ts`: `$lib/services/project-state`, app config
 * dir, never the user's repository.
 */

import { writable, get } from '$lib/stores/storeCompat';
import { readProjectState, writeProjectState } from '$lib/services/project-state';
import type { MailboxCard, MailboxKind } from './mailbox';
import type { BugProof } from '$lib/services/bug-proof';

/** Cap the id lists so a long-lived project can't grow this file without bound. */
export const MAX_TRACKED_IDS = 500;
/** Identical reports without a session identity are likely retried delivery. */
export const ANONYMOUS_STATUS_REPORT_DEDUPE_MS = 2 * 60 * 1000;

export type InboxStatus = 'done' | 'failed' | 'blocked' | 'update' | 'proof' | MailboxKind;

/**
 * The facts a row keeps back until the user opens it.
 *
 * The collapsed row is a two-line scan — who, what, and enough of the message
 * to decide whether it matters. Everything that answers "so what actually
 * happened?" lives here and is rendered only once the row is expanded, so the
 * queue stays scannable without the detail being lost. Like the rest of this
 * module it is derived on every merge from the mailbox log and the chat cards;
 * nothing here is persisted.
 */
export interface InboxEntryDetail {
  /** What the agent said in its own words — `report_status` detail, the
   *  blocked prompt, or the failure. Already ANSI-stripped upstream. */
  reason?: string;
  /** The AI recap of the turn, when one was produced. */
  summary?: string;
  /** True while the recap call is still in flight. */
  summaryPending?: boolean;
  /** How long the turn ran, when known. */
  elapsedSec?: number | null;
  /** How the turn end became known — decides what the expanded row may claim. */
  endedBy?: 'declared' | 'exit' | 'inferred';
  /**
   * The chain of agents this work passed through, when it passed through more
   * than one. Present only for a task that was handed over on a usage limit.
   *
   * Kept separate from `reason` and `summary` because it makes a different kind
   * of claim: those two are what an agent said and what a model made of it,
   * while this is what Spacron observed — how much headroom was left, how many
   * files each agent left on the branch, and how each one stopped.
   */
  handover?: string;
  /** Recipient of a directed message; null means the whole team. */
  to?: string | null;
  /** Files a message claimed or released. */
  files?: string[];
  /** The worktree branch a handoff quotes. */
  worktreeBranch?: string;
  /** The orchestrator task, so the expanded row can offer "Show terminal". */
  taskId?: string | null;
  /** For a failure: what the user should do about it, in plain words. */
  nextStep?: string;
  /** For a failure: the raw error output, shown behind a toggle. */
  technical?: string;
}

export interface InboxEntry {
  projectId?: string;
  /** The underlying message id — a mailbox message id or a chat message id. */
  id: string;
  /** `proof` rows come from the local bug-proof store, not from this module. */
  kind: 'mail' | 'completion' | 'update' | 'proof';
  ts: number;
  read: boolean;
  /** The agent the entry is about, for the row's leading label. */
  agentName: string;
  /** The CLI/provider that performed a completion, when known. */
  agentType?: string | null;
  /** One-line headline: the task title, or the mailbox message's subject line. */
  title: string;
  /** Longer supporting text — the AI recap, or the message body. */
  body: string;
  status: InboxStatus;
  /** True when the entry wants a human decision rather than just informing. */
  actionable: boolean;
  /** Everything the expanded row shows and the collapsed one doesn't. */
  detail: InboxEntryDetail;
  /** Local proof carried only by `proof` rows; never persisted in inbox state. */
  proof?: BugProof;
}

/**
 * Structural shape of a chat message carrying a completion card. Declared here
 * rather than imported from `stores/orchestrator` on purpose: that module is
 * ~3k lines and imports the mailbox, so importing it back would close a cycle.
 * `ChatMessage` satisfies this structurally.
 */
export interface CompletionLike {
  id: string;
  ts: number;
  completion?: {
    status: 'done' | 'failed' | 'blocked';
    agentName: string;
    agentType?: string | null;
    taskTitle: string;
    elapsedSec: number | null;
    reason?: string | null;
    summary?: string | null;
    summaryPending?: boolean;
    /** How the turn end became known: reported, observed, or assumed. */
    endedBy?: 'declared' | 'exit' | 'inferred';
    /** True for a turn end that must not interrupt — inbox only. */
    silent?: boolean;
    /** The chain of agents this work passed through, when it was handed over. */
    handover?: string | null;
    /** The orchestrator task this turn belonged to, when one exists. */
    taskId?: string | null;
  } | null;
}

export interface InboxState {
  /** Entry ids the user has actually seen. */
  read: string[];
  /** Entry ids cleared from the floating stack (deliberately or on a timer). */
  dismissed: string[];
  /** Entry ids explicitly cleared from the inbox panel view by the user. */
  cleared: string[];
  /** Timestamp boundary for a bulk clear, including entries beyond the visible page. */
  clearedBefore: number;
}

function emptyState(): InboxState {
  return { read: [], dismissed: [], cleared: [], clearedBefore: 0 };
}

/** In-memory mirror of every project's inbox state, keyed by projectId. */
export const inboxState = writable<Record<string, InboxState>>({});

/**
 * Whether the inbox popover is showing. Lives here rather than in a UI store so
 * the whole feature is one module — the titlebar bell and the panel are its only
 * two consumers. Not persisted: the inbox opens closed every launch.
 */
export const isInboxOpen = writable<boolean>(false);

export function toggleInbox(): void {
  isInboxOpen.update((open) => !open);
}

export function closeInbox(): void {
  isInboxOpen.set(false);
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

/** Append ids to a tracked list, deduped and capped (oldest dropped first). */
export function addTrackedIds(list: string[], ids: string[], max: number = MAX_TRACKED_IDS): string[] {
  const seen = new Set(list);
  const fresh = ids.filter((id) => id && !seen.has(id));
  if (!fresh.length) return list;
  const next = [...list, ...fresh];
  return next.length > max ? next.slice(-max) : next;
}

/** Format a completion's human name and CLI/provider without duplicating them. */
export function formatAgentIdentity(agentName: string, agentType?: string | null): string {
  const name = agentName.trim() || 'Agent';
  const type = agentType?.trim();
  if (!type || type.toLowerCase() === name.toLowerCase()) return name;
  return `${name} · ${type}`;
}

/** Build an inbox entry from an actionable mailbox card. */
export function mailEntry(card: MailboxCard, read: boolean): InboxEntry {
  const title =
    card.kind === 'handoff'
      ? `Handed off to ${card.to ?? 'the team'}`
      : card.kind === 'ask'
        ? 'Needs a decision'
        : 'Reported back';
  return {
    id: card.id,
    kind: 'mail',
    ts: card.createdAt,
    read,
    agentName: card.from,
    title,
    body: card.text,
    status: card.kind,
    actionable: card.actionable,
    detail: {
      to: card.to,
      files: card.files,
      worktreeBranch: card.worktreeBranch,
      taskId: card.taskId,
    },
  };
}

/**
 * Build an inbox entry from a chat completion card. Returns null for a chat
 * message that isn't a completion, so callers can map-and-filter in one pass.
 */
export function completionEntry(msg: CompletionLike, read: boolean): InboxEntry | null {
  const c = msg.completion;
  if (!c) return null;
  // A finish nobody reported, only guessed from output going quiet ("went
  // quiet, with no completion reported"), is not news: a long compile looks
  // the same, and a real finish is declared by the agent. These rows filled
  // the inbox with noise, so they are left out of it (and its unread count)
  // entirely; the card itself still stands in the conversation that owns it.
  if (c.status === 'done' && c.endedBy === 'inferred') return null;
  return {
    id: msg.id,
    kind: 'completion',
    ts: msg.ts,
    read,
    agentName: c.agentName,
    agentType: c.agentType,
    title: c.taskTitle,
    body: completionBody(c),
    status: c.status,
    // Only a stalled or failed agent is actually waiting on the user; a clean
    // finish is information, not a task.
    actionable: c.status !== 'done',
    // The row body picks *one* of reason/summary; the expanded view shows both
    // when both exist, because the recap and the agent's own words are
    // different claims and reading only the recap loses what it was told.
    detail: {
      reason: c.reason?.trim() || undefined,
      summary: c.summary?.trim() || undefined,
      summaryPending: c.summaryPending,
      elapsedSec: c.elapsedSec,
      endedBy: c.endedBy,
      handover: c.handover?.trim() || undefined,
      taskId: c.taskId ?? null,
    },
  };
}

/**
 * The line an inbox row actually shows.
 *
 * An inbox whose rows are a name and a title tells you nothing you did not
 * already know — the whole point of the row is *what happened*. So this never
 * returns an empty string: it prefers the real message and falls back through
 * progressively weaker ones rather than rendering a blank.
 *
 * In order: the AI recap of the turn, then whatever the agent said itself (its
 * `report_status` detail, the blocked prompt, the failure), then — only when
 * there is genuinely nothing — a sentence stating the outcome, which at least
 * distinguishes a turn the agent finished from one that merely went quiet.
 */
export function completionBody(c: NonNullable<CompletionLike['completion']>): string {
  const said = c.summary?.trim() || c.reason?.trim();
  if (said) return said;
  if (c.summaryPending) return 'Summarising what it did…';
  if (c.status === 'failed') return 'The agent stopped without finishing.';
  if (c.status === 'blocked') return 'The agent is waiting for you.';
  if (c.endedBy === 'inferred') return 'Went quiet, with no completion reported.';
  if (c.endedBy === 'exit') return 'The agent process exited.';
  return 'Finished its turn.';
}

/**
 * Merge both sources into one newest-first list, stamping read state. This is
 * the whole view model — the panel renders exactly what this returns.
 */
export function mergeInboxEntries(
  cards: MailboxCard[],
  messages: CompletionLike[],
  read: ReadonlySet<string>,
  cleared: ReadonlySet<string> = new Set(),
  clearedBefore = 0,
): InboxEntry[] {
  const entries: InboxEntry[] = [
    ...cards
      .filter((card) => !cleared.has(card.id) && card.createdAt > clearedBefore)
      .map((card) => mailEntry(card, read.has(card.id))),
    ...messages
      .filter((msg) => msg.ts > clearedBefore)
      .map((msg) => completionEntry(msg, read.has(msg.id)))
      .filter((e): e is InboxEntry => e !== null),
  ];
  // Newest first: the inbox is read top-down, unlike the floating stack, which
  // grows toward the corner.
  const newestFirst = entries.sort((a, b) => b.ts - a.ts);
  const merged: InboxEntry[] = [];
  const anonymousReports = new Map<string, number>();
  const hidden = new Set(cleared);
  const seen = new Set<string>();
  for (const entry of newestFirst) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const isAnonymousStatusReport =
      entry.kind === 'completion' &&
      entry.agentName === 'An agent' &&
      entry.agentType == null &&
      entry.title === 'Status report' &&
      entry.detail.taskId == null;
    if (!isAnonymousStatusReport) {
      merged.push(entry);
      continue;
    }

    const signature = JSON.stringify([entry.status, entry.body]);
    const priorIndex = anonymousReports.get(signature);
    if (priorIndex !== undefined) {
      const prior = merged[priorIndex];
      if (prior.ts - entry.ts <= ANONYMOUS_STATUS_REPORT_DEDUPE_MS) {
        // Clearing either copy hides the group, including late retries.
        if (cleared.has(entry.id)) hidden.add(prior.id);
        // Preserve acknowledgement if any repeated row was already read.
        if (entry.read && !prior.read) merged[priorIndex] = { ...prior, read: true };
        continue;
      }
    }
    anonymousReports.set(signature, merged.length);
    merged.push(entry);
  }
  return merged.filter((entry) => !hidden.has(entry.id));
}

/** How many entries still want the user's attention. */
export function countUnread(entries: InboxEntry[]): number {
  return entries.reduce((n, e) => (e.read ? n : n + 1), 0);
}

// ─── Store access ────────────────────────────────────────────────────────────

function projectState(all: Record<string, InboxState>, projectId: string): InboxState {
  return all[projectId] ?? emptyState();
}

/** Read-state for a project as a set, for `mergeInboxEntries`. */
export function getReadIds(projectId: string): Set<string> {
  return new Set(projectState(get(inboxState), projectId).read);
}

/** Dismissed-state for a project as a set, for the floating stack's filter. */
export function getDismissedIds(projectId: string): Set<string> {
  return new Set(projectState(get(inboxState), projectId).dismissed);
}

/** Cleared-state for a project as a set, for filtering cleared entries out of the inbox view. */
export function getClearedIds(projectId: string): Set<string> {
  return new Set(projectState(get(inboxState), projectId).cleared ?? []);
}

/** Timestamp cutoff used by the inbox's bulk-clear action. */
export function getClearedBefore(projectId: string): number {
  return projectState(get(inboxState), projectId).clearedBefore ?? 0;
}

function update(projectId: string, fn: (state: InboxState) => InboxState): void {
  inboxState.update((all) => {
    const next = fn(projectState(all, projectId));
    return { ...all, [projectId]: next };
  });
  void flushProjectInbox(projectId);
}

/** Mark entries as seen by the user. Idempotent. */
export function markRead(projectId: string, ids: string[]): void {
  if (!projectId || !ids.length) return;
  update(projectId, (state) => ({ ...state, read: addTrackedIds(state.read, ids) }));
}

/** Clear entries from the floating stack without claiming the user read them. */
export function markDismissed(projectId: string, ids: string[]): void {
  if (!projectId || !ids.length) return;
  update(projectId, (state) => ({ ...state, dismissed: addTrackedIds(state.dismissed, ids) }));
}

/** Explicitly clear entry ids from the inbox panel view (and mark read + dismissed). */
export function clearInbox(projectId: string, ids: string[]): void {
  if (!projectId || !ids.length) return;
  update(projectId, (state) => ({
    ...state,
    read: addTrackedIds(state.read, ids),
    dismissed: addTrackedIds(state.dismissed, ids),
    cleared: addTrackedIds(state.cleared ?? [], ids),
  }));
}

/** Clear the whole current history, including entries hidden beyond the visible limit. */
export function clearAllInbox(projectId: string, visibleIds: string[] = []): void {
  if (!projectId) return;
  update(projectId, (state) => ({
    ...state,
    read: addTrackedIds(state.read, visibleIds),
    dismissed: addTrackedIds(state.dismissed, visibleIds),
    cleared: addTrackedIds(state.cleared, visibleIds),
    clearedBefore: Math.max(state.clearedBefore ?? 0, Date.now()),
  }));
}

/**
 * The user closed a card by hand — that is both an acknowledgement and a
 * dismissal, so it sets both bits in one write.
 */
export function acknowledge(projectId: string, id: string): void {
  if (!projectId || !id) return;
  // Spread the rest of state first — an ack is read + dismissed but must not
  // wipe the `cleared` list (or any future field) while it's at it. Every
  // sibling update here spreads; this one was the lone object that didn't.
  update(projectId, (state) => ({
    ...state,
    read: addTrackedIds(state.read, [id]),
    dismissed: addTrackedIds(state.dismissed, [id]),
  }));
}

/** Mark every currently-visible entry read (the inbox's "clear" action). */
export function markAllRead(projectId: string, entries: InboxEntry[]): void {
  markRead(
    projectId,
    entries.filter((e) => !e.read).map((e) => e.id),
  );
}

// ─── Persistence ─────────────────────────────────────────────────────────────

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/** Coerce whatever is on disk into a valid state, tolerating a hand-edited file. */
export function parseInboxState(raw: string | null): InboxState {
  try {
    const parsed = JSON.parse(raw ?? '') as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return emptyState();
    return {
      read: isStringArray(parsed.read) ? parsed.read.slice(-MAX_TRACKED_IDS) : [],
      dismissed: isStringArray(parsed.dismissed) ? parsed.dismissed.slice(-MAX_TRACKED_IDS) : [],
      cleared: isStringArray(parsed.cleared) ? parsed.cleared.slice(-MAX_TRACKED_IDS) : [],
      clearedBefore: typeof parsed.clearedBefore === 'number' && Number.isFinite(parsed.clearedBefore)
        ? parsed.clearedBefore
        : 0,
    };
  } catch {
    return emptyState();
  }
}

const provisional = new WeakSet<InboxState>();
const pendingLoads = new Map<string, Promise<void>>();

/**
 * Load a project's inbox state.
 *
 * `seedRead` covers the cold start. A project that has never had an inbox file
 * still has a full history of completion cards in its chat log, and treating all
 * of it as unread would greet the user with a badge of forty on first launch —
 * an inbox that is wrong the moment it appears. So the first load marks
 * everything that already exists as read, and only work that lands *after* the
 * inbox existed can be unread. It is called only when there is no file, and the
 * result is written straight back so the seed is decided exactly once.
 *
 * The caller supplies the ids rather than this module reading them, because the
 * chat log lives in `stores/orchestrator`, which imports the mailbox — importing
 * it back here would close a cycle.
 */
export async function loadProjectInbox(
  projectId: string,
  rootPath: string | null,
  seedRead?: () => string[],
): Promise<void> {
  const pending = pendingLoads.get(projectId);
  if (pending) {
    await pending;
    return loadProjectInbox(projectId, rootPath, seedRead);
  }
  const current = get(inboxState)[projectId];
  if (current && (!rootPath || !provisional.has(current))) return;
  const load = restoreInbox(projectId, rootPath, seedRead);
  pendingLoads.set(projectId, load);
  try {
    await load;
  } finally {
    pendingLoads.delete(projectId);
  }
}

async function restoreInbox(
  projectId: string,
  rootPath: string | null,
  seedRead?: () => string[],
): Promise<void> {
  let raw: string | null = null;
  try {
    raw = await readProjectState(projectId, rootPath, 'inbox.json');
  } catch {
    raw = null;
  }
  const firstRun = raw === null;
  const state = parseInboxState(raw);
  if (firstRun && seedRead) {
    state.read = addTrackedIds(state.read, seedRead());
  }
  // A missing file may still exist under the legacy workspace path.
  if (firstRun && !rootPath) provisional.add(state);
  inboxState.update((all) => ({ ...all, [projectId]: state }));
  if (firstRun && rootPath) await flushProjectInbox(projectId);
}

export async function flushProjectInbox(projectId: string): Promise<void> {
  const state = projectState(get(inboxState), projectId);
  try {
    await writeProjectState(projectId, 'inbox.json', JSON.stringify(state, null, 2));
  } catch (err) {
    // Read state is a convenience, never load-bearing — a failed write must not
    // break the notification stack that called us.
    console.error('Failed to persist inbox state:', err);
  }
}
