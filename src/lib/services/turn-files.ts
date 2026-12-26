/**
 * Compares a project's files before and after every agent turn, so the chat's
 * "Edited N files" card can list what terminal commands changed. The snapshots
 * are taken in Rust (`turn_files.rs`); `turn-file-owners.ts` decides whose each
 * change is. Results are kept, because the transcript they belong to is.
 */
import { useEffect } from 'react';
import { useThreadRef, useThreadState, type ThreadScope } from '$lib/react/useThreadScope';
import { useStore } from '$lib/react/useStore';
import { get, writable } from '$lib/stores/storeCompat';
import { agentTurnStates, type AgentTurnState } from '$lib/stores/agentTurnState';
import { chatTurnDiffs } from '$lib/stores/chatViewSettings';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { getSessionAgentStartedAt, getSessionRoot, sessions } from '$lib/stores/terminal';
import { backendInvoke } from './backend';
import { recordForPane } from './structured-chat/session-store';
import { structuredChatProvider } from './structured-chat/registry';
import { getBoundTranscript, readTerminalTranscript, transcriptAgentFor, type TerminalChatItem } from './terminal-chat';
import type { FileChange, FileRollup } from './terminal-chat-rich';
import { filesNamed, pathKey, stillShows, unreportedFiles, type ChangedFile, type FileOwner, type TurnActor } from './turn-file-owners';

export interface TurnFilesRecord {
  id: string;
  /** The conversation, by each id a chat can know it as. */
  keys: string[];
  /** The message this turn answered. */
  promptId: string | null;
  promptAt: number | null;
  endedAt: number;
  root: string;
  files: { file: ChangedFile; owner: FileOwner }[];
  /** More files changed than were compared. */
  truncated: boolean;
  /** Worked out afterwards from the chat's commands: nothing was compared. */
  past?: boolean;
}

interface Conversation { keys: string[]; items: TerminalChatItem[]; cwd: string }

interface Turn {
  id: string;
  sessionId: number;
  cwd: string;
  /** The server the turn runs on; null for this computer. */
  machine: string | null;
  startedAt: number;
  endedAt: number | null;
  task?: string;
  root: string | null;
  snapshot: Promise<{ id: string; root: string } | null>;
  /** The conversation as it stood when the turn ended. */
  final?: Promise<Conversation | null>;
}

/** Terminal agents write their transcript a moment after they stop. */
const TRANSCRIPT_LAG_MS = 1_200;
/** How far a prompt's own time may be from the moment its turn was seen. */
const PROMPT_SLACK_MS = 10_000;

const active = (phase?: AgentTurnState['phase']) => phase === 'working' || phase === 'blocked';
const live = new Map<number, Turn>();
let ended: Turn[] = [];
let nextTurn = 0;
/** Servers from before these commands existed. */
const tooOld = new Set<string>();

const currentMachine = () => get(remoteTarget)?.url ?? null;
/** Another workspace may be open by the time a turn ends. */
const reachable = (turn: Turn) => turn.machine === currentMachine();

async function readConversation(turn: Turn): Promise<Conversation | null> {
  const record = recordForPane(turn.sessionId);
  let keys: string[];
  let items: TerminalChatItem[];
  if (record) {
    const state = structuredChatProvider(record.provider)?.get(turn.sessionId);
    if (!state) return null;
    items = state.items;
    keys = [record.id, state.threadId ?? record.nativeSessionId].filter((key): key is string => Boolean(key));
  } else {
    const agent = transcriptAgentFor(get(sessions).find((session) => session.id === turn.sessionId)?.agentPreset);
    if (!agent) return null;
    if (turn.endedAt !== null) await new Promise((resolve) => setTimeout(resolve, TRANSCRIPT_LAG_MS));
    const result = await readTerminalTranscript({
      sessionId: turn.sessionId, agent, cwd: turn.cwd,
      sinceMs: getSessionAgentStartedAt(turn.sessionId) ?? turn.startedAt,
      boundSessionId: getBoundTranscript(turn.sessionId), knownRevision: null,
    }).catch(() => null);
    if (!result?.sessionId) return null;
    items = result.messages;
    keys = [result.sessionId];
  }
  const from = turnStartIndex(items, turn.startedAt, record ? null : turn.task ?? '');
  return from < 0 ? null : { keys, items: items.slice(from), cwd: turn.cwd };
}

/**
 * Where a turn starts in its conversation. `task` is set when the transcript
 * was found by folder and could be another agent's: then its last prompt has to
 * match in time or in words.
 */
export function turnStartIndex(items: TerminalChatItem[], startedAt: number, task: string | null): number {
  const at = items.findIndex((item) => item.kind === 'user' && Math.abs(Date.parse(item.time ?? '') - startedAt) <= PROMPT_SLACK_MS);
  if (task === null && at >= 0) return at;
  const words = (text: string) => text.replace(/…$/, '').replace(/\s+/g, ' ').trim();
  const matches = (item: TerminalChatItem) => !task || words(item.text).includes(words(task).slice(0, 80));
  if (at >= 0 && matches(items[at])) return at;
  const last = items.map((item) => item.kind).lastIndexOf('user');
  return last >= 0 && (task === null || (task && matches(items[last]))) ? last : -1;
}

function conversationOf(turn: Turn): Promise<Conversation | null> {
  if (turn.endedAt === null) return readConversation(turn);
  turn.final ??= readConversation(turn);
  return turn.final;
}

const inside = (a: string, b: string) => `${pathKey(a, '.')}/`.startsWith(`${pathKey(b, '.')}/`);

function begin(sessionId: number, state: AgentTurnState): void {
  const record = recordForPane(sessionId);
  const machine = currentMachine();
  // Terminals on a server have no chat to show the card in.
  if (!get(chatTurnDiffs) || (machine !== null && (!record || tooOld.has(machine)))) return;
  const cwd = record?.cwd ?? getSessionRoot(sessionId);
  if (!cwd) return;
  const turn: Turn = {
    id: `${Date.now()}-${nextTurn += 1}`, sessionId, cwd, machine, startedAt: state.since, endedAt: null, task: state.task, root: null,
    // No snapshot (a folder that is gone, or too broad) only means no extra files.
    snapshot: backendInvoke<{ id: string; root: string }>('turn_files_begin', { cwd }).catch((error) => {
      if (machine !== null && String(error).includes('unsupported remote command')) tooOld.add(machine);
      return null;
    }),
  };
  void turn.snapshot.then((snapshot) => { turn.root = snapshot?.root ?? null; });
  live.set(sessionId, turn);
}

function retire(turn: Turn): void {
  if (live.get(turn.sessionId) === turn) live.delete(turn.sessionId);
  turn.endedAt ??= Date.now();
  // A structured chat is read now, before its next turn adds to it.
  if (recordForPane(turn.sessionId)) void conversationOf(turn);
  // An ended turn matters as long as one that overlapped it is running.
  const oldest = Math.min(Date.now() - 60_000, ...[...live.values()].map((other) => other.startedAt));
  ended = [...ended.filter((other) => other.endedAt! >= oldest), turn];
}

/** `keep`: the agent only went quiet, so the turn may still be running. */
async function compare(turn: Turn, keep: boolean): Promise<void> {
  const snapshot = await turn.snapshot;
  if (!snapshot || !reachable(turn)) return;
  const changes = await backendInvoke<{ root: string; files: ChangedFile[]; truncated: boolean }>('turn_files_end', { id: snapshot.id, keep });
  const own = await conversationOf(turn);
  if (!own) return;
  const others = [...live.values(), ...ended].filter((other) => other !== turn && other.machine === turn.machine
    && (other.endedAt ?? Infinity) >= turn.startedAt && other.startedAt <= (turn.endedAt ?? Infinity)
    && (inside(other.root ?? other.cwd, changes.root) || inside(changes.root, other.root ?? other.cwd)));
  const actors = (await Promise.all(others.map(conversationOf))).filter((actor): actor is Conversation => actor !== null);
  const files = unreportedFiles(changes.root, changes.files, turn.startedAt, own as TurnActor, actors);
  const prompt = own.items.filter((item) => item.kind === 'user').pop();
  const promptAt = Date.parse(prompt?.time ?? '');
  await save({
    id: turn.id, keys: own.keys, promptId: prompt?.id ?? null, promptAt: Number.isFinite(promptAt) ? promptAt : null,
    endedAt: turn.endedAt ?? Date.now(), root: changes.root, files, truncated: changes.truncated,
  });
}

function finish(turn: Turn, keep: boolean): void {
  if (!keep) retire(turn);
  void compare(turn, keep).catch((error) => console.warn('Could not compare the files of this turn:', error));
}

function discard(turn: Turn): void {
  retire(turn);
  void turn.snapshot.then((snapshot) => snapshot && reachable(turn) && backendInvoke('turn_files_discard', { id: snapshot.id })).catch(() => {});
}

/** Follow every agent's turns. Safe to call more than once. */
export function initTurnFiles(): void {
  if (stop) return;
  let previous: Record<number, AgentTurnState> = {};
  void prune();
  stop = agentTurnStates.subscribe((all) => {
    const before = previous;
    previous = all;
    for (const id of new Set([...Object.keys(before), ...Object.keys(all)].map(Number))) {
      const [was, now] = [before[id]?.phase, all[id]?.phase];
      if (was === now) continue;
      const turn = live.get(id);
      if (active(now)) {
        // A new prompt after the last turn went quiet: that turn is over.
        if (turn && was === 'quiet') discard(turn);
        if (!live.has(id)) begin(id, all[id]);
      } else if (turn) {
        if (!now) discard(turn);
        else finish(turn, now === 'quiet');
      }
    }
  });
}
let stop: (() => void) | null = null;
if (import.meta.hot) {
  import.meta.hot.dispose((data) => { data.running = Boolean(stop); stop?.(); });
  if (import.meta.hot.data?.running) setTimeout(initTurnFiles);
}

// ---------------------------------------------------------------------------
// Kept results
// ---------------------------------------------------------------------------

const DB_NAME = 'spacron-turn-files';
const STORE = 'turns';
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;
const records = writable<Record<string, TurnFilesRecord[]>>({});
const loaded = new Set<string>();
/** Conversations whose kept results have been read. */
const readKeys = writable<ReadonlySet<string>>(new Set());
let database: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('keys', 'keys', { multiEntry: true });
      store.createIndex('endedAt', 'endedAt');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function show(record: TurnFilesRecord): void {
  records.update((all) => {
    const next = { ...all };
    for (const key of record.keys) next[key] = [...(next[key] ?? []).filter((other) => other.id !== record.id), record];
    return next;
  });
}

async function save(record: TurnFilesRecord): Promise<void> {
  show(record);
  if (typeof indexedDB === 'undefined') return;
  const store = (await open()).transaction(STORE, 'readwrite').objectStore(STORE);
  // Also when nothing was found, so it is known that this turn was compared.
  store.put(record);
}

async function prune(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const store = (await open()).transaction(STORE, 'readwrite').objectStore(STORE);
    const request = store.index('endedAt').openCursor(IDBKeyRange.upperBound(Date.now() - KEEP_MS));
    request.onsuccess = () => {
      request.result?.delete();
      request.result?.continue();
    };
  } catch { /* Old results stay until the next start. */ }
}

async function load(key: string): Promise<void> {
  if (loaded.has(key)) return;
  loaded.add(key);
  const done = () => readKeys.update((all) => new Set(all).add(key));
  if (typeof indexedDB === 'undefined') return done();
  try {
    const request = (await open()).transaction(STORE).objectStore(STORE).index('keys').getAll(key);
    request.onsuccess = () => {
      // A result from this session is newer than what was read.
      const known = new Set((get(records)[key] ?? []).map((record) => record.id));
      for (const record of request.result as TurnFilesRecord[]) if (!known.has(record.id)) show(record);
      done();
    };
  } catch {
    loaded.delete(key);
  }
}

const NONE: TurnFilesRecord[] = [];

/** The compared turns of a conversation, and whether the kept ones have been read. */
export function useTurnFiles(...keys: (string | null | undefined)[]): { compared: TurnFilesRecord[]; ready: boolean } {
  const all = useStore(records);
  const read = useStore(readKeys);
  const wanted = keys.filter((key): key is string => Boolean(key)).join('\n');
  useEffect(() => { for (const key of wanted.split('\n')) if (key) void load(key); }, [wanted]);
  return {
    compared: wanted.split('\n').map((key) => all[key]).find((list) => list?.length) ?? NONE,
    ready: wanted !== '' && wanted.split('\n').every((key) => read.has(key)),
  };
}

// ---------------------------------------------------------------------------
// Turns that were never compared
// ---------------------------------------------------------------------------

/** A turn this recent may still be compared. */
const SETTLED_MS = 2 * 60 * 1000;
const MAX_PATHS = 5_000;

/** The files a conversation's earlier turns wrote, as far as their commands and the files as they are now tell. */
export async function pastTurnFiles(turns: { prompt: TerminalChatItem; items: TerminalChatItem[] }[], cwd: string): Promise<TurnFilesRecord[]> {
  const asked = turns.flatMap(({ prompt, items }) => filesNamed({ cwd, items }).map((named) => ({ prompt, named }))).slice(-MAX_PATHS);
  if (!asked.length) return [];
  const { root, files } = await backendInvoke<{ root: string; files: { index: number; path: string; modifiedMs: number | null }[] }>(
    'turn_files_times', { cwd, paths: asked.map(({ named }) => named.path) });
  const found = new Map<TerminalChatItem, Map<string, ChangedFile>>();
  for (const { index, path, modifiedMs } of files) {
    const { prompt, named } = asked[index];
    if (!stillShows(named, modifiedMs)) continue;
    if (!found.has(prompt)) found.set(prompt, new Map());
    found.get(prompt)!.set(path, { path, status: modifiedMs === null ? 'deleted' : 'modified', added: 0, removed: 0, modifiedMs, appWriteMs: null, lines: [] });
  }
  return [...found].map(([prompt, changed]) => {
    const promptAt = Date.parse(prompt.time ?? '');
    return {
      id: `past-${prompt.id}`, keys: [], promptId: prompt.id, promptAt: Number.isFinite(promptAt) ? promptAt : null, endedAt: 0, root,
      files: [...changed.values()].map((file) => ({ file, owner: 'command' as const })), truncated: false, past: true,
    };
  });
}

/** Records for the turns of this chat that were never compared, such as those from before this existed. */
export function usePastTurnFiles(thread: ThreadScope, items: TerminalChatItem[], cwd: string | null, { compared, ready }: { compared: TurnFilesRecord[]; ready: boolean }, enabled: boolean): TurnFilesRecord[] {
  const [past, setPast] = useThreadState<TurnFilesRecord[]>(thread, NONE);
  const asked = useThreadRef(thread, new Set<string>());
  useEffect(() => {
    if (!enabled || !ready || !cwd) return;
    const timer = setTimeout(() => {
      const turns: { prompt: TerminalChatItem; items: TerminalChatItem[] }[] = [];
      for (const item of items) {
        if (item.kind === 'user') turns.push({ prompt: item, items: [] });
        else turns[turns.length - 1]?.items.push(item);
      }
      const key = (prompt: TerminalChatItem) => `${prompt.id} ${prompt.time ?? ''}`;
      const last = (turn: { prompt: TerminalChatItem; items: TerminalChatItem[] }) => Date.parse(turn.items[turn.items.length - 1]?.time ?? turn.prompt.time ?? '');
      const open = turns.filter((turn) => !asked.current.has(key(turn.prompt)) && last(turn) < Date.now() - SETTLED_MS
        && !turn.items.some((item) => item.toolStatus === 'running') && !turnFilesFor(compared, turn.prompt));
      if (!open.length) return;
      for (const turn of open) asked.current.add(key(turn.prompt));
      void pastTurnFiles(open, cwd).then((found) => { if (found.length) setPast((all) => [...all, ...found]); })
        .catch(() => { /* The folder is gone, or the server is older: those turns show what the agent reported. */ });
    }, 600);
    return () => clearTimeout(timer);
  }, [thread, items, cwd, compared, ready, enabled]);
  return past;
}

/** The result for the turn that answered `prompt`. Ids change when a saved chat is read back; times do not. */
export function turnFilesFor(list: TurnFilesRecord[], prompt: TerminalChatItem | null | undefined): TurnFilesRecord | null {
  if (!prompt || !list.length) return null;
  const at = Date.parse(prompt.time ?? '');
  const same = list.filter((record) => record.promptId === prompt.id && (record.promptAt === null || !Number.isFinite(at) || Math.abs(record.promptAt - at) <= PROMPT_SLACK_MS));
  if (same.length) return same[same.length - 1];
  const gap = (record: TurnFilesRecord) => (record.promptAt === null ? Infinity : Math.abs(record.promptAt - at));
  const near = list.filter((record) => gap(record) <= PROMPT_SLACK_MS).sort((a, b) => gap(a) - gap(b));
  return near[0] ?? null;
}

export interface TurnCardFiles {
  files: FileRollup[];
  unclear: FileRollup[];
  truncated: boolean;
  /** The files by command come from the chat's commands, without their lines. */
  past: boolean;
  /** The recorded diff of a file the agent did not report. */
  extra: (path: string) => FileChange[];
}

/** The card's files: what the agent reported, then what the comparison added. */
export function turnCardFiles(cwd: string | null, reported: FileRollup[], record: TurnFilesRecord | null): TurnCardFiles {
  if (!record) return { files: reported, unclear: [], truncated: false, past: false, extra: () => [] };
  const known = new Set(reported.map((file) => pathKey(cwd ?? record.root, file.path)));
  const home = cwd !== null && pathKey(cwd, '.') === pathKey(record.root, '.');
  const changes = new Map<string, FileChange>();
  const files = [...reported];
  const unclear: FileRollup[] = [];
  for (const { file, owner } of record.files) {
    if (known.has(pathKey(record.root, file.path))) continue;
    const path = home ? file.path : `${record.root}/${file.path}`;
    changes.set(path, {
      path, kind: file.status === 'deleted' ? 'delete' : file.status === 'added' ? 'write' : 'edit',
      lines: file.lines, added: file.added, removed: file.removed,
    });
    (owner === 'command' ? files : unclear).push({
      path, added: file.added, removed: file.removed, created: file.status === 'added', deleted: file.status === 'deleted',
      ...(owner === 'command' ? { byCommand: true } : {}),
      ...(file.count ? { count: file.count } : {}),
    });
  }
  return { files, unclear, truncated: record.truncated, past: record.past === true && files.length > reported.length, extra: (path) => { const change = changes.get(path); return change ? [change] : []; } };
}
