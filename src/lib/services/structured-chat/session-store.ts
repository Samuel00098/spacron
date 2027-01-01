/**
 * Durable structured chat sessions (Orca-style session identity).
 *
 * `structuredChatPanes` (panes.ts) stays the view cache: which pane shows which
 * provider right now. This module is the source of truth that outlives a pane:
 * a record per conversation with a stable Spacron id, its native provider id,
 * cwd, project, settings and handoff lineage, plus a normalized event journal
 * (`event-journal.ts`) recorded from provider state changes.
 *
 * It watches the pane map instead of being called by each launcher, so every
 * way of opening a structured chat (quick spawn, Continue in chat, handoff,
 * restore) gets a record without each call site knowing about it.
 *
 * After an app restart, open records whose pane was a pure chat (not a CLI
 * pane switched into chat; the workspace restore relaunches those as CLIs) are
 * reopened by `restoreStructuredSessions`, resuming the native conversation and
 * showing the journaled history above it.
 */
import { invoke } from '@tauri-apps/api/core';
import type { AskAnswer } from './ask';
import { clearChatDraft, forgetInflightSend, readChatDraft } from './drafts';
import { shortTitle } from '$lib/utils/shortTitle';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { beginSideChat, buildSideChatContext, buildSideParentSummary, clearPaneContext, setPaneContext, sliceSideOwnItems, typedPrompt, type SideParentSummary } from '$lib/services/side-chat-context';
import { isChatOwnedWorktreePath, renameChatWorktreeByPath, threadWorktreeLabel } from '$lib/services/thread-worktree';
import { buildSwitchHandoffContext, summariseItems, type HandoverFrom } from './handoff-summary';
import { get, writable } from '$lib/stores/storeCompat';
import { useStore } from '$lib/react/useStore';
import { APP_PAGE } from '$lib/platform/page';
import { idbAvailable, idbDelete, idbGet, idbSet } from '$lib/services/idb-kv';
import {
  createTerminalSession,
  getActiveTerminalProjectId,
  getAgentDisplayName,
  allProjectSessions,
  getSessionRoot,
  sessions,
  updateSessionTitle,
} from '$lib/stores/terminal';
import { releaseBrowserAgent } from '$lib/platform/releaseBrowserAgent';
import { noteAgentLaunched, noteStructuredQuestionSkipped, syncStructuredTurn } from '$lib/stores/agentTurnState';
import {
  markStructuredChatPane,
  isNewStructuredChatPane,
  setStructuredChatHistory,
  structuredChatAgentFor,
  structuredChatHistory,
  structuredChatPanes,
  structuredChatPreset,
  type StructuredChatAgent,
} from './panes';
import { currentMachine, type ChatMachine } from '$lib/services/chat-machine';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { backendInvokeRemote } from '$lib/services/pty-bridge-remote';
import { missedItems, withMissed, type HostedItem } from './missed-items';
import { structuredChatProvider } from './registry';
import { structuredAccessFor } from './defaults';
import { rememberModelCatalog } from './model-catalog';
import { accountsState, activeAccount } from '$lib/stores/agentAccounts';
import { chatAutoNames, chatModelNames, standaloneChatDefaultAccess } from '$lib/stores/chatViewSettings';
import type { StructuredAccess, StructuredChatState, StructuredSubagentSession } from './provider';
import {
  StructuredEventJournal,
  diffStructuredState,
  journalItem,
  type PersistedJournal,
  type StructuredEvent,
} from './event-journal';
import { startStructuredChatNotifications } from './notifications';
import { clearTurnReport, settleTurnReport } from './turn-reports';
import {
  __resetStructuredVisualsForTests,
  bindStructuredVisualsKey,
  copyVisualsFolder,
  deleteVisualsFolder,
  hydrateStructuredVisuals,
  structuredVisualsKey,
  unbindStructuredVisualsPane,
  visualsFolderReady,
} from './visuals';
import { imageDataUrlFor, imageDataUrlsFor, savedImageRef, withoutImageMarker } from './attachments';
import { isSafeVisualsKey } from '$lib/services/visualControls';
import {
  captureTurnCheckpoint,
  pruneTurnCheckpoints,
  restoreTurnCheckpoint,
  verifyTurnCheckpoint,
  type StoredTurnCheckpoint,
  type TurnCheckpointRestoreResult,
} from './turn-checkpoints';
import { pickReopenableClosedChat } from './chat-ux';

export type StructuredLifecycle = 'starting' | 'ready' | 'working' | 'failed' | 'detached' | 'closed';

export interface StructuredSessionRecord {
  /** Stable Spacron id; survives restarts (pane ids do not). */
  id: string;
  provider: StructuredChatAgent;
  /** Codex thread, Claude session, ACP session: what `resumeId` takes. */
  nativeSessionId: string | null;
  /** An explicitly resumed History session must keep its native identity on failure. */
  strictResumeId?: string;
  preset: string | null;
  accountId: string | null;
  /** Label captured when launched, so later login/selection changes do not rename its owner. */
  accountLabel?: string | null;
  cwd: string;
  projectId: string | null;
  /** `chat`: opened as a chat. `converted`: a CLI pane switched into chat. */
  origin: 'chat' | 'converted';
  view: 'chat' | 'terminal';
  lifecycle: StructuredLifecycle;
  model: string | null;
  effort: string | null;
  fast?: boolean;
  ultracode?: boolean;
  access: StructuredAccess | null;
  turnId: string | null;
  lastSeq: number;
  title: string | null;
  /** True until the chat is named: a rename, or its first prompt, clears it. */
  titleAuto?: boolean;
  /** Archived chats are hidden from tabs, /history and restore; never deleted. */
  archived?: boolean;
  archivedAt?: number;
  /**
   * The objective this chat last sent the agent through `/goal`. The agent owns
   * the goal; Spacron only mirrors what it sent so the panel can show it.
   */
  goal?: { text: string; state: 'active' | 'paused'; at: number } | null;
  handoffFrom: { recordId: string | null; paneLabel: string } | null;
  handoffTo: string[];
  linkedThreads?: string[];
  forkedFrom?: string | null;
  forkMode?: 'native' | 'journal-branch' | null;
  /** Provider session to fork from on first start, until the fork has its own id. */
  forkSourceId?: string | null;
  /** The last message to take from `forkSourceId`; everything when unset. */
  forkAt?: string | null;
  /** The agent has not seen this chat's history: send it with the next prompt. */
  seedContext?: boolean;
  /** Shown in the right sidebar; never restored or reclaimed as a pane of its own. */
  side?: boolean;
  /** Spawned as a delegated subagent; owned by its parent chat and never restored as a standalone room. */
  subagent?: boolean;
  /** Compact summary of the parent chat for side chats, plus the boundary of inherited items hidden from the transcript. */
  sideParent?: SideParentSummary | null;
  /** Outside-of-project standalone chat backed by a scratch workspace instead of a project room. */
  standalone?: boolean;
  /** Scratch workspace id opened via `chat_workspace_open` for standalone chats. */
  standaloneWorkspaceId?: string | null;
  /**
   * A project chat that lives in the project's chat list on a virtual pane, the
   * way standalone chats do, instead of taking a pane in the terminal grid.
   * Never restored into the grid; it starts when it is opened or sent to.
   */
  listChat?: boolean;
  arenaMetrics?: {
    competitorNumber?: number;
    reportedModel?: string;
    elapsed: number;
    since?: number;
    cost?: { amount: number; currency: string };
    usage?: { input: number; cached: number; output: number };
    tokens?: number;
  };
  /**
   * The usage-limit stop (its item id) already continued after its reset, so a
   * restart or a second look never sends "continue" for it twice.
   */
  continuedLimitId?: string | null;
  /**
   * Set by an agent switch or a move: who had the chat before. The next agent
   * start sends the fuller handover brief instead of the plain history, once.
   */
  handoverFrom?: HandoverFrom | null;
  /** Pinned at the top of the Chats sidebar. */
  pinned?: boolean;
  /** Hidden from the Chats sidebar; can be unhidden from the Chats header menu. */
  hidden?: boolean;
  /** Run by the computer agent's pill, which shows it: in no chat list until it is opened. */
  fromPill?: boolean;
  /** Newest first, excluding the current agent. */
  previousAgentCommands?: string[];
  /** Marked settled ("done for now") and tucked into the collapsible Settled section. */
  settledAt?: number | null;
  /** Temporarily tucked into the collapsible Snoozed section until this epoch ms. */
  snoozedUntil?: number | null;
  /** Last time the user opened/focused this chat. */
  lastVisitedAt?: number | null;
  /** Last time an agent turn completed and has not yet been acknowledged/moved on from. */
  lastCompletedAt?: number | null;
  /** The last turn ended on a question nobody has answered or skipped yet. Kept here so a restart does not lose it. */
  awaitingAnswer?: boolean;
  restoredMode?: 'native' | 'journal-only' | 'fresh' | null;
  /**
   * Child agents this chat spawned, with their status, reports and timeline.
   * Kept here rather than in a second storage key so a child is pruned (and
   * restored) exactly with the conversation that owns it.
   */
  subagents?: StructuredSubagentSession[];
  subagentSpawnReceipts?: SubagentSpawnReceipt[];
  /** Local file paths explicitly attached to this conversation. */
  sourcePaths?: string[];
  /** The server its agent last started on; null for this computer, unset for older chats. */
  machine?: ChatMachine;
  /** Persistent folder key under Spacron's chat-visuals directory for this chat's HTML pages. */
  visualsKey?: string | null;
  /** Hidden Git ref checkpoints keyed by user turn item id, for safe file rewind. */
  turnCheckpoints?: Record<string, StoredTurnCheckpoint>;
  createdAt: number;
  updatedAt: number;
}

// Every save writes the whole list and drops what is not in it, so the page that
// runs Dash keeps its own: sharing one, each page would erase the other's chats.
const STORE_NAME = APP_PAGE === 'main' ? 'spacron' : `spacron_${APP_PAGE}`;
const RECORDS_KEY = `${STORE_NAME}_structured_sessions`;
const JOURNAL_PREFIX = `${STORE_NAME}_structured_journal:`;
// Journals run to ~1 MB each, so fifty of them overran localStorage's 5 MB and
// stopped everything else (bots, settings) from saving. They live in IndexedDB;
// this map is the copy read back at startup so loading stays synchronous.
const idbJournals = new Map<string, string>();
let idbUsable = idbAvailable();
/** Unused project threads are kept apart, so opening many never pushes out a real chat. */
const MAX_BLANK_RECORDS = 20;
const SAVE_DELAY_MS = 600;
const DIFF_DELAY_MS = 50;

// ---------------------------------------------------------------------------
// Storage (all guarded: restricted storage keeps everything in memory)
// ---------------------------------------------------------------------------

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function loadRecords(): Record<string, StructuredSessionRecord> {
  try {
    const raw = storage()?.getItem(RECORDS_KEY);
    const records = raw ? JSON.parse(raw) as Record<string, StructuredSessionRecord> : {};
    // Time away from a closed app is never active agent time.
    for (const record of Object.values(records)) {
      const metrics = record?.arenaMetrics;
      if (metrics?.since != null) {
        metrics.elapsed += Math.max(0, record.updatedAt - metrics.since);
        delete metrics.since;
      }
    }
    return records;
  } catch {
    return {};
  }
}

function loadJournal(id: string): PersistedJournal | null {
  try {
    const raw = idbJournals.get(id) ?? storage()?.getItem(JOURNAL_PREFIX + id);
    const parsed = raw ? JSON.parse(raw) as PersistedJournal : null;
    return parsed?.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export const structuredSessions = writable<Record<string, StructuredSessionRecord>>(loadRecords());

/**
 * Chats whose saved journal has not been read back yet. What is in memory for
 * one of these is not the whole conversation, so it is never saved over the
 * saved one: it is added to it once that arrives.
 */
const unloadedJournals = new Set<string>();
const journalLoads = new Map<string, Promise<void>>();

/** The chat's saved messages are still on disk: it only looks empty. */
export function savedJournalPending(id: string): boolean {
  return idbUsable && unloadedJournals.has(id);
}

/** Read one chat's saved journal now, if it has not been. Never rejects. */
export function loadSavedJournal(id: string): Promise<void> {
  if (!idbUsable || !unloadedJournals.has(id)) return Promise.resolve();
  let load = journalLoads.get(id);
  if (!load) {
    load = readSavedJournal(id)
      .catch(() => {
        idbUsable = false;
        if (dirtyJournals.size) scheduleSave();
      })
      .finally(() => { journalLoads.delete(id); });
    journalLoads.set(id, load);
  }
  return load;
}

async function readSavedJournal(id: string): Promise<void> {
  const store = storage();
  const key = JOURNAL_PREFIX + id;
  const saved = await idbGet(key);
  const legacy = store?.getItem(key) ?? null;
  if (!saved && legacy) await idbSet(key, legacy);
  if (legacy) { try { store?.removeItem(key); } catch { /* ignore */ } }
  // Deleted while it was being read.
  if (!unloadedJournals.delete(id)) {
    if (!saved && legacy) await idbDelete(key);
    return;
  }
  const raw = saved ?? legacy;
  if (!raw) return;
  idbJournals.set(id, raw);
  if (saved) addEarlyEvents(id);
  // Backfill older chats without opening every journal during sidebar rendering.
  const record = get(structuredSessions)[id];
  if (record && !record.previousAgentCommands && raw.includes('"agentSwitch"')) {
    const items = new StructuredEventJournal(id, record.provider, loadJournal(id)).snapshot().items;
    const previousAgentCommands = previousAgents(items, record.preset ?? commandForAgent(record.provider));
    structuredSessions.update(all => ({ ...all, [id]: { ...record, previousAgentCommands } }));
    scheduleSave();
  }
}

/** The chat was read or written before its saved journal arrived: put the two together. */
function addEarlyEvents(id: string): void {
  const early = journals.get(id);
  const record = get(structuredSessions)[id];
  if (!early || !record) return;
  const journal = new StructuredEventJournal(id, record.provider, loadJournal(id));
  if (early.foldedItems.length) {
    journal.record(early.foldedItems.map((item) => ({ type: item.kind === 'user' ? 'user.message' : 'assistant.text', payload: { item } })));
  }
  for (const event of early.since(0)) {
    journal.record([{ type: event.type, payload: event.payload, ...(event.type === 'turn.started' ? { turn: 'next' as const } : {}) }], event.at);
  }
  journals.set(id, journal);
  if (early.lastSeq > 0) {
    dirtyJournals.add(id);
    scheduleSave();
  }
  // Redraw whatever was shown from the partial journal.
  patchRecord(id, { lastSeq: journal.lastSeq });
  const paneId = findPaneForRecord(id);
  if (paneId !== null) hydrateStructuredHistory(paneId);
}

/** Read every journal back from IndexedDB, and move any still in localStorage over. */
async function hydrateJournals(): Promise<void> {
  if (!idbUsable) return;
  // Read recent chats first, then older history in bounded batches for search.
  // Opening a chat can still request its journal immediately via loadSavedJournal.
  const ids = Object.values(get(structuredSessions))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((record) => record.id);
  for (const id of ids) unloadedJournals.add(id);
  const batchSize = 10;
  for (let i = 0; i < ids.length; i += batchSize) {
    await Promise.all(ids.slice(i, i + batchSize).map(loadSavedJournal));
  }
}

let journalsReady = false;
const journalsLoaded = hydrateJournals().finally(() => { journalsReady = true; });

/** Run `task` once every saved chat has been read back: now, if they have been. */
export function whenJournalsLoaded(task: () => void): void {
  if (journalsReady) task();
  else void journalsLoaded.then(task);
}

const journals = new Map<string, StructuredEventJournal>();
const dirtyJournals = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(flushSessionStore, SAVE_DELAY_MS);
}

/** Only discard unused placeholders. Even one saved event protects a thread. */
function isBlankListChat(record: StructuredSessionRecord): boolean {
  if (!record.listChat || record.settledAt || record.titleAuto !== true || record.title || record.pinned
    || record.view === 'terminal' || record.lifecycle === 'working' || record.arenaMetrics) return false;
  if (record.lastSeq > 0) return false;
  return !recordHasConversation(record) && !readChatDraft(record.id);
}

/** Write pending records and journals now. Also runs on page unload. */
export function flushSessionStore(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const store = storage();
  if (!store) return;
  const all = get(structuredSessions);
  // Limit only empty placeholders. Sidebar pagination must never evict history.
  let kept = Object.values(all)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt);
  if (kept.length > MAX_BLANK_RECORDS) {
    let blank = 0;
    kept = kept.filter((record) => !isBlankListChat(record) || blank++ < MAX_BLANK_RECORDS);
  }
  const keptIds = new Set(kept.map((record) => record.id));
  try {
    store.setItem(RECORDS_KEY, JSON.stringify(Object.fromEntries(kept.map((record) => [record.id, record]))));
  } catch {
    // Quota: the records stay in memory for this run.
  }
  const evictedIds = new Set<string>();
  for (const id of Object.keys(all)) {
    if (!keptIds.has(id)) {
      evictedIds.add(id);
      clearChatDraft(id);
      forgetInflightSend(id);
      try { store.removeItem(JOURNAL_PREFIX + id); } catch { /* ignore */ }
      unloadedJournals.delete(id);
      if (idbUsable) { idbJournals.delete(id); void idbDelete(JOURNAL_PREFIX + id).catch(() => {}); }
      journals.delete(id);
    }
  }
  for (const id of evictedIds) {
    deleteRecordVisualsIfUnused(all[id]?.visualsKey, evictedIds);
  }
  const waiting: string[] = [];
  for (const id of dirtyJournals) {
    const journal = journals.get(id);
    if (!journal || !keptIds.has(id)) continue;
    // Its saved conversation is still being read: writing now would replace it.
    if (idbUsable && unloadedJournals.has(id)) { waiting.push(id); continue; }
    if (idbUsable) {
      const json = JSON.stringify(journal.toJSON());
      idbJournals.set(id, json);
      void idbSet(JOURNAL_PREFIX + id, json)
        .then(() => { try { store.removeItem(JOURNAL_PREFIX + id); } catch { /* ignore */ } })
        .catch(() => { try { store.setItem(JOURNAL_PREFIX + id, json); } catch { /* quota: kept in memory */ } });
      continue;
    }
    try {
      store.setItem(JOURNAL_PREFIX + id, JSON.stringify(journal.toJSON()));
    } catch {
      // Quota: fold the journal down and try once more.
      journal.compact();
      try { store.setItem(JOURNAL_PREFIX + id, JSON.stringify(journal.toJSON())); } catch { /* ignore */ }
    }
  }
  dirtyJournals.clear();
  for (const id of waiting) dirtyJournals.add(id);
  if (kept.length !== Object.keys(all).length) {
    structuredSessions.set(Object.fromEntries(kept.map((record) => [record.id, record])));
  }
}

function journalFor(record: StructuredSessionRecord): StructuredEventJournal {
  let journal = journals.get(record.id);
  if (!journal) {
    journal = new StructuredEventJournal(record.id, record.provider, loadJournal(record.id));
    journals.set(record.id, journal);
  }
  return journal;
}

function patchRecord(id: string, patch: Partial<StructuredSessionRecord>): void {
  structuredSessions.update((all) => {
    const prev = all[id];
    if (!prev) return all;
    const updatedAt = Date.now();
    // Reading a chat, dismissing its badge or naming it must not reorder the sidebar.
    // `lastSeq` alone is its saved messages loading: a real message patches more than that.
    const keys = Object.keys(patch);
    // Opening an idle-settled row records its bucket without counting as new activity.
    const rememberSettlement = !!patch.lastVisitedAt && !!patch.settledAt && !prev.settledAt;
    const readOnly = keys.length > 0 && keys.every(key =>
      key === 'lastVisitedAt' || (key === 'settledAt' && rememberSettlement)
      || key === 'title' || key === 'titleAuto' || key === 'visualsKey' || key === 'lastSeq' || (key === 'awaitingAnswer' && !patch.awaitingAnswer) || (key === 'lastCompletedAt' && patch.lastCompletedAt === null));
    const next = { ...prev, ...patch, updatedAt: readOnly ? prev.updatedAt : updatedAt };
    const metrics = next.arenaMetrics;
    if (metrics && patch.lifecycle) {
      const running = patch.lifecycle === 'working' || patch.lifecycle === 'starting';
      if (running && metrics.since == null) next.arenaMetrics = { ...metrics, since: updatedAt };
      if (!running && metrics.since != null) next.arenaMetrics = {
        ...metrics, since: undefined, elapsed: metrics.elapsed + Math.max(0, updatedAt - metrics.since),
      };
    }
    return { ...all, [id]: next };
  });
  scheduleSave();
}

function ensureRecordVisualsKey(record: StructuredSessionRecord, fallbackKey?: string | null): string {
  if (isSafeVisualsKey(record.visualsKey)) return record.visualsKey;
  const key = isSafeVisualsKey(fallbackKey) ? fallbackKey : crypto.randomUUID();
  patchRecord(record.id, { visualsKey: key });
  return key;
}

/** Messages whose images are being saved now, as `recordId:itemId`. */
const savingImages = new Set<string>();

/**
 * Keep the images of sent messages in the chat's own folder and note the files
 * in its journal, which holds no image bytes. Without this a restart loses them.
 */
function saveMessageImages(recordId: string, items: readonly TerminalChatItem[]): void {
  for (const item of items) {
    const saving = `${recordId}:${item.id}`;
    if (!item.images?.length || savingImages.has(saving)) continue;
    savingImages.add(saving);
    void saveImagesOf(recordId, item.id, item.images)
      .catch(() => { /* The journal still says how many images there were. */ })
      .finally(() => savingImages.delete(saving));
  }
}

async function saveImagesOf(recordId: string, itemId: string, images: readonly string[]): Promise<void> {
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  const journaled = () => journals.get(recordId)?.snapshot().items.find((item) => item.id === itemId);
  if (journaled()?.savedImages?.length === images.length) return;
  const key = ensureRecordVisualsKey(record);
  const urls = await imageDataUrlsFor(images);
  if (urls.length !== images.length) return;
  const savedImages: string[] = [];
  for (const dataUrl of urls) {
    const file = await invoke<string>('chat_image_save', { key, dataUrl });
    if (typeof file !== 'string' || !file) return;
    savedImages.push(file);
  }
  // Deleted or cleared meanwhile: its folder was removed, and saving made it again.
  if (get(structuredSessions)[recordId]?.visualsKey !== key) {
    deleteRecordVisualsIfUnused(key, new Set());
    return;
  }
  const item = journaled();
  const journal = journals.get(recordId);
  if (!item || !journal) return;
  journal.record([{ type: 'user.message', payload: { item: { ...item, savedImages } } }]);
  dirtyJournals.add(recordId);
  patchRecord(recordId, { lastSeq: journal.lastSeq });
}

const sameFiles = (a: TerminalChatItem, b: TerminalChatItem) =>
  !!a.savedImages?.length && a.savedImages.join() === b.savedImages?.join();

function visibleJournalItems(record: StructuredSessionRecord, items: TerminalChatItem[]): TerminalChatItem[] {
  return record.side && record.sideParent ? sliceSideOwnItems(items, record.sideParent) : items;
}

/** Show already-filtered history items in a pane at once, then put their saved images back. */
function showHistoryItems(paneId: number, record: StructuredSessionRecord, items: TerminalChatItem[]): void {
  // Names come from the content, so the same names are the same images.
  const loaded = (get(structuredChatHistory)[paneId] ?? []).filter((item) => item.images?.length && item.savedImages?.length);
  const shown = items.map((item) => {
    if (item.images?.length || !item.savedImages?.length) return item;
    const images = loaded.find((entry) => sameFiles(entry, item))?.images;
    return images ? { ...item, images, text: withoutImageMarker(item.text) } : item;
  });
  setStructuredChatHistory(paneId, shown);
  const waiting = shown.filter((item) => item.savedImages?.length && !item.images?.length).reverse();
  if (waiting.length && isSafeVisualsKey(record.visualsKey)) void loadSavedImages(paneId, record.visualsKey, waiting);
}

/** Show journaled messages in a pane at once, hiding inherited parent turns in side chats. */
function showJournaledHistory(paneId: number, record: StructuredSessionRecord, items: TerminalChatItem[]): void {
  showHistoryItems(paneId, record, visibleJournalItems(record, items));
}

async function loadSavedImages(paneId: number, key: string, waiting: readonly TerminalChatItem[]): Promise<void> {
  await visualsFolderReady(key);
  const needs = (entry: TerminalChatItem, item: TerminalChatItem) =>
    entry.id === item.id && !entry.images?.length && sameFiles(entry, item);
  for (const item of waiting) {
    // The pane may show another chat by now, or have these from a second load.
    if (!get(structuredChatHistory)[paneId]?.some((entry) => needs(entry, item))) continue;
    const images: string[] = [];
    for (const file of item.savedImages ?? []) {
      const url = await imageDataUrlFor(savedImageRef(key, file));
      if (url) images.push(url);
    }
    // All or none: resending the message must not quietly drop one.
    if (images.length !== item.savedImages?.length) continue;
    const history = get(structuredChatHistory)[paneId];
    if (!history?.some((entry) => needs(entry, item))) continue;
    setStructuredChatHistory(paneId, history.map((entry) =>
      needs(entry, item) ? { ...entry, images, text: withoutImageMarker(entry.text) } : entry));
  }
}

function deleteRecordVisualsIfUnused(key: string | null | undefined, excludedIds: ReadonlySet<string>): void {
  if (!isSafeVisualsKey(key)) return;
  const all = get(structuredSessions);
  for (const [id, record] of Object.entries(all)) {
    if (!excludedIds.has(id) && record.visualsKey === key) return;
  }
  void deleteVisualsFolder(key);
}

export function rememberStructuredSources(paneId: number, paths: string[]): void {
  const record = recordForPane(paneId);
  if (!record || !paths.length) return;
  const sourcePaths = [...new Set([...paths, ...(record.sourcePaths ?? [])])].slice(0, 100);
  patchRecord(record.id, { sourcePaths });
}

/** The account the agent's CLI is selected to run as, where it supports switching. */
function accountFor(preset: string | null): string | null {
  const executable = preset?.trim().split(/\s+/)[0]?.replace(/^.*[\\/]/, '').replace(/\.(cmd|exe)$/i, '').toLowerCase();
  if (!executable) return null;
  try {
    return activeAccount(get(accountsState), executable)?.id ?? null;
  } catch {
    return null;
  }
}

function newRecordId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : Math.random().toString(36).slice(2, 18);
  return `ss_${random}`;
}

// ---------------------------------------------------------------------------
// Pane <-> record links and the recorder
// ---------------------------------------------------------------------------

interface Attachment {
  recordId: string;
  agent: StructuredChatAgent;
  last: StructuredChatState | null;
  unsubscribe: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  /** Approvals answered through `answerStructuredApproval`, already journaled with their decision. */
  answered: Set<string>;
}

const paneRecords = new Map<number, string>();
const attachments = new Map<number, Attachment>();
/** Pane ids a restore or reconnect is about to mark, with the record they belong to. */
const pendingLinks = new Map<number, string>();
/** Pane ids launched as delegated subagents; their records must never restore as stage rooms. */
const pendingSubagentPanes = new Set<number>();
/** A pane that went back to its terminal keeps its record for a later Continue in chat. */
const formerRecords = new Map<number, string>();
/** Guard against detach closing the record while swapping providers on a pane. */
const switchingPanes = new Set<number>();
const VIRTUAL_PANE_START = APP_PAGE === 'dash' ? -1_000_000 : -1000;
let nextVirtualPaneId = VIRTUAL_PANE_START;
let shuttingDown = false;

/** Allocate a negative virtual pane id for terminal-less standalone & side chats. */
export function allocateVirtualStructuredPaneId(): number {
  return --nextVirtualPaneId;
}

export function isVirtualStructuredPane(paneId: number): boolean {
  return paneId < 0;
}

function commandForAgent(agent: StructuredChatAgent): string {
  return agent === 'antigravity' ? 'agy' : agent === 'cursor' ? 'cursor-agent' : agent.replace(/^acp:/, '');
}

function lifecycleOf(state: StructuredChatState | null): StructuredLifecycle {
  if (!state) return 'starting';
  return state.status === 'closed' ? 'detached' : state.status;
}

const pendingTurnCheckpoints = new Map<number, StoredTurnCheckpoint>();

/**
 * Capture a hidden Git ref checkpoint before a user prompt runs on `paneId`.
 * Stored transiently until the corresponding `user.message` item is journaled.
 */
export async function captureStructuredTurnCheckpoint(
  paneId: number,
  label?: string,
): Promise<StoredTurnCheckpoint | null> {
  const record = recordForPane(paneId);
  if (!record?.cwd || record.machine) return null;
  const checkpoint = await Promise.race([
    captureTurnCheckpoint(record.cwd, label),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
  ]);
  if (checkpoint) pendingTurnCheckpoints.set(paneId, checkpoint);
  return checkpoint;
}

/** Attach an explicit checkpoint to a specific user turn id (primarily for tests/tools). */
export function attachStructuredTurnCheckpoint(
  paneId: number,
  turnId: string,
  checkpoint: StoredTurnCheckpoint,
): void {
  const record = recordForPane(paneId);
  if (!record) return;
  patchRecord(record.id, {
    turnCheckpoints: pruneTurnCheckpoints({ ...record.turnCheckpoints, [turnId]: checkpoint }),
    updatedAt: Date.now(),
  });
  scheduleSave();
}

/** True when a Git file checkpoint exists for `turnId` (or the latest user turn). */
export function hasStructuredTurnCheckpoint(paneId: number, turnId?: string): boolean {
  const current = recordForPane(paneId);
  if (!current?.turnCheckpoints) return false;
  if (turnId) return Boolean(current.turnCheckpoints[turnId]);
  const items = journalFor(current).snapshot().items;
  const cut = items.map((item) => item.kind === 'user').lastIndexOf(true);
  return cut >= 0 && Boolean(current.turnCheckpoints[items[cut].id]);
}

function recordState(paneId: number): void {
  const attachment = attachments.get(paneId);
  if (!attachment) return;
  attachment.timer = null;
  const record = get(structuredSessions)[attachment.recordId];
  const provider = structuredChatProvider(attachment.agent);
  const state = provider?.get(paneId) ?? null;
  if (!record || !state) return;
  const journal = journalFor(record);
  const drafts = diffStructuredState(attachment.last, state).filter((draft) => {
    if (draft.type !== 'approval.resolved') return true;
    const id = String(draft.payload.requestId);
    if (!attachment.answered.has(id)) return true;
    attachment.answered.delete(id);
    return false;
  });
  const added = journal.record(drafts);
  // The Agent Fleet and everything else that asks "is it working?" reads this.
  const wasWorking = attachment.last?.status === 'working';
  if (state.status === 'working' && !wasWorking) clearTurnReport(paneId);
  const report = wasWorking && state.status === 'ready' && !state.stoppedTurn
    ? settleTurnReport(paneId, state.items) : undefined;
  syncStructuredTurn(paneId, state, attachment.last, report?.state);
  // A standalone chat drives its own browser, under its workspace's name.
  const busy = (s: typeof state) => s.status === 'working' || s.approvals.length > 0;
  if ((record.arenaMetrics || record.standalone) && attachment.last && busy(attachment.last) && !busy(state)) {
    releaseBrowserAgent(record.arenaMetrics ? `arena-${record.id}` : `standalone-${record.standaloneWorkspaceId || record.id}`);
  }
  attachment.last = state;
  if (state.status === 'ready' && state.models.length) rememberModelCatalog(attachment.agent, state.models);
  const nativeId = provider?.conversationId?.(paneId) ?? state.threadId ?? record.nativeSessionId;
  const patch: Partial<StructuredSessionRecord> = {
    lifecycle: lifecycleOf(state),
    model: state.model ?? record.model,
    effort: state.effort ?? record.effort,
    fast: state.fast ?? record.fast,
    ultracode: state.ultracode ?? record.ultracode,
    access: state.access ?? record.access,
    nativeSessionId: nativeId,
    turnId: journal.currentTurnId,
    lastSeq: journal.lastSeq,
  };
  if (added.some((event) => event.type === 'turn.completed')) {
    patch.lastCompletedAt = Date.now();
  } else if (
    state.status === 'working'
    || added.some((event) => event.type === 'turn.started' || event.type === 'user.message')
  ) {
    if (record.lastCompletedAt != null) patch.lastCompletedAt = null;
  }
  const nativeReceipts = withNativeSpawnReceipts(record, state.items, state.subagents);
  if (nativeReceipts) patch.subagentSpawnReceipts = nativeReceipts;
  const pendingCheckpoint = pendingTurnCheckpoints.get(paneId);
  if (pendingCheckpoint) {
    const userEvent = [...added].reverse().find((event) => event.type === 'user.message');
    const itemId = userEvent && typeof (userEvent.payload as { item?: { id?: unknown } })?.item?.id === 'string'
      ? (userEvent.payload as { item: { id: string } }).item.id
      : null;
    if (itemId) {
      pendingTurnCheckpoints.delete(paneId);
      patch.turnCheckpoints = pruneTurnCheckpoints({
        ...record.turnCheckpoints,
        [itemId]: pendingCheckpoint,
      });
    }
  }
  if (report?.state === 'needs_input') patch.awaitingAnswer = true;
  else if (record.awaitingAnswer && (report || state.status === 'working')) patch.awaitingAnswer = false;
  const metrics = record.arenaMetrics;
  if (metrics) {
    const stats = state.contextStats;
    const cost = stats?.cost ?? metrics.cost;
    const usage = stats?.sessionUsage ?? metrics.usage;
    const tokens = stats?.sessionTotalTokens ?? metrics.tokens;
    const reportedModel = stats?.reportedModel ?? metrics.reportedModel;
    if (reportedModel !== metrics.reportedModel || cost !== metrics.cost || usage !== metrics.usage || tokens !== metrics.tokens) {
      patch.arenaMetrics = { ...metrics, reportedModel, cost, usage, tokens };
    }
  }
  // A chat that still carries its agent's name gets named after its first
  // prompt, so an earlier chat is recognisable in /history and the tab strip.
  // `titleAuto` is cleared by a rename, and undefined on records written before
  // this existed: those keep the title they were given.
  if (record.titleAuto && get(chatAutoNames) && record.origin === 'chat' && !record.archived) {
    const first = state.items.find((item) => item.kind === 'user' && item.text.trim());
    const parsed = first ? firstPromptTitle(first.text) : null;
    if (parsed) {
      patch.title = parsed.named;
      patch.titleAuto = false;
      if (record.projectId && !record.standalone && isChatOwnedWorktreePath(record.cwd)) {
        const promptLabel = threadWorktreeLabel('', [{ role: 'user', text: parsed.prompt }]);
        if (promptLabel) void renameChatWorktreeByPath(record.projectId, record.cwd, promptLabel);
      }
      if (record.standalone || record.listChat || get(chatModelNames)) void upgradeTitleWithModel(record.id, parsed.named, parsed.prompt);
    }
  }
  const changed = added.length > 0 || (Object.keys(patch) as (keyof StructuredSessionRecord)[]).some((key) => patch[key] !== record[key]);
  if (!changed) return;
  if (added.length) dirtyJournals.add(record.id);
  patchRecord(record.id, patch);
  const recorded = new Set(added.map((event) => (event.payload.item as TerminalChatItem | undefined)?.id));
  saveMessageImages(record.id, state.items.filter((item) => item.images?.length && recorded.has(item.id)));
  if (patch.title && !isVirtualStructuredPane(paneId)) updateSessionTitle(paneId, patch.title);
  for (const listener of eventListeners) {
    for (const event of added) listener(paneId, event);
  }
}

function firstPromptTitle(rawText: string): { named: string; prompt: string } | null {
  const prompt = typedPrompt(rawText);
  const line = prompt.trim().split(/\r?\n/)[0].replace(/^[#>\s]+/, '');
  const named = shortTitle(line, 40);
  return named ? { named, prompt } : null;
}

/**
 * Name a new auto-titled chat as soon as its first message is sent, without
 * waiting for agent startup, provider echo, or the reply to finish. Also starts
 * the background title upgrade immediately. Safe to call more than once.
 */
export function autoNameStructuredRecord(
  recordId: string,
  rawText: string,
  paneId: number | null = findPaneForRecord(recordId),
): boolean {
  const record = get(structuredSessions)[recordId];
  if (!record || !record.titleAuto || !get(chatAutoNames) || record.origin !== 'chat' || record.archived) {
    return false;
  }
  const parsed = firstPromptTitle(rawText);
  if (!parsed) return false;
  patchRecord(record.id, { title: parsed.named, titleAuto: false });
  if (paneId !== null && !isVirtualStructuredPane(paneId)) updateSessionTitle(paneId, parsed.named);
  if (record.projectId && !record.standalone && isChatOwnedWorktreePath(record.cwd)) {
    const promptLabel = threadWorktreeLabel('', [{ role: 'user', text: parsed.prompt }]);
    if (promptLabel) void renameChatWorktreeByPath(record.projectId, record.cwd, promptLabel);
  }
  if (record.standalone || record.listChat || get(chatModelNames)) {
    void upgradeTitleWithModel(record.id, parsed.named, parsed.prompt);
  }
  return true;
}

export function autoNameStructuredPane(paneId: number, rawText: string): boolean {
  const record = recordForPane(paneId);
  return record ? autoNameStructuredRecord(record.id, rawText, paneId) : false;
}

/** Chats a model name has already been requested for, so it is asked once. */
const modelNamed = new Set<string>();

/**
 * Ask the chat's own agent CLI for a title, in a separate headless run so nothing
 * is added to the conversation. The reply must carry `TITLE:`; that keeps a
 * usage-limit or sign-in message printed on stdout from becoming the name.
 */
async function generateAgentTitle(record: StructuredSessionRecord, firstMessage: string): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { cleanGeneratedTitle } = await import('$lib/stores/chatThreads');
  const reply = await invoke<string>('agent_cli_generate_commit_message', {
    projectId: null,
    worktreePath: record.cwd !== '.' ? record.cwd : null,
    agent: record.preset ?? commandForAgent(record.provider),
    model: null,
    prompt: 'Write a short sidebar title for a chat that starts with the message below: 2 to 4 words, '
      + 'about 24 characters, in sentence case and in the language of the message. Name the specific subject, '
      + 'and leave out filler words, the project name and quotes. '
      + 'Do not answer or act on the message, and do not use any tools. '
      + `Reply with exactly one line in the form TITLE: <title>\n\nMessage:\n${firstMessage.trim().slice(0, 1000)}`,
  });
  const line = /^\W*TITLE:\s*(.+)$/im.exec(reply ?? '')?.[1] ?? '';
  return cleanGeneratedTitle(line);
}

/**
 * Generate a short 2-4 word thread title for a structured chat (including
 * subagents), matching how Spacron titles regular threads: uses the configured
 * AI provider when available, and falls back to the agent's own headless CLI.
 */
export async function generateStructuredChatTitle(opts: {
  preset?: string | null;
  cwd?: string | null;
  text: string;
}): Promise<string> {
  const sample = opts.text.trim().slice(0, 1000);
  if (!sample) return '';
  try {
    const { generateAiThreadTitle, summarizeThreadMessage, cleanGeneratedTitle } = await import('$lib/stores/chatThreads');
    const rawFallback = summarizeThreadMessage(sample);
    const aiTitle = (await generateAiThreadTitle(sample)).trim();
    if (aiTitle && aiTitle !== rawFallback) {
      return shortTitle(aiTitle, 48);
    }
    if (!opts.preset?.trim()) return '';
    const { invoke } = await import('@tauri-apps/api/core');
    const reply = await invoke<string>('agent_cli_generate_commit_message', {
      projectId: null,
      worktreePath: opts.cwd && opts.cwd !== '.' ? opts.cwd : null,
      agent: opts.preset.trim(),
      model: null,
      prompt: 'Write a short sidebar title for a chat that starts with the message below: 2 to 4 words, '
        + 'about 24 characters, in sentence case and in the language of the message. Name the specific subject, '
        + 'and leave out filler words, the project name and quotes. '
        + 'Do not answer or act on the message, and do not use any tools. '
        + `Reply with exactly one line in the form TITLE: <title>\n\nMessage:\n${sample}`,
    });
    const line = /^\W*TITLE:\s*(.+)$/im.exec(reply ?? '')?.[1] ?? '';
    const cleaned = cleanGeneratedTitle(line);
    return cleaned ? shortTitle(cleaned, 48) : '';
  } catch {
    return '';
  }
}

/**
 * Replace the first-message name with a short written title: from the chat's own
 * agent for a standalone or project list chat, from the AI provider for a grid
 * project chat that opted in (`chatModelNames`). The first-message name is already in place, so a failed
 * or slow request costs nothing, and a rename made meanwhile is respected (the
 * title must still be the one we set).
 */
async function upgradeTitleWithModel(recordId: string, placeholder: string, firstMessage: string): Promise<void> {
  if (modelNamed.has(recordId)) return;
  modelNamed.add(recordId);
  try {
    const record = get(structuredSessions)[recordId];
    if (!record) return;
    // Standalone and project list chats ask their own agent, which needs no AI provider set up.
    const title = (record.standalone || record.listChat
      ? await generateAgentTitle(record, firstMessage)
      : await (await import('$lib/stores/chatThreads')).generateAiThreadTitle(firstMessage)).trim();
    const current = get(structuredSessions)[recordId];
    if (!title || !current || current.title !== placeholder) return;
    const clean = shortTitle(title, 48);
    patchRecord(recordId, { title: clean, titleAuto: false });
    const livePane = findPaneForRecord(recordId);
    if (livePane !== null && !isVirtualStructuredPane(livePane)) updateSessionTitle(livePane, clean);
    if (current.projectId && !current.standalone && isChatOwnedWorktreePath(current.cwd)) {
      void renameChatWorktreeByPath(current.projectId, current.cwd, clean, firstMessage);
    }
  } catch {
    // The first-message name stays.
  }
}

function attach(paneId: number, agent: StructuredChatAgent): void {
  if (attachments.has(paneId)) return;
  const provider = structuredChatProvider(agent);
  if (!provider) return;

  let recordId = pendingLinks.get(paneId) ?? paneRecords.get(paneId) ?? formerRecords.get(paneId) ?? null;
  pendingLinks.delete(paneId);
  formerRecords.delete(paneId);
  const existing = recordId ? get(structuredSessions)[recordId] : null;
  const isSubagent = pendingSubagentPanes.delete(paneId) || Boolean(existing?.subagent);
  if (!existing) {
    const preset = structuredChatPreset(paneId);
    const info = get(sessions).find((session) => session.id === paneId);
    const now = Date.now();
    const visualsKey = structuredVisualsKey(paneId) ?? crypto.randomUUID();
    const record: StructuredSessionRecord = {
      id: newRecordId(),
      provider: agent,
      nativeSessionId: null,
      preset,
      accountId: accountFor(preset),
      accountLabel: activeAccount(get(accountsState), agent)?.label ?? null,
      cwd: getSessionRoot(paneId) ?? '.',
      projectId: get(allProjectSessions).find((session) => session.id === paneId)?.projectId ?? getActiveTerminalProjectId(),
      origin: info?.agentPreset && !isNewStructuredChatPane(paneId) ? 'converted' : 'chat',
      view: 'chat',
      lifecycle: 'starting',
      model: null,
      effort: null,
      access: null,
      turnId: null,
      lastSeq: 0,
      title: info?.title ?? provider.label,
      // A CLI conversation switched into chat keeps the title the terminal
      // gave it; only a chat Spacron opened is named from its first prompt.
      titleAuto: !info?.agentPreset,
      ...(isSubagent ? { side: true, subagent: true } : {}),
      handoffFrom: null,
      handoffTo: [],
      machine: currentMachine(),
      visualsKey,
      createdAt: now,
      updatedAt: now,
    };
    recordId = record.id;
    bindStructuredVisualsKey(paneId, visualsKey);
    structuredSessions.update((all) => ({ ...all, [record.id]: record }));
    // A CLI conversation switched into chat: keep its transcript as history.
    const history = get(structuredChatHistory)[paneId] ?? [];
    if (history.length) {
      journalFor(record).record(history.map((item) => ({ type: item.kind === 'user' ? 'user.message' : 'assistant.text', payload: { item: journalItem(item) } })));
      dirtyJournals.add(record.id);
      saveMessageImages(record.id, history);
    }
    scheduleSave();
  } else {
    const visualsKey = ensureRecordVisualsKey(existing, structuredVisualsKey(paneId));
    bindStructuredVisualsKey(paneId, visualsKey);
    patchRecord(existing.id, {
      view: 'chat',
      lifecycle: 'starting',
      machine: currentMachine(),
      ...(isSubagent ? { side: true, subagent: true } : {}),
    });
  }
  paneRecords.set(paneId, recordId!);

  const attachment: Attachment = { recordId: recordId!, agent, last: null, unsubscribe: () => {}, timer: null, answered: new Set() };
  attachment.unsubscribe = provider.subscribe(() => {
    if (!attachment.timer) attachment.timer = setTimeout(() => recordState(paneId), DIFF_DELAY_MS);
  });
  attachments.set(paneId, attachment);
  recordState(paneId);
}

function detach(paneId: number): void {
  if (switchingPanes.has(paneId)) return;
  const attachment = attachments.get(paneId);
  if (!attachment) return;
  if (attachment.timer) clearTimeout(attachment.timer);
  recordState(paneId);
  attachment.unsubscribe();
  attachments.delete(paneId);
  paneRecords.delete(paneId);
  clearPaneContext(paneId);
  // A pane closed by the user ends the record; a pane going back to its
  // terminal keeps it (`view: terminal`); an app shutdown leaves it open.
  if (shuttingDown) return;
  const record = get(structuredSessions)[attachment.recordId];
  if (!record) return;
  const backToTerminal = get(sessions).some((session) => session.id === paneId && session.isRunning);
  if (backToTerminal) {
    formerRecords.set(paneId, record.id);
    // The CLI relaunches unprompted; the chat's last phase is not its own.
    noteAgentLaunched(paneId);
  } else {
    unbindStructuredVisualsPane(paneId);
  }
  patchRecord(record.id, backToTerminal ? { view: 'terminal', lifecycle: 'detached' } : { lifecycle: 'closed' });
}

let started = false;

/** Start watching structured panes. Idempotent; called on module load in the app. */
export function startSessionStore(): void {
  if (started) return;
  started = true;
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      shuttingDown = true;
      flushSessionStore();
    });
  }
  structuredChatPanes.subscribe((panes) => {
    for (const [id, agent] of Object.entries(panes)) attach(Number(id), agent);
    for (const paneId of [...attachments.keys()]) {
      if (!(paneId in panes)) detach(paneId);
    }
  });
  startStructuredChatNotifications();
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

type EventListener = (paneId: number, event: StructuredEvent) => void;
const eventListeners = new Set<EventListener>();

/** Live normalized events for every structured pane. */
export function subscribeStructuredEvents(listener: EventListener): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

export function recordForPane(paneId: number): StructuredSessionRecord | null {
  const id = paneRecords.get(paneId);
  return id ? get(structuredSessions)[id] ?? null : null;
}

/** Explicit resume ownership overrides the current global account selection. */
export function bindStructuredAccount(paneId: number, accountId: string, label?: string | null): void {
  const record = recordForPane(paneId);
  if (!record) return;
  const account = get(accountsState).accounts.find((a) => a.provider === record.provider && a.id === accountId);
  patchRecord(record.id, { accountId, accountLabel: label ?? account?.label ?? null });
}

export function useStructuredSessionRecord(paneId: number): StructuredSessionRecord | null {
  const all = useStore(structuredSessions);
  const id = paneRecords.get(paneId);
  return id ? all[id] ?? null : null;
}

/** Replay a record's events after `cursor` (for a remounted subscriber). */
export function replayStructuredEvents(recordId: string, cursor: number): { events: StructuredEvent[]; resetFrom: number | null } {
  const record = get(structuredSessions)[recordId];
  if (!record) return { events: [], resetFrom: null };
  const journal = journalFor(record);
  // Events before the snapshot were compacted: the caller must re-read the snapshot.
  const resetFrom = cursor < journal.replayableFrom ? journal.replayableFrom : null;
  return { events: journal.since(Math.max(cursor, journal.replayableFrom)), resetFrom };
}

export function structuredSessionHistory(recordId: string, limit = 100, before?: number) {
  const record = get(structuredSessions)[recordId];
  return record ? journalFor(record).history(limit, before) : { items: [], start: 0, hasMore: false };
}

/**
 * Rebuild a pane's history from its journal when the view mounts with none
 * (a remount after the provider restarted, or a pane relinked to a record).
 * Only items the live provider doesn't already show are used, so nothing is
 * drawn twice.
 */
export function hydrateStructuredHistory(paneId: number): boolean {
  const record = recordForPane(paneId);
  if (!record) return false;
  if ((get(structuredChatHistory)[paneId] ?? []).length) return false;
  const live = new Set((structuredChatProvider(record.provider)?.get(paneId)?.items ?? []).map((item) => item.id));
  const items = visibleJournalItems(record, journalFor(record).snapshot().items).filter((item) => !live.has(item.id));
  if (!items.length) return false;
  showHistoryItems(paneId, record, items);
  return true;
}

/** Link a handoff target to its source in both records where they exist. */
export function linkHandoffLineage(sourcePaneId: number, sourceLabel: string, targetPaneId: number): void {
  const source = recordForPane(sourcePaneId);
  const target = recordForPane(targetPaneId);
  if (target) patchRecord(target.id, { handoffFrom: { recordId: source?.id ?? null, paneLabel: sourceLabel } });
  if (source && target) patchRecord(source.id, { handoffTo: [...source.handoffTo, target.id] });
}

// ---------------------------------------------------------------------------
// Restore and reconnect
// ---------------------------------------------------------------------------

/** The access a chat runs with. A standalone chat asks until you say otherwise. */
function accessFor(record: StructuredSessionRecord): StructuredAccess {
  return record.access ?? (record.standalone ? 'ask' : structuredAccessFor(record.preset ?? record.provider));
}

/** Recover only an explicit missing native conversation, never a login or transport failure. */
export function isMissingNativeSession(error: string): boolean {
  if (/unauthorized|forbidden|authentication|sign.?in|permission denied|timed? out|timeout|connection|network/i.test(error)) return false;
  return /no rollout found for thread id|no conversation found|no session found matching\b|(?:session|conversation|thread)(?: file)?(?: with (?:id|ID))?[^\n]{0,180}(?:not found|does not exist|no longer exists)|(?:cannot|could not|unable to) find (?:the )?(?:session|conversation|thread)|unknown (?:session|conversation|thread)(?: id)?/i.test(error);
}

/** Codex rejects `thread/resume` when an external/orphaned writer still holds the thread lock. */
function isLockedNativeSession(error: string): boolean {
  return /already has an active writer/i.test(error);
}

const TAKEOVER_POLL_MS = 3000;

/**
 * On a remote workspace the agent may have carried on without this desktop, for
 * a phone. Bring what it did into the chat and end that process, so the resume
 * below is the only one writing to the conversation. A turn still running is
 * left to finish first. Returns false when the pane was closed meanwhile.
 */
async function takeOverFromServer(paneId: number, record: StructuredSessionRecord): Promise<boolean> {
  const target = get(remoteTarget);
  if (!target) return true;
  const mine = () => (paneRecords.get(paneId) ?? pendingLinks.get(paneId) ?? record.id) === record.id
    && Boolean(get(structuredSessions)[record.id]) && get(remoteTarget) === target;
  const notice = (id: string, text: string): TerminalChatItem => ({ id, kind: 'notice', text, time: new Date().toISOString() });
  for (;;) {
    let reply: { state: 'none' | 'busy' | 'closed'; items?: HostedItem[]; unanswered?: boolean; briefed?: boolean; nativeId?: string | null };
    try {
      reply = await backendInvokeRemote('acp_takeover', { nativeId: record.nativeSessionId ?? '', chatId: record.id });
    } catch {
      return true; // An older server never carries on by itself.
    }
    if (!mine()) return false;
    const history = journalFor(record).snapshot().items;
    const missed = missedItems(history, reply.items ?? []);
    if (reply.state === 'busy') {
      setStructuredChatHistory(paneId, [
        ...withMissed(history, missed),
        notice('server-busy', 'Still working on your server. You can reply here when this turn finishes.'),
      ]);
      await new Promise((resolve) => setTimeout(resolve, TAKEOVER_POLL_MS));
      if (!mine()) return false;
      continue;
    }
    if (reply.unanswered) {
      missed.push(notice(`server-unanswered-${Date.now()}`, 'The agent was waiting for your answer when this chat reopened. Send “continue” and it will ask again.'));
    }
    recordMissed(record, missed);
    // A phone sent the first message, so the conversation has begun without us.
    const began = !record.nativeSessionId && reply.nativeId;
    if (began || reply.briefed) {
      patchRecord(record.id, {
        ...(began ? { nativeSessionId: reply.nativeId!, turnId: null, forkSourceId: null } : {}),
        ...(reply.briefed ? { seedContext: false, handoverFrom: null } : {}),
      });
    }
    return true;
  }
}

/**
 * End the agent the server kept running for a chat with no pane here, and bring
 * what it did into the chat. Returns false while it is in the middle of a turn.
 */
export async function collectServerChat(recordId: string): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  if (!record) return true;
  let reply: { state: 'none' | 'busy' | 'closed'; items?: HostedItem[] };
  try {
    reply = await backendInvokeRemote('acp_takeover', { nativeId: record.nativeSessionId ?? '', chatId: record.id });
  } catch {
    return true; // An older server never carries on by itself.
  }
  if (reply.state === 'busy') return false;
  recordMissed(record, missedItems(journalFor(record).snapshot().items, reply.items ?? []));
  return true;
}

function recordMissed(record: StructuredSessionRecord, missed: TerminalChatItem[]): void {
  if (!missed.length) return;
  journalFor(record).record(missed.map((item) => ({
    type: item.kind === 'user' ? 'user.message' : item.kind === 'tool' ? 'tool.updated' : item.kind === 'notice' ? 'notice' : 'assistant.text',
    payload: { item: journalItem(item) },
  })));
  dirtyJournals.add(record.id);
  saveMessageImages(record.id, missed);
  scheduleSave();
}

function normalizedSpokenText(item: TerminalChatItem): string {
  const raw = item.kind === 'user' ? typedPrompt(item.text ?? '') : (item.text ?? '');
  return raw.replace(/\s+/g, ' ').trim();
}

function sameSpokenTranscriptItem(existing: TerminalChatItem, incoming: TerminalChatItem): boolean {
  if (existing.id === incoming.id) return true;
  if (existing.kind !== incoming.kind) return false;
  const mine = normalizedSpokenText(existing);
  const theirs = normalizedSpokenText(incoming);
  if (!mine || !theirs) return false;
  return mine === theirs
    || theirs.startsWith(mine)
    || mine.startsWith(theirs)
    || (existing.kind === 'user' && theirs.endsWith(mine));
}

function terminalItemEventType(item: TerminalChatItem): StructuredEvent['type'] {
  if (item.kind === 'user' || item.kind === 'command') return 'user.message';
  if (item.kind === 'reasoning') return 'reasoning';
  if (item.kind === 'tool') return 'tool.updated';
  if (item.kind === 'notice') return 'notice';
  return 'assistant.text';
}

/**
 * Merge transcript items read from a terminal session into a thread's durable
 * event journal, aligning on spoken turns so switching Chat ⇄ Terminal never
 * duplicates earlier messages.
 */
export function syncTerminalTranscriptIntoRecord(
  recordId: string,
  items: readonly TerminalChatItem[],
): TerminalChatItem[] {
  const record = get(structuredSessions)[recordId];
  if (!record || !items.length) return [];

  const journal = journalFor(record);
  const existing = journal.snapshot().items;
  const knownById = new Map(existing.map((item) => [item.id, item]));
  const isSpoken = (item: TerminalChatItem) => (item.kind === 'user' || item.kind === 'assistant') && normalizedSpokenText(item).length > 0;
  const mine = existing.filter(isSpoken);
  const theirs = items.map((item, index) => ({ item, index })).filter(({ item }) => isSpoken(item));

  let best = -1;
  let bestRun = 0;
  for (let end = 0; end < theirs.length; end += 1) {
    let run = 0;
    while (run <= end && run < mine.length && sameSpokenTranscriptItem(mine[mine.length - 1 - run], theirs[end - run].item)) {
      run += 1;
    }
    if (run > 0 && run >= bestRun) {
      best = end;
      bestRun = run;
    }
  }

  const additions: TerminalChatItem[] = [];
  if (existing.length === 0) {
    additions.push(...items);
  } else if (best >= 0) {
    const lastMine = mine[mine.length - 1];
    const matched = theirs[best].item;
    if (lastMine.kind === 'assistant' && matched.text.trim().length > lastMine.text.trim().length) {
      additions.push({ ...lastMine, text: matched.text });
    }
    const tail = items.slice(theirs[best].index + 1);
    const seqBase = journal.lastSeq;
    tail.forEach((item, idx) => {
      const prior = knownById.get(item.id);
      if (prior && prior.kind === item.kind && prior.text === item.text) return;
      additions.push(prior ? { ...item, id: `term:${seqBase}:${idx}:${item.id}` } : item);
    });
  } else {
    const knownSpoken = new Set(mine.map((item) => `${item.kind}:${normalizedSpokenText(item)}`));
    const seqBase = journal.lastSeq;
    items.forEach((item, idx) => {
      const prior = knownById.get(item.id);
      if (prior && prior.kind === item.kind && prior.text === item.text) return;
      if (isSpoken(item) && knownSpoken.has(`${item.kind}:${normalizedSpokenText(item)}`)) return;
      additions.push(prior ? { ...item, id: `term:${seqBase}:${idx}:${item.id}` } : item);
    });
  }

  if (!additions.length) return [];
  journal.record(additions.map((item) => ({
    type: terminalItemEventType(item),
    payload: { item: journalItem(item) },
  })));
  dirtyJournals.add(record.id);
  patchRecord(record.id, { updatedAt: Date.now() });
  saveMessageImages(record.id, additions);
  scheduleSave();
  return additions;
}

async function openRecordInPane(paneId: number, record: StructuredSessionRecord): Promise<void> {
  const provider = structuredChatProvider(record.provider);
  if (!provider) throw new Error(`No structured chat provider for ${record.provider}`);
  if (unloadedJournals.has(record.id)) {
    await loadSavedJournal(record.id);
    const current = get(structuredSessions)[record.id];
    if (!current || (paneRecords.get(paneId) ?? pendingLinks.get(paneId) ?? record.id) !== record.id) return;
    record = current;
  }
  const access = accessFor(record);
  const visualsKey = ensureRecordVisualsKey(record);
  bindStructuredVisualsKey(paneId, visualsKey);
  void hydrateStructuredVisuals(paneId, visualsKey);
  showJournaledHistory(paneId, record, journalFor(record).snapshot().items);
  if (!await takeOverFromServer(paneId, record)) return;
  record = get(structuredSessions)[record.id] ?? record;
  const history = journalFor(record).snapshot().items;
  showJournaledHistory(paneId, record, history);
  const standaloneBrowser = record.arenaMetrics
    ? { ownerId: record.id, arena: true, label: 'Arena' }
    : record.standalone
    ? {
        ownerId: record.standaloneWorkspaceId || record.id,
        label: record.title?.trim() || 'Chat',
      }
    : undefined;
  const options = {
    access,
    accountId: record.accountId ?? 'default',
    // Always the chat's own: without one, the provider starts on the model last
    // picked in any other chat.
    model: record.model,
    effort: record.effort,
    ...(standaloneBrowser ? { standaloneBrowser } : {}),
  };
  clearPaneContext(paneId);
  const forkSource = record.nativeSessionId ? null : record.forkSourceId ?? null;
  let resumeId = record.nativeSessionId ?? forkSource;
  let seed = record.seedContext === true;
  await provider.start(paneId, record.cwd, { ...options, resumeId, ...(forkSource ? { forkSession: true, ...(record.forkAt ? { resumeAt: record.forkAt } : {}) } : {}) });
  let state = provider.get(paneId);

  // The source cannot be forked (never saved, or gone): send the history instead.
  if (forkSource && state?.status === 'failed') {
    await provider.close(paneId);
    resumeId = null;
    seed = history.length > 0;
    patchRecord(record.id, { forkSourceId: null, forkMode: 'journal-branch', seedContext: seed });
    await provider.start(paneId, record.cwd, { ...options, resumeId });
    state = provider.get(paneId);
  }

  // A saved session ID can outlive the provider's conversation file, or stay
  // locked by an external writer even after retries. Keep the journal and seed
  // a fresh thread for those explicit cases; auth/network errors keep identity.
  if (resumeId && resumeId !== record.strictResumeId && state?.status === 'failed' && (isMissingNativeSession(state.error ?? '') || isLockedNativeSession(state.error ?? ''))) {
    await provider.close(paneId);
    resumeId = null;
    seed = history.length > 0;
    patchRecord(record.id, { nativeSessionId: null, turnId: null, seedContext: seed });
    await provider.start(paneId, record.cwd, { ...options, resumeId });
    state = provider.get(paneId);
  }
  if (!state || state.status === 'failed' || state.status === 'closed') {
    patchRecord(record.id, { lifecycle: 'failed' });
    return;
  }
  patchRecord(record.id, { restoredMode: resumeId && !seed ? 'native' : history.length ? 'journal-only' : 'fresh' });
  const latest = get(structuredSessions)[record.id] ?? record;
  // After a switch or a move: the fuller brief (files, commands, goal), sent once.
  const brief = seed && latest.handoverFrom
    ? buildSwitchHandoffContext({
        from: latest.handoverFrom,
        to: agentLabel(latest.provider, latest.preset),
        cwd: latest.cwd,
        goal: latest.goal ?? null,
        items: history,
      })
    : null;
  const block = brief ?? (seed ? buildSideChatContext(history) : null);
  if (block) setPaneContext(paneId, block, () => patchRecord(record.id, { seedContext: false, handoverFrom: null }));
  if (state?.status === 'ready' || state?.status === 'working') {
    if (record.model && state.model !== record.model) provider.setModel(paneId, record.model);
    if (record.effort && state.effort !== record.effort) provider.setEffort(paneId, record.effort);
    if (record.fast !== undefined && state.fast !== record.fast) provider.setFast?.(paneId, record.fast);
    if (record.ultracode && !state.ultracode) provider.setUltracode?.(paneId, true);
  }
}

const restoring = new Set<string>();

/**
 * Rebuild a pane's subagent panel from its record. Imported lazily because the
 * subagent engine reaches back here for the parent's context (a static import
 * would close that cycle).
 */
async function restoreRecordSubagents(paneId: number, record: StructuredSessionRecord): Promise<void> {
  try {
    const { restoreMcpSubagents } = await import('./mcp-subagents');
    if (recordForPane(paneId)?.id === record.id) {
      restoreMcpSubagents(paneId, record.id, record.subagents ?? []);
    }
  } catch (error) {
    console.warn('Could not restore subagents for structured chat', record.id, error);
  }
}

export function restoreAgentFolder(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(normalized) || normalized.startsWith('//') ? normalized.toLowerCase() : normalized;
}

/**
 * Mark a pane's structured-session record as a delegated subagent so it stays
 * owned by its parent chat and is never restored as a top-level stage room.
 */
export function markSubagentRecord(paneId: number): void {
  const existing = recordForPane(paneId);
  if (existing) {
    if (!existing.subagent || !existing.side) {
      patchRecord(existing.id, { side: true, subagent: true });
    }
    return;
  }
  pendingSubagentPanes.add(paneId);
}

/**
 * Identify records belonging to delegated subagents, including legacy records
 * saved before `record.subagent` was stamped.
 */
function matchesSubagentAgent(agent: string, record: StructuredSessionRecord): boolean {
  const normalized = agent.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === record.provider.toLowerCase()) return true;
  if (record.preset && normalized === record.preset.trim().toLowerCase()) return true;
  return typeof structuredChatAgentFor === 'function' && structuredChatAgentFor(agent) === record.provider;
}

function isTrackedSubagentRecord(
  record: StructuredSessionRecord,
  allRecords: StructuredSessionRecord[],
): boolean {
  if (record.subagent) return true;
  const recordTitle = record.title?.trim().toLowerCase() ?? '';
  for (const parent of allRecords) {
    if (parent.id === record.id) continue;
    for (const child of parent.subagents ?? []) {
      if (child.childRecordId && child.childRecordId === record.id) return true;
      if (!matchesSubagentAgent(child.agent, record)) continue;
      if (parent.projectId && record.projectId && parent.projectId !== record.projectId) continue;
      const delta = Math.abs(record.createdAt - child.startedAt);
      if (delta <= 15_000) return true;
      const childName = child.name?.trim().toLowerCase() ?? '';
      if (childName && recordTitle && childName === recordTitle && delta <= 60_000) return true;
    }
    for (const receipt of parent.subagentSpawnReceipts ?? []) {
      // A provider's own subagent never has a chat record, so it cannot match one.
      if (receipt.native) continue;
      if (!matchesSubagentAgent(receipt.agent, record)) continue;
      if (parent.projectId && record.projectId && parent.projectId !== record.projectId) continue;
      const delta = Math.abs(record.createdAt - receipt.startedAt);
      if (delta <= 15_000) return true;
      const receiptName = receipt.name?.trim().toLowerCase() ?? '';
      if (receiptName && recordTitle && receiptName === recordTitle && delta <= 60_000) return true;
    }
  }
  return false;
}

export function openChatRecords(projectId: string): StructuredSessionRecord[] {
  const allRecords = Object.values(get(structuredSessions));
  return allRecords.filter((record) =>
    record.projectId === projectId &&
    !record.standalone &&
    !record.listChat &&
    record.origin === 'chat' &&
    !record.side &&
    !record.subagent &&
    !record.archived &&
    record.view === 'chat' &&
    record.lifecycle !== 'closed' &&
    structuredChatProvider(record.provider) &&
    !isTrackedSubagentRecord(record, allRecords))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/**
 * Reopen a project's chats. Every pane is made first, then the agents start
 * together, so the wait is the slowest agent rather than the sum of them all.
 * `onPanesReady` fires between the two: the panes exist and can be shown.
 */
export async function restoreStructuredSessions(projectId: string, onPanesReady?: (paneIds: number[]) => void): Promise<number> {
  startSessionStore();
  const linked = new Set(paneRecords.values());
  const latest = new Map<string, StructuredSessionRecord>();
  const superseded = new Map<string, string[]>();
  for (const record of openChatRecords(projectId)) {
    const key = JSON.stringify([record.provider, record.accountId ?? 'default', restoreAgentFolder(record.cwd)]);
    const newest = latest.get(key);
    if (!newest) {
      latest.set(key, record);
    } else if (!linked.has(record.id) && !restoring.has(record.id)) {
      const older = superseded.get(newest.id) ?? [];
      older.push(record.id);
      superseded.set(newest.id, older);
    }
  }
  const candidates = [...latest.values()].filter((record) => !linked.has(record.id) && !restoring.has(record.id));
  for (const record of candidates) restoring.add(record.id);
  let restored = 0;
  const failed = (record: StructuredSessionRecord, error: unknown) => {
    console.warn('Could not restore structured chat', record.id, error);
    patchRecord(record.id, { lifecycle: 'failed' });
  };
  const opened: { record: StructuredSessionRecord; paneId: number }[] = [];
  for (const record of candidates) {
    try {
      const paneId = await createTerminalSession(record.cwd, undefined, projectId, {
        assignPane: false,
        agentPreset: record.preset ?? record.provider,
      });
      if (paneId === null) {
        restoring.delete(record.id);
        continue;
      }
      pendingLinks.set(paneId, record.id);
      markStructuredChatPane(paneId, record.provider, record.preset ?? undefined, 'chat');
      updateSessionTitle(paneId, record.title ?? `${structuredChatProvider(record.provider)?.label ?? 'Agent'} Chat`);
      opened.push({ record, paneId });
    } catch (error) {
      failed(record, error);
      restoring.delete(record.id);
    }
  }
  onPanesReady?.(opened.map((entry) => entry.paneId));
  await Promise.all(opened.map(async ({ record, paneId }) => {
    try {
      await openRecordInPane(paneId, record);
      await restoreRecordSubagents(paneId, record);
      for (const id of superseded.get(record.id) ?? []) patchRecord(id, { lifecycle: 'closed' });
      restored += 1;
    } catch (error) {
      failed(record, error);
    } finally {
      restoring.delete(record.id);
    }
  }));
  return restored;
}

/**
 * Restart a pane's provider after it failed or its process went away, on the
 * same conversation. The journal keeps everything said so far as history.
 */
const reconnectingPanes = new Map<number, Promise<boolean>>();

export function reconnectStructuredSession(paneId: number): Promise<boolean> {
  const inFlight = reconnectingPanes.get(paneId);
  if (inFlight) return inFlight;
  const run = doReconnectStructuredSession(paneId).finally(() => {
    if (reconnectingPanes.get(paneId) === run) reconnectingPanes.delete(paneId);
  });
  reconnectingPanes.set(paneId, run);
  return run;
}

async function doReconnectStructuredSession(paneId: number): Promise<boolean> {
  const record = recordForPane(paneId);
  const attachment = attachments.get(paneId);
  const provider = record ? structuredChatProvider(record.provider) : null;
  if (!record || !attachment || !provider) return false;
  recordState(paneId);
  await provider.close(paneId).catch(() => {});
  // The restarted provider begins with no items; diff from scratch so the old
  // items are not read as a clear.
  attachment.last = null;
  patchRecord(record.id, { lifecycle: 'starting' });
  try {
    await openRecordInPane(paneId, get(structuredSessions)[record.id] ?? record);
    return provider.get(paneId)?.status !== 'failed';
  } catch {
    patchRecord(record.id, { lifecycle: 'failed' });
    return false;
  }
}

/**
 * Resume a stopped or interrupted turn in this pane without adding a user
 * message to the transcript. Reconnects the provider first if it exited or failed.
 */
export async function resumeStoppedTurn(paneId: number): Promise<boolean> {
  const record = recordForPane(paneId);
  const agent = record?.provider ?? get(structuredChatPanes)[paneId];
  const provider = structuredChatProvider(agent);
  if (!provider?.resumeTurn) return false;
  const state = provider.get(paneId);
  if (state?.status === 'working') return false;
  if (!state || state.status === 'failed' || state.status === 'closed') {
    const ok = await reconnectStructuredSession(paneId);
    if (!ok) return false;
  }
  await provider.resumeTurn(paneId);
  return true;
}

// ---------------------------------------------------------------------------
// Explicit session operations
// ---------------------------------------------------------------------------

/**
 * Answer an approval and journal the decision. The provider then drops the
 * request from its state, which the recorder would otherwise journal again as
 * a bare `approval.resolved`.
 */
export async function answerStructuredApproval(
  paneId: number,
  requestId: string | number,
  decision: 'accept' | 'acceptForSession' | 'decline',
  optionId?: string,
  optionLabel?: string,
  answers?: AskAnswer[],
): Promise<void> {
  const record = recordForPane(paneId);
  const attachment = attachments.get(paneId);
  const provider = structuredChatProvider(record?.provider ?? get(structuredChatPanes)[paneId]);
  if (record && attachment) {
    attachment.answered.add(String(requestId));
    journalFor(record).record([{ type: 'approval.resolved', payload: { requestId: String(requestId), decision, ...(optionId ? { optionId } : {}), ...(optionLabel ? { optionLabel } : {}) } }]);
    dirtyJournals.add(record.id);
    scheduleSave();
  }
  if (answers) await provider?.answerApproval(paneId, requestId, decision, optionId, answers);
  else await provider?.answerApproval(paneId, requestId, decision, optionId);
}

/**
 * Persist a chat's child agents on its record. Called by the Spacron MCP
 * subagent engine whenever a child starts, reports, is answered or ends.
 */
export interface SubagentSpawnReceipt {
  id: string;
  agent: string;
  name?: string;
  title?: string;
  assignment: string;
  startedAt: number;
  /** The transcript item this receipt follows, or null for the start of chat. */
  messageId?: string | null;
  command?: { text: string; output: string };
  /** Started by the provider itself, not by Spacron. */
  native?: boolean;
}

/**
 * The record's receipts plus any subagent the provider started itself, or null
 * when there is nothing new. Each one follows the prompt whose turn started it.
 */
function withNativeSpawnReceipts(
  record: StructuredSessionRecord,
  items: TerminalChatItem[],
  children: StructuredSubagentSession[] = [],
): SubagentSpawnReceipt[] | null {
  const current = record.subagentSpawnReceipts ?? [];
  const known = new Set(current.map((receipt) => receipt.id));
  const added: SubagentSpawnReceipt[] = [];
  for (const child of children) {
    if (known.has(child.id)) continue;
    const spawnedAt = items.findIndex((item) => item.subagentId === child.id);
    const active = child.status === 'starting' || child.status === 'running' || child.status === 'needs-input';
    // A finished child with no item here is left over from before a /clear.
    if (spawnedAt < 0 && !active) continue;
    const before = spawnedAt < 0 ? items : items.slice(0, spawnedAt);
    const prompt = [...before].reverse().find((item) => item.kind === 'user');
    if (!prompt) continue;
    const title = child.title?.trim();
    added.push({
      id: child.id,
      agent: record.provider.replace(/^acp:/, ''),
      name: child.name,
      ...(title ? { title } : {}),
      assignment: child.assignment.slice(0, 600),
      startedAt: child.startedAt,
      messageId: prompt.id,
      native: true,
    });
  }
  return added.length ? [...current, ...added] : null;
}

export function subagentSpawnReceipts(record: StructuredSessionRecord, children: StructuredSubagentSession[] = []): SubagentSpawnReceipt[] {
  const receipts = new Map((record.subagentSpawnReceipts ?? []).map((receipt) => [receipt.id, receipt]));
  for (const child of [...(record.subagents ?? []), ...children]) {
    const existing = receipts.get(child.id);
    const title = child.title?.trim() || undefined;
    if (existing) {
      if (title && existing.title !== title) {
        receipts.set(child.id, { ...existing, title });
      }
      continue;
    }
    const { id, agent, assignment, startedAt } = child;
    const name = child.name;
    receipts.set(id, { id, agent, name, ...(title ? { title } : {}), assignment: assignment.slice(0, 600), startedAt });
  }
  const result = [...receipts.values()];
  if (result.every((receipt) => receipt.messageId !== undefined)) return result;

  // The journal supplies a timestamp even for providers that omit one.
  const prompts = journalFor(record).snapshot().items
    .filter((item) => item.kind === 'user')
    .map((item) => ({ id: item.id, at: Date.parse(item.time ?? '') }))
    .reverse();

  return result.map((receipt) => {
    if (receipt.messageId !== undefined) return receipt;
    const prompt = prompts.find(({ at }) => at <= receipt.startedAt);
    return prompt ? { ...receipt, messageId: prompt.id } : receipt;
  });
}

export function recordSubagentSnapshot(recordId: string, children: StructuredSubagentSession[]): void {
  const paneId = children[0]?.parentSessionId;
  const attachment = paneId == null ? undefined : attachments.get(paneId);
  // A fast spawn can arrive before the provider update's journal debounce.
  if (paneId != null && attachment?.recordId === recordId && attachment.timer) {
    clearTimeout(attachment.timer);
    recordState(paneId);
  }
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  patchRecord(recordId, { subagents: children, subagentSpawnReceipts: subagentSpawnReceipts(record, children) });
}

export function recordSubagentSpawnCommand(
  recordId: string,
  child: StructuredSubagentSession,
  messageId: string | null,
  command: NonNullable<SubagentSpawnReceipt['command']>,
): void {
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  const receipts = subagentSpawnReceipts(record, [child]);
  patchRecord(recordId, {
    subagentSpawnReceipts: receipts.map((receipt) =>
      receipt.id === child.id ? { ...receipt, messageId, command } : receipt),
  });
}

/** The approval the session is waiting on right now, oldest first. */
export function currentStructuredRequest(paneId: number) {
  const record = recordForPane(paneId);
  const state = record ? structuredChatProvider(record.provider)?.get(paneId) : null;
  return state?.approvals[0] ?? null;
}

/**
 * Archive or restore the chat this pane is showing. Archiving takes it out of
 * the pane's tabs, /history and restore; its journal, native id and title stay
 * on disk for /unarchive.
 */
export function archiveStructuredSession(paneId: number, archived = true): boolean {
  const record = recordForPane(paneId);
  if (!record || record.view !== 'chat') return false;
  patchRecord(record.id, archived ? { archived: true, archivedAt: Date.now() } : { archived: false, archivedAt: undefined });
  return true;
}

/** Archive or restore one record by id (a tab that is not the current chat). */
export function archiveStructuredRecord(recordId: string, archived = true): boolean {
  const record = get(structuredSessions)[recordId];
  if (!record) return false;
  if (archived && record.view === 'terminal') {
    void import('./terminal-threads').then((mod) => mod.stopTerminalThread(recordId)).catch(() => {});
  }
  patchRecord(record.id, archived ? { archived: true, archivedAt: Date.now() } : { archived: false, archivedAt: undefined });
  return true;
}

/** Archived chats, most recently archived first, for /archived. */
export function listArchivedSessions(filter: { projectId?: string | null; provider?: string } = {}): StructuredSessionRecord[] {
  return Object.values(get(structuredSessions))
    .filter((record) => record.archived
      && (filter.projectId == null || record.projectId === filter.projectId)
      && (!filter.provider || record.provider === filter.provider))
    .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt));
}

/** Mirror the objective a `/goal` command sent, and whether it is paused. */
export function setStructuredGoal(paneId: number, text: string, state: 'active' | 'paused' = 'active'): boolean {
  const record = recordForPane(paneId);
  const clean = text.trim().slice(0, 300);
  if (!record || !clean) return false;
  patchRecord(record.id, { goal: { text: clean, state, at: Date.now() } });
  return true;
}

export function clearStructuredGoal(paneId: number): boolean {
  const record = recordForPane(paneId);
  if (!record) return false;
  patchRecord(record.id, { goal: null });
  return true;
}

/** One answered approval or question card, as the transcript shows it. */
export interface ApprovalReceipt {
  requestId: string;
  title: string;
  decision: string | null;
  optionId: string | null;
  optionLabel?: string | null;
  at: number;
  /** The newest chat row when it was answered; null when there was none. */
  afterItemId: string | null;
}

/**
 * Answered request cards from the journal, oldest first. Built from the paired
 * `approval.requested` / `approval.resolved` events, so a receipt survives a
 * reload with the answer that was actually sent.
 */
export function approvalReceipts(recordId: string): ApprovalReceipt[] {
  const record = get(structuredSessions)[recordId];
  if (!record) return [];
  const journal = journalFor(record);
  const titles = new Map<string, string>();
  const out: ApprovalReceipt[] = [];
  const seen = new Set(journal.foldedItems.map((item) => item.id));
  let newest = journal.foldedItems.at(-1)?.id ?? null;
  for (const event of journal.since(journal.replayableFrom)) {
    if (event.type === 'session.cleared') {
      titles.clear();
      out.length = 0;
      seen.clear();
      newest = null;
      continue;
    }
    // Only a row's first appearance moves the mark: a late update to an older
    // tool row must not drag the receipt back up the chat.
    const item = event.payload.item as TerminalChatItem | undefined;
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      newest = item.id;
    }
    if (event.type === 'approval.requested') {
      titles.set(String(event.payload.requestId), String(event.payload.title ?? 'Approval'));
    } else if (event.type === 'approval.resolved') {
      const requestId = String(event.payload.requestId);
      out.push({
        requestId,
        title: titles.get(requestId) ?? 'Approval',
        decision: typeof event.payload.decision === 'string' ? event.payload.decision : null,
        optionId: typeof event.payload.optionId === 'string' ? event.payload.optionId : null,
        optionLabel: typeof event.payload.optionLabel === 'string' ? event.payload.optionLabel : null,
        at: event.at,
        afterItemId: newest,
      });
    }
  }
  return out.slice(-12);
}

export function renameStructuredSession(paneId: number, title: string): boolean {
  const record = recordForPane(paneId);
  const clean = title.trim().slice(0, 120);
  if (!record || !clean) return false;
  patchRecord(record.id, { title: clean, titleAuto: false });
  updateSessionTitle(paneId, clean);
  void import('./mcp-subagents').then((mod) => mod.syncSubagentTitle(paneId, clean)).catch(() => {});
  return true;
}

/** Rename a chat whether or not it is running. */
export function renameStructuredRecord(recordId: string, title: string): boolean {
  const clean = title.trim().slice(0, 120);
  if (!clean || !get(structuredSessions)[recordId]) return false;
  patchRecord(recordId, { title: clean, titleAuto: false });
  const pane = findPaneForRecord(recordId);
  if (pane !== null && !isVirtualStructuredPane(pane)) {
    updateSessionTitle(pane, clean);
    void import('./mcp-subagents').then((mod) => mod.syncSubagentTitle(pane, clean)).catch(() => {});
  }
  return true;
}

export function compactStructuredSession(paneId: number): boolean {
  const record = recordForPane(paneId);
  if (!record) return false;
  const journal = journals.get(record.id);
  if (!journal) return false;
  journal.compact();
  dirtyJournals.add(record.id);
  scheduleSave();
  return true;
}

/**
 * Start a new conversation in this pane: the provider restarts without a
 * resume id and the journal marks the clear (the old conversation stays in
 * the journal up to that point).
 */
/**
 * Whether a chat holds anything worth coming back to. A chat opened and never
 * used (still on its default name, no prompt sent) is clutter in the tab strip
 * and the earlier-chats list. A chat that was renamed, or that predates the
 * naming flag, is always kept: it has a title someone chose.
 */
export function recordHasConversation(record: StructuredSessionRecord): boolean {
  if (record.titleAuto !== true) return true;
  return journalFor(record).snapshot().items.some((item) => item.kind === 'user');
}

/** User prompts and agent replies in the chat's journal; 0 for a chat nothing was said in. */
export function recordMessageStats(record: StructuredSessionRecord): { messageCount: number; firstPrompt: string } {
  const items = journalFor(record).snapshot().items;
  const first = items.find((item) => item.kind === 'user') as { text?: string } | undefined;
  return {
    messageCount: items.filter((item) => item.kind === 'user' || item.kind === 'assistant').length,
    firstPrompt: first?.text?.trim() ?? '',
  };
}

export async function clearStructuredConversation(paneId: number): Promise<boolean> {
  const record = recordForPane(paneId);
  const attachment = attachments.get(paneId);
  const provider = record ? structuredChatProvider(record.provider) : null;
  if (!record || !attachment || !provider) return false;
  recordState(paneId);
  await provider.close(paneId).catch(() => {});
  attachment.last = null;
  journalFor(record).record([{ type: 'session.cleared', payload: {} }]);
  dirtyJournals.add(record.id);
  clearPaneContext(paneId);
  await restoreRecordSubagents(paneId, { ...record, subagents: [] });
  const nextVisualsKey = crypto.randomUUID();
  deleteRecordVisualsIfUnused(record.visualsKey, new Set([record.id]));
  patchRecord(record.id, {
    nativeSessionId: null, forkSourceId: null, seedContext: false, lifecycle: 'starting', turnId: null,
    subagents: [], subagentSpawnReceipts: [], sourcePaths: [], visualsKey: nextVisualsKey, awaitingAnswer: false,
  });
  bindStructuredVisualsKey(paneId, nextVisualsKey);
  await hydrateStructuredVisuals(paneId, nextVisualsKey);
  setStructuredChatHistory(paneId, []);
  const { forgetChatCommands } = await import('$lib/services/terminal-chat-commands');
  const { clearQueue } = await import('$lib/services/terminal-chat-queue');
  forgetChatCommands(paneId);
  clearQueue(paneId);
  const latest = get(structuredSessions)[record.id] ?? record;
  await provider.start(paneId, record.cwd, { access: accessFor(latest), model: latest.model, effort: latest.effort });
  return provider.get(paneId)?.status !== 'failed';
}

/** Earlier conversations, newest first. */
export function linkThreads(sourceId: string, targetIds: string[]): void {
  const source = get(structuredSessions)[sourceId];
  if (!source || !targetIds.length) return;
  patchRecord(sourceId, { linkedThreads: [...new Set([...(source.linkedThreads ?? []), ...targetIds])] });
}

export function listStructuredSessions(filter: { projectId?: string | null; provider?: string; includeArchived?: boolean; standalone?: boolean } = {}): StructuredSessionRecord[] {
  return Object.values(get(structuredSessions))
    .filter((record) => (filter.includeArchived || !record.archived)
      && (filter.projectId == null || record.projectId === filter.projectId)
      && (!filter.provider || record.provider === filter.provider)
      && (filter.standalone === undefined || Boolean(record.standalone) === filter.standalone))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Add a notice line (a divider) to a chat's history, e.g. after it moved. */
export function recordChatNotice(recordId: string, text: string): void {
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  journalFor(record).record([{
    type: 'notice',
    payload: { item: { id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, kind: 'notice', text } },
  }]);
  dirtyJournals.add(record.id);
  scheduleSave();
}

function previousAgents(items: readonly TerminalChatItem[], current: string): string[] {
  const commands = new Set<string>();
  for (let i = items.length - 1; i >= 0 && commands.size < 2; i--) {
    const command = items[i].agentSwitch?.from.command;
    if (command && command !== current) commands.add(command);
  }
  return [...commands];
}

function recordSwitchNotice(
  record: StructuredSessionRecord,
  targetAgent: StructuredChatAgent,
  options: { model?: string | null; effort?: string | null },
  livePane?: number,
  interrupted = false,
): void {
  const items = journalFor(record).snapshot().items;
  if (!items.some(item => item.kind === 'user')) return;
  const from = {
    command: record.preset ?? commandForAgent(record.provider),
    name: agentLabel(record.provider, record.preset),
  };
  const to = { command: commandForAgent(targetAgent), name: agentLabel(targetAgent) };
  const model = options.model && options.model !== 'default' ? options.model : undefined;
  const effort = options.effort && options.effort !== 'default' ? options.effort : undefined;
  const afterItemId = livePane === undefined ? undefined : [...items].reverse().find(i => !i.agentSwitch)?.id;
  const item: TerminalChatItem = {
    id: `switch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: 'notice',
    text: `Switched from ${from.name} to ${to.name}`,
    agentSwitch: { from, to, afterItemId, fromModel: record.model ?? undefined, model, effort, carriesContext: true, ...(interrupted ? { interrupted } : {}) },
  };
  journalFor(record).record([{ type: 'notice', payload: { item } }]);
  if (from.command !== to.command) {
    patchRecord(record.id, { previousAgentCommands: previousAgents([...items, item], to.command) });
  }
  if (livePane !== undefined) {
    setStructuredChatHistory(livePane, [...(get(structuredChatHistory)[livePane] ?? []), item]);
  }
  dirtyJournals.add(record.id);
}

/** Switch the active agent between turns and seed the new session from the chat history. */
export async function switchStructuredAgent(
  paneId: number,
  targetAgent: StructuredChatAgent,
  options: { model?: string | null; effort?: string | null } = {},
): Promise<boolean> {
  const record = recordForPane(paneId);
  const targetProvider = structuredChatProvider(targetAgent);
  if (!record || !targetProvider) return false;
  const prevProvider = structuredChatProvider(record.provider);
  const currentState = prevProvider?.get(paneId);
  if (currentState?.status === 'working') return false;

  if (record.provider === targetAgent) {
    if (options.model && options.model !== (currentState?.model ?? record.model) && !currentState?.stoppedTurn) {
      recordState(paneId);
      recordSwitchNotice(record, targetAgent, options, paneId);
    }
    if (options.model && options.model !== currentState?.model) targetProvider.setModel(paneId, options.model);
    if (options.effort && options.effort !== currentState?.effort) targetProvider.setEffort(paneId, options.effort);
    patchRecord(record.id, {
      ...(options.model !== undefined ? { model: options.model } : {}),
      ...(options.effort !== undefined ? { effort: options.effort } : {}),
    });
    return true;
  }

  await retargetStructuredPane(paneId, record, targetAgent, options);
  try {
    await openRecordInPane(paneId, get(structuredSessions)[record.id] ?? record);
    return targetProvider.get(paneId)?.status !== 'failed';
  } catch {
    patchRecord(record.id, { lifecycle: 'failed' });
    return false;
  }
}

/**
 * Point a pane's chat at another agent without starting it. Everything the user
 * sees changes before this returns; the promise is only the old agent closing.
 * With `deferClose` the caller closes the old agent itself, because one that is
 * still starting cannot be closed yet.
 */
export function retargetStructuredPane(
  paneId: number,
  record: StructuredSessionRecord,
  targetAgent: StructuredChatAgent,
  options: { model?: string | null; effort?: string | null } = {},
  deferClose = false,
): Promise<void> {
  const prevProvider = structuredChatProvider(record.provider);
  const currentState = prevProvider?.get(paneId);
  recordState(paneId);
  const attachment = attachments.get(paneId);
  if (attachment) {
    if (attachment.timer) clearTimeout(attachment.timer);
    attachment.unsubscribe();
    attachments.delete(paneId);
  }
  const closing = deferClose ? undefined : prevProvider?.close(paneId).catch(() => {});

  const journal = journalFor(record);
  const hasConversation = journal.snapshot().items.some((item) => item.kind === 'user');
  const nextPreset = commandForAgent(targetAgent);
  // The context carries over after a stopped or failed turn too, so say so.
  recordSwitchNotice(record, targetAgent, options, undefined, Boolean(currentState?.stoppedTurn) || currentState?.status === 'failed');
  const stopped = currentState?.stoppedTurn?.reason;
  // A handover nobody has sent yet keeps its origin: the agent in between never spoke.
  const unsent = get(structuredSessions)[record.id]?.handoverFrom;
  const handoverFrom: HandoverFrom | null = hasConversation
    ? unsent ?? { agent: agentLabel(record.provider, record.preset), cwd: record.cwd, interrupted: stopped === 'interrupted' || stopped === 'error', at: Date.now() }
    : null;

  patchRecord(record.id, {
    provider: targetAgent,
    preset: nextPreset,
    accountId: accountFor(nextPreset),
    accountLabel: activeAccount(get(accountsState), targetAgent)?.label ?? null,
    nativeSessionId: null,
    forkSourceId: null,
    model: options.model ?? null,
    effort: options.effort ?? null,
    seedContext: hasConversation,
    handoverFrom,
    lifecycle: 'starting',
  });

  switchingPanes.add(paneId);
  pendingLinks.set(paneId, record.id);
  try {
    markStructuredChatPane(paneId, targetAgent, nextPreset, 'chat');
  } finally {
    switchingPanes.delete(paneId);
  }
  // The old agent's messages left with it; show the saved ones straight away.
  showJournaledHistory(paneId, get(structuredSessions)[record.id] ?? record, journal.snapshot().items);
  return closing ?? Promise.resolve();
}

/**
 * Move a chat to another saved account of the same agent. An account cannot open
 * another's conversation, so the agent starts fresh and is handed the history
 * with the next message. False when the agent did not start there.
 */
export async function switchStructuredAccount(recordId: string, account: { id: string; label: string }): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  const provider = record ? structuredChatProvider(record.provider) : null;
  if (!record || !provider) return false;
  const paneId = findPaneForRecord(recordId);
  const attachment = paneId !== null ? attachments.get(paneId) : undefined;
  if (paneId !== null) {
    if (attachment) recordState(paneId);
    await provider.close(paneId).catch(() => {});
    if (attachment) attachment.last = null;
  }
  const current = get(structuredSessions)[recordId];
  if (!current) return false;
  const hasConversation = journalFor(current).snapshot().items.some((item) => item.kind === 'user');
  recordChatNotice(recordId, `Usage limit reached. Continued on ${account.label}.`);
  patchRecord(recordId, {
    accountId: account.id,
    accountLabel: account.label,
    nativeSessionId: null,
    forkSourceId: null,
    seedContext: hasConversation,
    handoverFrom: hasConversation
      ? current.handoverFrom ?? { agent: agentLabel(current.provider, current.preset), cwd: current.cwd, interrupted: true, at: Date.now() }
      : null,
    lifecycle: attachment ? 'starting' : 'detached',
  });
  if (paneId === null || !attachment) return true;
  try {
    await openRecordInPane(paneId, get(structuredSessions)[recordId] ?? current);
    const status = provider.get(paneId)?.status;
    return Boolean(status) && status !== 'failed' && status !== 'closed';
  } catch {
    patchRecord(recordId, { lifecycle: 'failed' });
    return false;
  }
}

/**
 * Switch this pane to an earlier conversation of the same provider: the
 * current one is left detached (resumable later), the chosen one resumes here.
 */
export async function resumeStructuredSessionInPane(paneId: number, recordId: string): Promise<boolean> {
  const current = recordForPane(paneId);
  const attachment = attachments.get(paneId);
  const target = get(structuredSessions)[recordId];
  if (!current || !attachment || !target || target.id === current.id) return false;
  if (target.provider !== current.provider) return false;
  if ([...paneRecords.values()].includes(target.id)) return false;
  const provider = structuredChatProvider(target.provider);
  if (!provider) return false;
  recordState(paneId);
  await provider.close(paneId).catch(() => {});
  unbindStructuredVisualsPane(paneId);
  patchRecord(current.id, { lifecycle: 'detached' });
  attachment.recordId = target.id;
  attachment.last = null;
  attachment.answered.clear();
  paneRecords.set(paneId, target.id);
  patchRecord(target.id, { view: 'chat', lifecycle: 'starting', archived: false, archivedAt: undefined });
  if (target.title) updateSessionTitle(paneId, target.title);
  try {
    await restoreRecordSubagents(paneId, target);
    await openRecordInPane(paneId, target);
    return provider.get(paneId)?.status !== 'failed';
  } catch {
    patchRecord(target.id, { lifecycle: 'failed' });
    return false;
  }
}

/**
 * Open a saved chat in its own new pane, leaving the source pane and its agent
 * running. Returns the new pane, or null when none could be created.
 *
 * `side` marks a chat meant for questions, not a fork to work in: it always asks
 * before acting, and `question` holds it to answering its first message.
 */
export async function openStructuredRecordBeside(sourcePaneId: number, recordId: string, side?: 'question' | 'chat'): Promise<number | null> {
  const source = recordForPane(sourcePaneId);
  const target = get(structuredSessions)[recordId];
  if (!source || !target || !structuredChatProvider(target.provider)) return null;
  const useVirtual = Boolean(source.standalone || isVirtualStructuredPane(sourcePaneId) || !target.projectId);
  const paneId = useVirtual
    ? allocateVirtualStructuredPaneId()
    : await createTerminalSession(target.cwd, undefined, target.projectId ?? undefined, {
        assignPane: false,
        // No room, tab or sidebar row on the stage: the right sidebar shows it.
        hidden: true,
        agentPreset: target.preset ?? target.provider,
      });
  if (paneId === null) return null;
  // The source's child agents, goal and handoffs stay with the source.
  const inheritedItems = side ? journalFor(target).snapshot().items : [];
  const sideParent = side
    ? buildSideParentSummary({
        title: source.title,
        goal: source.goal?.text ?? null,
        items: inheritedItems,
        filesTouched: summariseItems(inheritedItems).filesTouched,
      })
    : null;
  patchRecord(target.id, { side: true, sideParent, standalone: Boolean(source.standalone), origin: 'chat', view: 'chat', lifecycle: 'starting', subagents: [], goal: null, handoffFrom: null, handoffTo: [], ...(side ? { access: 'ask' as const, ultracode: false } : {}) });
  if (side) beginSideChat(paneId, side === 'question');
  pendingLinks.set(paneId, target.id);
  markStructuredChatPane(paneId, target.provider, target.preset ?? undefined, 'chat');
  if (!isVirtualStructuredPane(paneId) && target.title) updateSessionTitle(paneId, target.title);
  try {
    await openRecordInPane(paneId, get(structuredSessions)[target.id] ?? target);
  } catch {
    patchRecord(target.id, { lifecycle: 'failed' });
  }
  return paneId;
}

/**
 * Fork the current conversation into a new session record: creates an independent
 * branch. If the provider supports native fork, it creates a native child conversation;
 * otherwise it forks the journal history cleanly.
 */
export async function forkStructuredSession(
  paneId: number,
  options: { title?: string; through?: string; target?: { agent: StructuredChatAgent; command: string } } = {},
): Promise<StructuredSessionRecord | null> {
  const current = recordForPane(paneId);
  if (!current) return null;
  const provider = structuredChatProvider(current.provider);
  if (!provider) return null;
  const newId = `ss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  let nativeSessionId: string | null = null;
  let forkMode: 'native' | 'journal-branch' = 'journal-branch';
  let forkSourceId: string | null = null;
  let forkAt: string | null = null;

  const target = options.target;
  const agent = target?.agent ?? current.provider;
  const switching = agent !== current.provider;
  if (switching && !structuredChatProvider(agent)) return null;
  const snap = journalFor(current).snapshot();
  let whole = true;
  if (options.through != null) {
    const end = snap.items.findIndex(item => item.id === options.through);
    if (end < 0) return null;
    whole = end === snap.items.length - 1;
    snap.items = snap.items.slice(0, end + 1);
    // Cut the provider's own conversation at the same message where it can be.
    if (!switching && !current.seedContext && current.nativeSessionId) {
      forkAt = provider.resumePoint?.(snap.items) ?? null;
      if (forkAt) forkSourceId = current.nativeSessionId;
      else if (!whole) nativeSessionId = await provider.forkThrough?.(paneId, options.through).catch(() => null) ?? null;
      if (forkAt || nativeSessionId) forkMode = 'native';
    }
    // One that forks when it starts would take in turns the source adds before then.
    if (provider.resumePoint) whole = false;
  }
  // `fork` always includes the latest turn, so an earlier selection cannot use it.
  if (!switching && whole && provider.capabilities?.fork && provider.fork) {
    try {
      const res = await provider.fork(paneId);
      if (typeof res === 'object' && res.nativeSessionId && res.nativeSessionId !== current.nativeSessionId) {
        nativeSessionId = res.nativeSessionId;
        forkMode = 'native';
      } else if (typeof res === 'object' && res.forkSourceId && !current.seedContext) {
        forkSourceId = res.forkSourceId;
        forkMode = 'native';
      }
    } catch {
      forkMode = 'journal-branch';
    }
  }

  // The fork starts from the parent's folded history, not an empty journal.
  const forkedJournal = new StructuredEventJournal(newId, agent, { v: 1, base: snap, events: [] });
  journals.set(newId, forkedJournal);
  dirtyJournals.add(newId);

  const title = options.title ?? `${current.title ?? 'Chat'} (fork)`;
  const nextVisualsKey = crypto.randomUUID();
  const record: StructuredSessionRecord = {
    ...current,
    id: newId,
    title,
    titleAuto: false,
    nativeSessionId,
    side: false,
    sideParent: null,
    handoverFrom: null,
    forkedFrom: current.id,
    linkedThreads: [],
    strictResumeId: undefined,
    turnId: null,
    goal: null,
    subagents: [],
    subagentSpawnReceipts: [],
    sourcePaths: [],
    handoffFrom: null,
    handoffTo: [],
    continuedLimitId: null,
    arenaMetrics: undefined,
    pinned: false,
    hidden: false,
    archived: false,
    archivedAt: undefined,
    fromPill: false,
    settledAt: null,
    snoozedUntil: null,
    lastVisitedAt: null,
    lastCompletedAt: null,
    awaitingAnswer: false,
    ...(switching ? {
      provider: agent, preset: target!.command, accountId: null, accountLabel: null,
      model: null, effort: null, access: null, fast: false, ultracode: false,
    } : {}),
    forkMode,
    forkSourceId,
    forkAt,
    // A source still waiting to be sent its history cannot pass it on natively.
    seedContext: current.seedContext === true || (!nativeSessionId && !forkSourceId && snap.items.some((item) => item.kind === 'user')),
    lifecycle: 'closed',
    machine: currentMachine(),
    visualsKey: nextVisualsKey,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  if (isSafeVisualsKey(current.visualsKey)) {
    void copyVisualsFolder(current.visualsKey, nextVisualsKey);
  }
  structuredSessions.update((all) => ({ ...all, [newId]: record }));
  scheduleSave();
  return record;
}

export interface RewindStructuredResult {
  ok: boolean;
  error?: string;
  filesRestored?: TurnCheckpointRestoreResult;
}

/**
 * Take a prompt and everything after it out of the conversation: the one named
 * by `turnId`, or the last one. When `restoreFiles` is set, verifies the hidden
 * Git checkpoint *before* truncating the conversation so a failed restore never
 * loses chat history.
 */
export async function rewindStructuredSessionDetailed(
  paneId: number,
  target?: { turnId?: string; restoreFiles?: boolean } | number,
): Promise<RewindStructuredResult> {
  const attachment = attachments.get(paneId);
  const provider = structuredChatProvider(recordForPane(paneId)?.provider);
  if (!attachment || !provider) return { ok: false, error: 'No active chat session to rewind.' };
  recordState(paneId);
  const current = recordForPane(paneId);
  if (!current) return { ok: false, error: 'No active chat session to rewind.' };

  const journal = journalFor(current);
  const items = journal.snapshot().items;
  const named = typeof target === 'object' ? target?.turnId : undefined;
  const restoreFiles = typeof target === 'object' ? Boolean(target?.restoreFiles) : false;
  const cut = items.map((item) => item.kind === 'user' && (!named || item.id === named)).lastIndexOf(true);
  if (cut < 0) return { ok: false, error: 'No previous user turn found to rewind to.' };

  let filesRestored: TurnCheckpointRestoreResult | undefined;
  if (restoreFiles) {
    const checkpoint = current.turnCheckpoints?.[items[cut].id];
    if (!checkpoint) {
      return {
        ok: false,
        error: 'No Git checkpoint was recorded for that turn. Conversation and files were left unchanged.',
      };
    }
    const verification = await verifyTurnCheckpoint(checkpoint.root, checkpoint.id).catch((err) => ({
      ok: false,
      checkpointId: checkpoint.id,
      root: checkpoint.root,
      toRestore: [],
      toRemove: [],
      reason: err instanceof Error ? err.message : String(err),
    }));
    if (!verification.ok) {
      return {
        ok: false,
        error: verification.reason || 'Could not verify checkpoint files. Conversation was left unchanged.',
      };
    }
    try {
      filesRestored = await restoreTurnCheckpoint(checkpoint.root, checkpoint.id);
    } catch (err) {
      return {
        ok: false,
        error: `Could not restore checkpoint files (${err instanceof Error ? err.message : String(err)}). Conversation was left unchanged.`,
      };
    }
  }

  // The journal drops images. Keep showing the ones on screen now.
  const history = get(structuredChatHistory)[paneId] ?? [];
  const pictured = new Map([...history, ...(provider.get(paneId)?.items ?? [])]
    .filter((item) => item.images?.length).map((item) => [item.id, item]));
  const shown = items.map((item) => {
    const live = pictured.get(item.id);
    return live ? { ...item, text: live.text, images: live.images } : item;
  });
  const kept = items.slice(0, cut);
  const keptIds = new Set(kept.map((item) => item.id));
  const prunedCheckpoints = pruneTurnCheckpoints(current.turnCheckpoints, keptIds);
  const shorten = () => {
    journals.set(current.id, new StructuredEventJournal(current.id, provider.agent, { v: 1, base: { seq: 0, items: kept, turns: 0 }, events: [] }));
    dirtyJournals.add(current.id);
  };

  let nativeOk = false;
  if (provider.capabilities?.rewind && provider.rewind) {
    nativeOk = await provider.rewind(paneId, { turnId: items[cut].id }).catch(() => false);
  }
  if (nativeOk) {
    // The provider's items just went; that is not a clear to record.
    attachment.last = provider.get(paneId);
    shorten();
    showJournaledHistory(paneId, current, shown.slice(0, cut));
    patchRecord(current.id, {
      nativeSessionId: provider.conversationId?.(paneId) ?? current.nativeSessionId,
      turnCheckpoints: prunedCheckpoints,
      lastSeq: 0, turnId: null, updatedAt: Date.now(),
    });
    dismissAwaitingAnswer(current.id);
    scheduleSave();
    return { ok: true, filesRestored };
  }

  const source = current.nativeSessionId ?? current.forkSourceId ?? null;
  const forkAt = source && !current.seedContext ? provider.resumePoint?.(kept) ?? null : null;
  await provider.close(paneId).catch(() => {});
  attachment.last = null;
  shorten();
  patchRecord(current.id, {
    nativeSessionId: null, forkSourceId: forkAt ? source : null, forkAt,
    seedContext: !forkAt && kept.some((item) => item.kind === 'user'),
    turnCheckpoints: prunedCheckpoints,
    lastSeq: 0, turnId: null, lifecycle: 'starting', updatedAt: Date.now(),
  });
  const reopen = async () => {
    await openRecordInPane(paneId, get(structuredSessions)[current.id] ?? current).catch(() => {});
    const status = provider.get(paneId)?.status;
    return status !== undefined && status !== 'failed' && status !== 'closed';
  };
  const ok = await reopen();
  if (!ok) {
    // Nothing was sent, so the old conversation is still whole: go back to it.
    await provider.close(paneId).catch(() => {});
    attachment.last = null;
    journals.set(current.id, journal);
    dirtyJournals.add(current.id);
    patchRecord(current.id, {
      nativeSessionId: current.nativeSessionId, forkSourceId: current.forkSourceId, forkAt: current.forkAt,
      seedContext: current.seedContext, turnCheckpoints: current.turnCheckpoints, lastSeq: journal.lastSeq, turnId: current.turnId,
    });
    await reopen();
  }
  if (ok) dismissAwaitingAnswer(current.id);
  showJournaledHistory(paneId, current, ok ? shown.slice(0, cut) : shown);
  scheduleSave();
  return { ok, filesRestored };
}

export async function rewindStructuredSession(
  paneId: number,
  target?: { turnId?: string; restoreFiles?: boolean } | number,
): Promise<boolean> {
  const res = await rewindStructuredSessionDetailed(paneId, target);
  return res.ok;
}

/**
 * Find the most recently archived or closed structured chat (preferring the
 * active project), unarchive it if needed, and return it so the shell can open
 * it back in view.
 */
export function reopenLatestClosedChat(activeProjectId?: string | null): StructuredSessionRecord | null {
  startSessionStore();
  const target = pickReopenableClosedChat(Object.values(get(structuredSessions)), activeProjectId);
  if (!target) return null;
  if (target.archived) {
    archiveStructuredRecord(target.id, false);
  }
  return get(structuredSessions)[target.id] ?? target;
}

/** Claim the latest closed chat in this project, worktree, and provider account. */
export function claimClosedChat(projectId: string, provider: StructuredChatAgent, preset: string, cwd: string, accountId?: string | null): StructuredSessionRecord | null {
  startSessionStore();
  const normalize = (path: string) => {
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const account = accountId ?? accountFor(preset) ?? 'default';
  const linked = new Set(paneRecords.values());
  const record = Object.values(get(structuredSessions))
    .filter((candidate) =>
      candidate.lifecycle === 'closed' && candidate.view === 'chat' && !candidate.archived && !candidate.side && !candidate.listChat &&
      candidate.projectId === projectId && candidate.provider === provider && candidate.preset === preset &&
      (candidate.accountId ?? 'default') === account && normalize(candidate.cwd) === normalize(cwd) &&
      (candidate.nativeSessionId || candidate.lastSeq > 0) &&
      !linked.has(candidate.id) && !restoring.has(candidate.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!record) return null;
  restoring.add(record.id);
  return record;
}

export function releaseStructuredSessionClaim(recordId: string): void {
  restoring.delete(recordId);
}

/**
 * Cold restore of a CLI agent pane that had been switched into chat (or back).
 * Returns the newest open record for that agent and folder, claimed so a
 * second pane can't take it too; null when the pane was never a chat.
 */
export function claimConvertedSession(projectId: string, preset: string, cwd: string): StructuredSessionRecord | null {
  startSessionStore();
  const linked = new Set(paneRecords.values());
  const norm = (path: string) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  const match = Object.values(get(structuredSessions))
    .filter((record) =>
      record.origin === 'converted' &&
      !record.archived &&
      record.projectId === projectId &&
      record.preset === preset &&
      norm(record.cwd) === norm(cwd) &&
      record.lifecycle !== 'closed' &&
      !linked.has(record.id) &&
      !restoring.has(record.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!match) return null;
  restoring.add(match.id);
  return match;
}

/** Reconnect a claimed conversation in an idle agent pane. */
export async function restoreStructuredInChat(paneId: number, record: StructuredSessionRecord): Promise<boolean> {
  startSessionStore();
  try {
    pendingLinks.set(paneId, record.id);
    markStructuredChatPane(paneId, record.provider, record.preset ?? undefined);
    if (record.title) updateSessionTitle(paneId, record.title);
    await openRecordInPane(paneId, record);
    await restoreRecordSubagents(paneId, record);
    return structuredChatProvider(record.provider)?.get(paneId)?.status !== 'failed';
  } catch (error) {
    console.warn('Could not restore converted chat', record.id, error);
    patchRecord(record.id, { lifecycle: 'failed' });
    return false;
  } finally {
    restoring.delete(record.id);
  }
}

/**
 * A claimed converted record whose pane came back as its CLI: link it to that
 * pane, so a later Continue in chat keeps the same record and journal.
 */
export function adoptConvertedPane(paneId: number, recordId: string): void {
  restoring.delete(recordId);
  formerRecords.set(paneId, recordId);
  patchRecord(recordId, { view: 'terminal', lifecycle: 'detached' });
}

/** For tests: forget in-memory state. */
export function __resetSessionStoreForTests(): void {
  for (const paneId of [...attachments.keys()]) {
    attachments.get(paneId)?.unsubscribe();
  }
  attachments.clear();
  paneRecords.clear();
  pendingLinks.clear();
  pendingSubagentPanes.clear();
  formerRecords.clear();
  savingImages.clear();
  switchingPanes.clear();
  restoring.clear();
  journals.clear();
  dirtyJournals.clear();
  unloadedJournals.clear();
  modelNamed.clear();
  nextVirtualPaneId = VIRTUAL_PANE_START;
  structuredSessions.set({});
  shuttingDown = false;
  __resetStructuredVisualsForTests();
}

// ---------------------------------------------------------------------------
// Standalone (outside-of-project) structured records & migration
// ---------------------------------------------------------------------------

export function createStandaloneStructuredRecord(opts: {
  id?: string;
  provider?: StructuredChatAgent;
  model?: string | null;
  effort?: string | null;
  cwd?: string;
  workspaceId?: string | null;
  title?: string | null;
  pinned?: boolean;
  createdAt?: number;
  updatedAt?: number;
  access?: StructuredAccess;
  fromPill?: boolean;
} = {}): StructuredSessionRecord {
  startSessionStore();
  const provider = opts.provider ?? 'claude';
  const preset = commandForAgent(provider);
  const preferredAccess = opts.access ?? get(standaloneChatDefaultAccess);
  const supportedModes = structuredChatProvider(provider)?.capabilities?.supportedAccessModes;
  const access = supportedModes && !supportedModes.includes(preferredAccess) ? 'ask' : preferredAccess;
  const now = opts.createdAt ?? Date.now();
  const record: StructuredSessionRecord = {
    id: opts.id ?? newRecordId(),
    provider,
    nativeSessionId: null,
    preset,
    accountId: accountFor(preset),
    accountLabel: activeAccount(get(accountsState), provider)?.label ?? null,
    cwd: opts.cwd ?? '.',
    projectId: null,
    standalone: true,
    standaloneWorkspaceId: opts.workspaceId ?? null,
    pinned: Boolean(opts.pinned),
    ...(opts.fromPill ? { fromPill: true } : {}),
    origin: 'chat',
    view: 'chat',
    lifecycle: 'detached',
    model: opts.model ?? null,
    effort: opts.effort ?? null,
    access,
    turnId: null,
    lastSeq: 0,
    title: opts.title ?? null,
    titleAuto: !opts.title,
    handoffFrom: null,
    handoffTo: [],
    machine: currentMachine(),
    visualsKey: crypto.randomUUID(),
    createdAt: now,
    updatedAt: opts.updatedAt ?? now,
  };
  structuredSessions.update((all) => ({ ...all, [record.id]: record }));
  scheduleSave();
  return record;
}

/** Chats being deleted. Stopping their agent takes a moment; until then they are out of every list. */
const deletingChats = new Set<string>();

export function isChatDeleting(recordId: string): boolean {
  return deletingChats.has(recordId);
}

export function setChatDeleting(recordId: string, deleting: boolean): void {
  if (deleting === deletingChats.has(recordId)) return;
  if (deleting) deletingChats.add(recordId);
  else deletingChats.delete(recordId);
  // The lists are read from this store: make them read again.
  if (get(structuredSessions)[recordId]) structuredSessions.update((all) => ({ ...all }));
}

/** Turn a chat run by the pill into a normal No Project chat. */
export function revealPillChat(recordId: string): void {
  if (get(structuredSessions)[recordId]?.fromPill) patchRecord(recordId, { fromPill: undefined });
}

/** A complete chat record and event journal transferred between pages (Dash -> main). */
export interface StructuredHandoverBundle {
  record: StructuredSessionRecord;
  journal: PersistedJournal;
  wasBusy: boolean;
}

/**
 * Finish writing a chat on this page, stop its agent, remove it from this page's
 * store (keeping its workspace and visuals files intact), and return the bundle
 * for the receiving page to adopt.
 */
export async function exportStructuredRecordForHandover(recordId: string): Promise<StructuredHandoverBundle | null> {
  if (unloadedJournals.has(recordId)) await loadSavedJournal(recordId);
  const existing = get(structuredSessions)[recordId];
  if (!existing) return null;
  let wasBusy = false;
  const paneId = findPaneForRecord(recordId);
  if (paneId !== null) {
    recordState(paneId);
    const live = structuredChatProvider(existing.provider)?.get(paneId) ?? null;
    wasBusy = Boolean(live && (live.status === 'working' || live.status === 'starting' || live.approvals.length > 0));
    const hadApproval = Boolean(live?.approvals.length);
    if (wasBusy) {
      recordChatNotice(
        recordId,
        hadApproval
          ? 'Opened from Dash while waiting for an answer. Send your reply below to continue.'
          : 'Opened from Dash while working. Send a message below to continue.',
      );
    }
    await detachStructuredPaneForRecord(recordId);
  }
  const latest = get(structuredSessions)[recordId] ?? existing;
  const journal = journalFor(latest).toJSON();
  const store = storage();
  try { store?.removeItem(JOURNAL_PREFIX + recordId); } catch { /* ignore */ }
  unloadedJournals.delete(recordId);
  idbJournals.delete(recordId);
  journals.delete(recordId);
  dirtyJournals.delete(recordId);
  if (idbUsable) void idbDelete(JOURNAL_PREFIX + recordId).catch(() => {});
  structuredSessions.update((all) => {
    if (!(recordId in all)) return all;
    const next = { ...all };
    delete next[recordId];
    return next;
  });
  flushSessionStore();
  return {
    record: {
      ...latest,
      fromPill: undefined,
      lifecycle: 'detached',
      updatedAt: Date.now(),
      ...(wasBusy && !latest.nativeSessionId ? { seedContext: true } : {}),
    },
    journal,
    wasBusy,
  };
}

/**
 * Adopt a chat handed over from another page (Dash -> main). Idempotent on
 * retries: never duplicates or regresses messages if the record already landed.
 */
export function importHandedOverStructuredRecord(bundle: StructuredHandoverBundle): boolean {
  if (!bundle?.record?.id || bundle.journal?.v !== 1) return false;
  startSessionStore();
  const id = bundle.record.id;
  const existing = get(structuredSessions)[id];
  if (existing && existing.lastSeq >= bundle.record.lastSeq) {
    revealPillChat(id);
    return true;
  }
  const journal = new StructuredEventJournal(id, bundle.record.provider, bundle.journal);
  unloadedJournals.delete(id);
  journals.set(id, journal);
  dirtyJournals.add(id);
  const record: StructuredSessionRecord = {
    ...bundle.record,
    fromPill: undefined,
    lifecycle: 'detached',
    lastSeq: journal.lastSeq,
  };
  structuredSessions.update((all) => ({ ...all, [id]: record }));
  flushSessionStore();
  return true;
}

export function listStandaloneStructuredRecords(
  state?: Record<string, StructuredSessionRecord>,
  opts?: { includeHidden?: boolean },
): StructuredSessionRecord[] {
  const all = state ?? get(structuredSessions);
  return Object.values(all)
    .filter((record) => record.standalone === true && !record.side && !record.fromPill && !record.archived && !deletingChats.has(record.id) && (opts?.includeHidden || !record.hidden))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

// ---------------------------------------------------------------------------
// Project list chats: project chats on virtual panes, listed under the project
// ---------------------------------------------------------------------------

export function createProjectListChatRecord(opts: {
  arena?: boolean;
  competitorNumber?: number;
  projectId: string;
  cwd: string;
  provider?: StructuredChatAgent;
  model?: string | null;
  effort?: string | null;
  history?: {
    nativeId: string;
    accountId: string;
    accountLabel?: string | null;
    title: string;
    items: TerminalChatItem[];
  };
}): StructuredSessionRecord {
  startSessionStore();
  const provider = opts.provider ?? 'claude';
  const preset = commandForAgent(provider);
  const now = Date.now();
  const record: StructuredSessionRecord = {
    id: newRecordId(),
    provider,
    nativeSessionId: opts.history?.nativeId ?? null,
    strictResumeId: opts.history?.nativeId,
    preset,
    accountId: opts.history ? opts.history.accountId : accountFor(preset),
    accountLabel: opts.history ? opts.history.accountLabel ?? null : activeAccount(get(accountsState), provider)?.label ?? null,
    cwd: opts.cwd,
    projectId: opts.projectId,
    standalone: false,
    listChat: true,
    ...(opts.arena ? { arenaMetrics: { elapsed: 0, competitorNumber: opts.competitorNumber } } : {}),
    pinned: false,
    origin: 'chat',
    view: 'chat',
    lifecycle: 'detached',
    model: opts.model ?? null,
    effort: opts.effort ?? null,
    // Unset: the chat runs with the project's access for its agent.
    access: null,
    turnId: null,
    lastSeq: 0,
    title: opts.history?.title ?? null,
    titleAuto: !opts.history,
    handoffFrom: null,
    handoffTo: [],
    machine: currentMachine(),
    visualsKey: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
  };
  if (opts.history?.items.length) {
    const journal = journalFor(record);
    journal.record(opts.history.items.map((item) => ({
      type: item.kind === 'user' ? 'user.message' : 'assistant.text',
      payload: { item: journalItem(item) },
    })));
    record.lastSeq = journal.lastSeq;
    dirtyJournals.add(record.id);
  }
  structuredSessions.update((all) => ({ ...all, [record.id]: record }));
  saveMessageImages(record.id, opts.history?.items ?? []);
  scheduleSave();
  return record;
}

/** Reuse the original record and journal when a past room chat moves to the project list. */
export function adoptHistoryChat(recordId: string, projectId: string): void {
  const record = get(structuredSessions)[recordId];
  if (!record || findPaneForRecord(recordId) !== null) {
    throw new Error('Close the original session before continuing it from History.');
  }
  patchRecord(recordId, {
    projectId,
    listChat: true,
    side: false,
    view: 'chat',
    archived: false,
    archivedAt: undefined,
    lifecycle: 'detached',
    strictResumeId: record.nativeSessionId ?? undefined,
    seedContext: record.seedContext || (!record.nativeSessionId && recordHasConversation(record)),
  });
}

/** A project's list chats: pinned first, then most recent. Archived ones are left out. */
export function listProjectListChatRecords(
  projectId: string,
  state?: Record<string, StructuredSessionRecord>,
): StructuredSessionRecord[] {
  const all = state ?? get(structuredSessions);
  return Object.values(all)
    .filter((record) => record.listChat === true && !record.arenaMetrics && record.projectId === projectId && !record.side && !record.archived && !record.hidden && !deletingChats.has(record.id))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/** A project's archived list chats, most recently archived first. */
export function listArchivedProjectListChatRecords(
  projectId: string,
  state?: Record<string, StructuredSessionRecord>,
): StructuredSessionRecord[] {
  const all = state ?? get(structuredSessions);
  return Object.values(all)
    .filter((record) => record.listChat === true && !record.arenaMetrics && record.projectId === projectId && !record.side && record.archived === true)
    .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt));
}

export function updateStandaloneStructuredRecord(
  recordId: string,
  patch: Partial<Pick<StructuredSessionRecord, 'title' | 'titleAuto' | 'pinned' | 'hidden' | 'settledAt' | 'snoozedUntil' | 'lastVisitedAt' | 'lastCompletedAt' | 'awaitingAnswer' | 'continuedLimitId' | 'listChat' | 'handoverFrom' | 'provider' | 'preset' | 'model' | 'effort' | 'fast' | 'access' | 'cwd' | 'standaloneWorkspaceId' | 'standalone' | 'projectId' | 'nativeSessionId' | 'forkSourceId' | 'seedContext' | 'lifecycle' | 'side' | 'view' | 'machine' | 'accountId' | 'accountLabel'>>,
): boolean {
  const existing = get(structuredSessions)[recordId];
  if (!existing) return false;
  patchRecord(recordId, patch);
  return true;
}

/** The question a chat's last turn ended on was skipped or put away: it no longer needs the user. */
export function dismissAwaitingAnswer(recordId: string): void {
  if (!get(structuredSessions)[recordId]?.awaitingAnswer) return;
  patchRecord(recordId, { awaitingAnswer: false });
  const paneId = findPaneForRecord(recordId);
  if (paneId !== null) noteStructuredQuestionSkipped(paneId);
}

/**
 * Choose the agent and model of a standalone chat that has no running pane. A
 * different agent cannot resume the old one's conversation or use its account, so
 * it starts fresh and is handed the history instead.
 */
export function retargetStandaloneRecord(
  recordId: string,
  agent: StructuredChatAgent,
  options: { model?: string | null; effort?: string | null } = {},
): void {
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  const preset = commandForAgent(agent);
  // A chat that already has a conversation shows the switch, as a live one does.
  if (agent !== record.provider || (options.model && options.model !== record.model)) {
    recordSwitchNotice(record, agent, options, undefined, record.lifecycle === 'failed');
  }
  patchRecord(recordId, {
    provider: agent,
    preset,
    model: options.model ?? null,
    effort: options.effort ?? null,
    ...(agent === record.provider ? {} : {
      accountId: accountFor(preset),
      accountLabel: activeAccount(get(accountsState), agent)?.label ?? null,
      nativeSessionId: null,
      forkSourceId: null,
      seedContext: journalFor(record).snapshot().items.some((item) => item.kind === 'user'),
      // An agent that never started this time: keep an earlier unsent handover's origin.
      handoverFrom: record.handoverFrom
        ?? (journalFor(record).snapshot().items.some((item) => item.kind === 'user')
          ? { agent: agentLabel(record.provider, record.preset), cwd: record.cwd, interrupted: false, at: Date.now() }
          : null),
    }),
  });
}

/** An agent's display name, e.g. "Claude Code". */
function agentLabel(provider: StructuredChatAgent, preset?: string | null): string {
  return getAgentDisplayName(preset ?? commandForAgent(provider))
    ?? structuredChatProvider(provider)?.label
    ?? provider;
}

export function findPaneForRecord(recordId: string): number | null {
  for (const [paneId, id] of paneRecords.entries()) {
    if (id === recordId) return paneId;
  }
  return null;
}

export function recordItemsSnapshot(recordId: string): import('$lib/services/terminal-chat').TerminalChatItem[] {
  const record = get(structuredSessions)[recordId];
  if (!record) return [];
  return journalFor(record).snapshot().items;
}

export function hasStandaloneConversation(record: StructuredSessionRecord): boolean {
  if (record.view === 'terminal') return true;
  const paneId = findPaneForRecord(record.id);
  const live = paneId === null ? null : structuredChatProvider(record.provider)?.get(paneId);
  return Boolean(live?.items.some((item) => item.kind === 'user'))
    || recordItemsSnapshot(record.id).some((item) => item.kind === 'user');
}

/**
 * Stop and unbind any live structured-chat provider process attached to
 * `recordId`, while keeping the durable thread record and journal intact.
 */
export async function detachStructuredPaneForRecord(recordId: string): Promise<void> {
  const existing = get(structuredSessions)[recordId];
  if (!existing) return;
  const paneId = findPaneForRecord(recordId);
  if (paneId === null) return;
  const attachment = attachments.get(paneId);
  if (attachment) {
    if (attachment.timer) clearTimeout(attachment.timer);
    attachment.unsubscribe();
    attachments.delete(paneId);
  }
  paneRecords.delete(paneId);
  unbindStructuredVisualsPane(paneId);
  const provider = structuredChatProvider(existing.provider);
  await provider?.close(paneId).catch(() => {});
  structuredChatHistory.update((all) => {
    if (!(paneId in all)) return all;
    const next = { ...all };
    delete next[paneId];
    return next;
  });
  structuredChatPanes.update((panes) => {
    if (!(paneId in panes)) return panes;
    const next = { ...panes };
    delete next[paneId];
    return next;
  });
}

export async function attachStandaloneRecordToPane(
  paneId: number,
  recordId: string,
  opts: { startProvider?: boolean } = {},
): Promise<boolean> {
  startSessionStore();
  if (unloadedJournals.has(recordId)) await loadSavedJournal(recordId);
  const record = get(structuredSessions)[recordId];
  const provider = record ? structuredChatProvider(record.provider) : null;
  if (!record || !provider) return false;

  const existingState = provider.get(paneId);
  if (isSafeVisualsKey(record.visualsKey)) {
    bindStructuredVisualsKey(paneId, record.visualsKey);
    void hydrateStructuredVisuals(paneId, record.visualsKey);
  }
  // An agent already bound to this pane holds its own turns. Reloading the
  // journal (which has them too) beside it would show the thread twice.
  const bound = paneRecords.get(paneId) === recordId && existingState !== null;
  if (bound && (!opts.startProvider || existingState.status === 'ready' || existingState.status === 'working' || existingState.status === 'starting')) {
    return true;
  }

  showJournaledHistory(paneId, record, journalFor(record).snapshot().items);

  if (!opts.startProvider) return true;

  pendingLinks.set(paneId, recordId);
  markStructuredChatPane(paneId, record.provider, record.preset ?? commandForAgent(record.provider), 'chat');
  try {
    await openRecordInPane(paneId, get(structuredSessions)[recordId] ?? record);
    return provider.get(paneId)?.status !== 'failed';
  } catch {
    patchRecord(recordId, { lifecycle: 'failed' });
    return false;
  }
}

/**
 * Point a chat that has no messages yet at another folder (a different
 * worktree). The agent was pre-started in the old folder, so it is closed and
 * the next start uses the new one. A chat with messages keeps its folder.
 */
export async function moveEmptyStructuredRecord(recordId: string, cwd: string): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  if (!record || !cwd) return false;
  if (journalFor(record).snapshot().items.some((item) => item.kind === 'user')) return false;
  const paneId = findPaneForRecord(recordId);
  if (paneId !== null) {
    const provider = structuredChatProvider(record.provider);
    const live = provider?.get(paneId);
    if (live?.status === 'working' || live?.items.some((item) => item.kind === 'user')) return false;
    const attachment = attachments.get(paneId);
    if (attachment) {
      if (attachment.timer) clearTimeout(attachment.timer);
      attachment.unsubscribe();
      attachments.delete(paneId);
    }
    await provider?.close(paneId);
  }
  patchRecord(recordId, { cwd, nativeSessionId: null });
  return true;
}

export async function deleteStandaloneStructuredRecord(recordId: string): Promise<boolean> {
  const existing = get(structuredSessions)[recordId];
  if (!existing) return false;
  if (existing.view === 'terminal') {
    await import('./terminal-threads').then((mod) => mod.stopTerminalThread(recordId)).catch(() => {});
  }
  await detachStructuredPaneForRecord(recordId);
  deleteRecordVisualsIfUnused(existing.visualsKey, new Set([recordId]));
  clearChatDraft(recordId);
  forgetInflightSend(recordId);
  const store = storage();
  try { store?.removeItem(JOURNAL_PREFIX + recordId); } catch { /* ignore */ }
  unloadedJournals.delete(recordId);
  idbJournals.delete(recordId);
  journals.delete(recordId);
  dirtyJournals.delete(recordId);
  if (idbUsable) void idbDelete(JOURNAL_PREFIX + recordId).catch(() => {});
  structuredSessions.update((all) => {
    const next = { ...all };
    delete next[recordId];
    return next;
  });
  flushSessionStore();
  return true;
}

const LEGACY_MIGRATION_FLAG = 'spacron_standalone_structured_migrated_v1';

export interface LegacyStandaloneThreadInput {
  id: string;
  title: string;
  provider?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  pinned?: boolean;
  standaloneWorkspaceId?: string | null;
  createdAt: number;
  lastActivityAt: number;
}

export interface LegacyStandaloneMessageInput {
  id: string;
  role: string;
  type?: string;
  text: string;
  ts: number;
  pending?: boolean;
}

/**
 * One-time, non-destructive migration from legacy standalone `chatThreads`
 * records into `StructuredSessionRecord` + `StructuredEventJournal`.
 */
export function migrateLegacyStandaloneRecords(
  threads: readonly LegacyStandaloneThreadInput[],
  messagesByThread: Record<string, readonly LegacyStandaloneMessageInput[]>,
  defaultProvider: StructuredChatAgent = 'claude',
): number {
  const store = storage();
  if (store?.getItem(LEGACY_MIGRATION_FLAG) === '1') return 0;

  const existingIds = new Set(Object.keys(get(structuredSessions)));
  let migrated = 0;

  for (const thread of threads) {
    const messages = (messagesByThread[thread.id] ?? []).filter(
      (m) => !m.pending && (m.role === 'user' || m.role === 'assistant') && m.text.trim(),
    );
    if (!messages.length) continue;
    const recordId = `ss_legacy_${thread.id}`;
    if (existingIds.has(recordId)) continue;

    const provider = defaultProvider;
    const record = createStandaloneStructuredRecord({
      id: recordId,
      provider,
      model: null,
      effort: null,
      cwd: '.',
      workspaceId: thread.standaloneWorkspaceId ?? thread.id,
      title: thread.title === 'New thread' ? null : thread.title,
      pinned: Boolean(thread.pinned),
      createdAt: thread.createdAt,
      updatedAt: thread.lastActivityAt,
      access: 'ask',
    });

    const drafts = messages.map((msg) => ({
      type: (msg.role === 'user' ? 'user.message' : 'assistant.text') as 'user.message' | 'assistant.text',
      payload: {
        item: {
          id: msg.id,
          kind: (msg.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
          text: msg.text,
          time: new Date(msg.ts).toISOString(),
        },
      },
    }));

    journalFor(record).record(drafts);
    dirtyJournals.add(record.id);
    patchRecord(record.id, {
      seedContext: messages.some((m) => m.role === 'user'),
      lastSeq: journalFor(record).lastSeq,
      titleAuto: thread.title === 'New thread',
    });
    migrated += 1;
  }

  try { store?.setItem(LEGACY_MIGRATION_FLAG, '1'); } catch { /* ignore */ }
  if (migrated > 0) flushSessionStore();
  return migrated;
}

/**
 * Delete chats whose last activity is before `cutoff`, with their journals.
 * Chats open in a pane, and chats that are starting or working, are kept.
 */
export function pruneStructuredSessions(cutoff: number, standalone: boolean): number {
  const live = new Set(paneRecords.values());
  const doomed = Object.values(get(structuredSessions)).filter((record) =>
    Boolean(record.standalone) === standalone
    && record.updatedAt > 0 && record.updatedAt < cutoff && !live.has(record.id) && !record.pinned
    // Being put away counts as in use until it comes back, then for a full period after.
    && (record.snoozedUntil ?? 0) < cutoff
    && record.lifecycle !== 'working' && record.lifecycle !== 'starting');
  if (!doomed.length) return 0;
  const store = storage();
  for (const record of doomed) {
    try { store?.removeItem(JOURNAL_PREFIX + record.id); } catch { /* ignore */ }
    unloadedJournals.delete(record.id);
    idbJournals.delete(record.id);
    journals.delete(record.id);
    dirtyJournals.delete(record.id);
    if (idbUsable) void idbDelete(JOURNAL_PREFIX + record.id).catch(() => {});
  }
  const gone = new Set(doomed.map((record) => record.id));
  for (const record of doomed) {
    deleteRecordVisualsIfUnused(record.visualsKey, gone);
  }
  structuredSessions.update((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !gone.has(id))));
  flushSessionStore();
  return doomed.length;
}
