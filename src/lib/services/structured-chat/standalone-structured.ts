/**
 * Standalone (outside-of-project) structured chat runtime.
 *
 * Uses negative virtual pane IDs backed by scratch workspaces created via
 * `chat_workspace_open` (`standalone-chat.ts`), so users can converse with any
 * structured agent, use `/` commands, `@` file mentions, and `/sidebar` side
 * chats without opening a project or spawning a PTY — and later promote any
 * standalone chat into a full Spacron project.
 */
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import type { StructuredAccess } from './codex-session';
import type { ChatMachine } from '$lib/services/chat-machine';
import { chatThreadState, getStandaloneChats } from '$lib/stores/chatThreads';
import { createProjectFolder, newFolderPromptOpen } from '$lib/stores/workspace';
import { chatAutoSettleEnabled, chatAutoSettleMs } from '$lib/stores/chatViewSettings';
import { readChatDraft } from './drafts';
import { classifyChatBucket } from '$lib/components/workspace/chatRecency';
import { projectListChat } from '$lib/stores/projectListChatOpen';
import { selectedStandaloneChatId, showProjectChat, showProjectListChat } from '$lib/stores/chatNavigation';
import { openStandaloneWorkspace, projectFromChat } from '$lib/services/standalone-chat';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import type { Project } from '$lib/types/workspace';
import { pickDefaultStructuredAgent } from './agent-catalog';
import { newChatSetup } from './last-used-setup';
import { commandForStructuredAgent, structuredChatHistory, type StructuredChatAgent } from './panes';
import { closeNoProjectTerminals, getAgentDisplayName } from '$lib/stores/terminal';
import { sendStructuredChat, structuredChatProvider } from './registry';
import {
  allocateVirtualStructuredPaneId,
  attachStandaloneRecordToPane,
  moveEmptyStructuredRecord,
  autoNameStructuredRecord,
  createProjectListChatRecord,
  createStandaloneStructuredRecord,
  setChatDeleting,
  deleteStandaloneStructuredRecord,
  detachStructuredPaneForRecord,
  findPaneForRecord,
  flushSessionStore,
  recordChatNotice,
  listProjectListChatRecords,
  listStandaloneStructuredRecords,
  migrateLegacyStandaloneRecords,
  recordItemsSnapshot,
  retargetStandaloneRecord,
  retargetStructuredPane,
  structuredSessions,
  isChatDeleting,
  switchStructuredAgent,
  updateStandaloneStructuredRecord,
  type StructuredSessionRecord,
} from './session-store';

const recordVirtualPanes = new Map<string, number>();
const recordStartups = new Map<string, Promise<number>>();

/** Stable negative virtual pane id for a standalone structured record. */
export function virtualPaneForStandaloneRecord(recordId: string): number {
  const bound = findPaneForRecord(recordId);
  if (bound !== null) {
    recordVirtualPanes.set(recordId, bound);
    return bound;
  }
  let virtualId = recordVirtualPanes.get(recordId);
  if (virtualId === undefined) {
    virtualId = allocateVirtualStructuredPaneId();
    recordVirtualPanes.set(recordId, virtualId);
  }
  return virtualId;
}

/** Reset virtual pane bindings (for tests). */
export function __resetStandaloneStructuredForTests(): void {
  recordVirtualPanes.clear();
  recordStartups.clear();
}

/** Run one-time migration of legacy standalone threads into structured records. */
export function migrateLegacyStandaloneChats(): number {
  const state = get(chatThreadState);
  const threads = getStandaloneChats(state);
  return migrateLegacyStandaloneRecords(threads, state.messagesByThread, pickDefaultStructuredAgent());
}

/** Ensure MCP configs and root are ready for a standalone chat folder (best-effort). */
async function syncStandaloneMcpWorkspace(rootPath: string): Promise<void> {
  try {
    const [{ ensureMcpConfigs, setMcpProjectRoot }, { getActiveTerminalProjectId }] = await Promise.all([
      import('$lib/stores/mcpBridge'),
      import('$lib/stores/terminal'),
    ]);
    if (!getActiveTerminalProjectId()) {
      await setMcpProjectRoot(rootPath);
    }
    await ensureMcpConfigs(rootPath);
  } catch {
    // Best-effort: never block standalone chat startup if MCP is unavailable.
  }
}

/** Lazily open/ensure the scratch workspace directory for a standalone chat (zero CLI spawn). */
export async function ensureStandaloneWorkspaceCwd(recordId: string, firstMessage?: string): Promise<string> {
  const record = get(structuredSessions)[recordId];
  if (!record) throw new Error('This standalone chat is no longer available.');
  // A project list chat already runs in its project folder (or worktree).
  if (record.listChat) return record.cwd;
  if (record.cwd && record.cwd !== '.' && record.standaloneWorkspaceId) {
    await openStandaloneWorkspace(record.standaloneWorkspaceId);
    void syncStandaloneMcpWorkspace(record.cwd);
    return record.cwd;
  }
  const workspaceId = record.standaloneWorkspaceId || record.id;
  // The folder is named after what the chat is about.
  const about = record.title?.trim() || firstMessage?.trim().split(/\r?\n/)[0] || 'Chat';
  const project = await openStandaloneWorkspace(workspaceId, about);
  updateStandaloneStructuredRecord(recordId, {
    cwd: project.root_path,
    standaloneWorkspaceId: workspaceId,
  });
  void syncStandaloneMcpWorkspace(project.root_path);
  return project.root_path;
}

/**
 * The folder a no-project terminal starts in: the chat's own, made now if the
 * chat has not started. Opening it also registers it with the backend, which
 * refuses shells outside the open folders (so home would leave a blank pane).
 */
export async function noProjectTerminalFolder(recordId: string | null): Promise<string> {
  if (recordId) return ensureStandaloneWorkspaceCwd(recordId);
  return (await openStandaloneWorkspace('no-project-terminal', 'Terminal')).root_path;
}

/** Hydrate journal items onto a virtual pane without starting its CLI yet. */
export async function hydrateStandaloneVirtualPane(recordId: string): Promise<number> {
  const paneId = virtualPaneForStandaloneRecord(recordId);
  const record = get(structuredSessions)[recordId];
  if (record?.view === 'terminal') return paneId;
  await attachStandaloneRecordToPane(paneId, recordId, { startProvider: false });
  return paneId;
}

/** Read a chat's messages before it is opened, so opening it shows them at once. */
export function prefetchStandaloneChat(recordId: string): void {
  const record = get(structuredSessions)[recordId];
  if (!record || record.view === 'terminal') return;
  if (get(structuredChatHistory)[virtualPaneForStandaloneRecord(recordId)]?.length) return;
  void hydrateStandaloneVirtualPane(recordId).catch(() => undefined);
}

/** Ensure the scratch workspace + structured provider process are running for a standalone chat. */
export async function ensureStandaloneRecordStarted(recordId: string, firstMessage?: string): Promise<number> {
  const record = get(structuredSessions)[recordId];
  if (record?.view === 'terminal') return virtualPaneForStandaloneRecord(recordId);
  for (;;) {
    const startup: Promise<number> = recordStartups.get(recordId)
      ?? trackStartup(recordId, startStandaloneRecord(recordId, firstMessage));
    // Another agent picked while this one was starting: wait for that one instead.
    const replaced = () => (recordStartups.get(recordId) ?? startup) !== startup;
    try {
      const paneId = await startup;
      if (!replaced()) return paneId;
    } catch (error) {
      if (!replaced()) throw error;
    }
  }
}

/** A prewarmed agent must finish binding before we close it and change folders. */
export async function selectDraftCheckout(recordId: string, cwd: string): Promise<void> {
  while (recordStartups.has(recordId)) await recordStartups.get(recordId)?.catch(() => {});
  if (!await moveEmptyStructuredRecord(recordId, cwd)) {
    throw new Error('Could not switch this chat to ' + cwd + '. No message was sent.');
  }
}

function trackStartup(recordId: string, work: Promise<number>): Promise<number> {
  const startup: Promise<number> = work.finally(() => {
    if (recordStartups.get(recordId) === startup) recordStartups.delete(recordId);
  });
  recordStartups.set(recordId, startup);
  return startup;
}

/**
 * Finish a pick in the background, after whatever is still starting. Only the
 * latest pick starts an agent, so clicking through several launches one.
 */
function startAfterCurrent(recordId: string, before: () => Promise<void> | void, start: () => Promise<number>): void {
  const previous = recordStartups.get(recordId);
  const isLatest = () => recordStartups.get(recordId) === startup;
  const startup: Promise<number> = trackStartup(recordId, (async () => {
    await previous?.catch(() => {});
    await before();
    return isLatest() ? start() : virtualPaneForStandaloneRecord(recordId);
  })());
  // A failed start is shown on the chat itself.
  startup.catch(() => {});
}

async function startStandaloneRecord(recordId: string, firstMessage?: string): Promise<number> {
  await ensureStandaloneWorkspaceCwd(recordId, firstMessage);
  const paneId = virtualPaneForStandaloneRecord(recordId);
  const ok = await attachStandaloneRecordToPane(paneId, recordId, { startProvider: true });
  if (!ok) {
    const record = get(structuredSessions)[recordId];
    const provider = record ? structuredChatProvider(record.provider) : null;
    const error = provider?.get(paneId)?.error;
    throw new Error(error || 'Failed to start agent for this chat.');
  }
  return paneId;
}

/** Wait for the selected agent and deliver the prompt. */
export async function sendStandaloneStructuredMessage(
  recordId: string,
  text: string,
  images: string[] = [],
): Promise<void> {
  const record = get(structuredSessions)[recordId];
  if (!record) throw new Error('This standalone chat is no longer available.');
  if (record.settledAt || record.snoozedUntil || record.lastCompletedAt) {
    updateStandaloneStructuredRecord(recordId, { settledAt: null, snoozedUntil: null, lastCompletedAt: null });
  }
  autoNameStructuredRecord(recordId, text);
  const paneId = await ensureStandaloneRecordStarted(recordId, text);
  const updated = get(structuredSessions)[recordId] ?? record;
  await sendStructuredChat(updated.provider, paneId, text, images);
}

/**
 * Switch agent/model/reasoning on a standalone chat. The pick shows at once and
 * the agent changes over in the background; a message sent meanwhile waits for it.
 */
export async function switchStandaloneStructuredAgent(
  recordId: string,
  targetAgent: StructuredChatAgent,
  options: { model?: string | null; effort?: string | null } = {},
): Promise<void> {
  const record = get(structuredSessions)[recordId];
  if (!record) return;
  const starting = recordStartups.has(recordId);
  const paneId = findPaneForRecord(recordId);
  const currentProvider = structuredChatProvider(record.provider);
  const live = paneId !== null ? currentProvider?.get(paneId) : null;
  const running = live?.status === 'ready' || live?.status === 'working';
  // A bound pane changing agent goes through the full switch even when its agent
  // failed, or the store would keep listening to the old one.
  if (paneId !== null && targetAgent !== record.provider) {
    if (live?.status === 'working' || !structuredChatProvider(targetAgent)) return;
    const closing = retargetStructuredPane(paneId, record, targetAgent, options, starting);
    startAfterCurrent(
      recordId,
      () => (starting ? currentProvider?.close(paneId).catch(() => {}) : closing),
      () => startStandaloneRecord(recordId),
    );
    return;
  }
  if (paneId !== null && running && !starting) {
    await switchStructuredAgent(paneId, targetAgent, options);
    return;
  }
  retargetStandaloneRecord(recordId, targetAgent, options);
  if (paneId !== null && starting) {
    // The agent coming up was started on the previous pick: move it over once it is ready.
    startAfterCurrent(recordId, () => {}, async () => {
      const pane = await startStandaloneRecord(recordId);
      const state = currentProvider?.get(pane);
      if (options.model && options.model !== state?.model) currentProvider?.setModel(pane, options.model);
      if (options.effort && options.effort !== state?.effort) currentProvider?.setEffort(pane, options.effort);
      updateStandaloneStructuredRecord(recordId, {
        ...(options.model ? { model: options.model } : {}),
        ...(options.effort ? { effort: options.effort } : {}),
      });
      return pane;
    });
    return;
  }
  void ensureStandaloneRecordStarted(recordId).catch(() => {});
}

/**
 * Pre-warm the active standalone chat (or a fresh draft if none exists) in the
 * background so its agent is already ready when the user sends their first prompt.
 */
export function prewarmStandaloneStructuredChat(): void {
  migrateLegacyStandaloneChats();
  const records = listStandaloneStructuredRecords(get(structuredSessions));
  const selectedId = get(selectedStandaloneChatId);
  const record = (selectedId ? records.find((entry) => entry.id === selectedId) : null)
    ?? records[0]
    ?? createDraftStandaloneStructuredChat();
  if (!record) return;
  if (selectedId !== record.id) selectedStandaloneChatId.set(record.id);
  void hydrateStandaloneVirtualPane(record.id);
  void ensureStandaloneRecordStarted(record.id).catch(() => {});
}

/**
 * Delete a standalone structured record and forget its virtual pane mapping.
 * It leaves the lists at once, so a chat opened in its place never shows beside it.
 */
export async function removeStandaloneStructuredChat(recordId: string): Promise<boolean> {
  setChatDeleting(recordId, true);
  let removed = false;
  try {
    await recordStartups.get(recordId)?.catch(() => {});
    recordVirtualPanes.delete(recordId);
    removed = await deleteStandaloneStructuredRecord(recordId);
  } finally {
    setChatDeleting(recordId, false);
  }
  if (removed) await closeNoProjectTerminals(recordId);
  return removed;
}

/** Synthesize a Markdown planning brief from normalized structured chat items. */
export function briefFromStructuredItems(title: string, items: readonly TerminalChatItem[]): string {
  const turns = items.filter(
    (item) => (item.kind === 'user' || item.kind === 'assistant') && item.text.trim().length > 0,
  );
  const objective = turns.find((item) => item.kind === 'user')?.text ?? '';
  const transcript = turns
    .map((item) => `### ${item.kind === 'user' ? 'User' : 'Assistant'}\n\n${item.text}`)
    .join('\n\n');
  return `# ${title}\n\nThis project started from a standalone multi-agent chat in Spacron. Use the discussion below as planning context when continuing implementation; follow the user's current instructions.\n\n## Initial idea\n\n${objective}\n\n## Conversation\n\n${transcript}\n`;
}

export function createDraftStandaloneStructuredChat(opts?: {
  provider?: StructuredChatAgent;
  model?: string | null;
  effort?: string | null;
  access?: StructuredAccess;
  fromPill?: boolean;
}): StructuredSessionRecord {
  // A caller that names an agent also decides its model: null is that agent's default.
  const setup = opts?.provider ? null : newChatSetup(null);
  return createStandaloneStructuredRecord({
    provider: opts?.provider ?? setup?.provider,
    model: opts?.model ?? setup?.model,
    effort: opts?.effort ?? setup?.effort,
    access: opts?.access,
    fromPill: opts?.fromPill,
  });
}

/**
 * A new chat in a project's chat list, set up like the last one used. It runs in `cwd`
 * (the project root) and starts its agent when it is opened.
 */
export function createProjectListChat(projectId: string, cwd: string): StructuredSessionRecord {
  return createProjectListChatRecord({ projectId, cwd, ...newChatSetup(projectId) });
}

/** Name for a worktree made for a new project chat, e.g. `chat-1210-104233`. */
export function chatWorktreeName(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `chat-${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

/**
 * Other list chats working in the same folder as this one right now. Two agents
 * editing one checkout can overwrite each other's changes.
 */
export function busyChatsInFolder(recordId: string, state = get(structuredSessions)): StructuredSessionRecord[] {
  const record = state[recordId];
  if (!record) return [];
  const folder = normalizeFolder(record.cwd);
  return Object.values(state).filter((other) =>
    other.id !== recordId
    && other.listChat === true
    && !other.archived
    && other.lifecycle === 'working'
    && findPaneForRecord(other.id) !== null
    && normalizeFolder(other.cwd) === folder);
}

function normalizeFolder(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

const pendingProjects = new Map<string, Project>();

/** Promote a standalone structured chat into a full Spacron project folder. */
export async function promoteStandaloneStructuredChatToProject(
  recordId: string,
  parentDir: string,
  name: string,
): Promise<Project> {
  const record = get(structuredSessions)[recordId];
  if (!record || !record.standalone) throw new Error('This chat is no longer available.');
  const paneId = findPaneForRecord(recordId);
  const activeProvider = structuredChatProvider(record.provider);
  const liveState = paneId !== null ? activeProvider?.get(paneId) : null;
  if (liveState?.status === 'working') {
    throw new Error('Wait for the response to finish before creating a project.');
  }

  await ensureStandaloneWorkspaceCwd(recordId);
  const current = get(structuredSessions)[recordId]!;
  const workspaceId = current.standaloneWorkspaceId || current.id;

  const project = pendingProjects.get(recordId) ?? await createProjectFolder(parentDir, name);
  pendingProjects.set(recordId, project);

  const files = await invoke<string[]>('chat_workspace_export', { workspaceId, projectId: project.id });
  let briefName = 'PROJECT_BRIEF.md';
  for (let suffix = 1; files.includes(briefName); suffix += 1) {
    briefName = `PROJECT_BRIEF_FROM_CHAT_${suffix}.md`;
  }
  const items = liveState?.items?.length ? liveState.items : recordItemsSnapshot(recordId);
  const title = current.title ?? name;
  const content = briefFromStructuredItems(title, items);
  const briefPath = `${project.root_path.replace(/[\\/]+$/, '')}/${briefName}`;
  const previous = await invoke<string>('fs_read_file', { path: briefPath }).catch(() => undefined);
  if (previous !== content) {
    await invoke('fs_write_file_checked', {
      path: briefPath,
      content,
      ...(previous !== undefined ? { expectedContent: previous } : {}),
    });
  }

  if (paneId !== null && activeProvider) {
    await activeProvider.close(paneId).catch(() => {});
  }
  recordVirtualPanes.delete(recordId);

  const hasConversation = items.some((item) => item.kind === 'user');
  updateStandaloneStructuredRecord(recordId, {
    standalone: false,
    listChat: true,
    projectId: project.id,
    cwd: project.root_path,
    standaloneWorkspaceId: undefined,
    nativeSessionId: null,
    forkSourceId: null,
    seedContext: hasConversation || current.seedContext === true,
    handoverFrom: hasConversation
      ? current.handoverFrom ?? { agent: agentName(current), cwd: current.cwd, interrupted: false, at: Date.now() }
      : null,
    lifecycle: 'detached',
  });
  flushSessionStore();
  // They sit in the chat's old folder, and the chat no longer shows them.
  await closeNoProjectTerminals(recordId);
  pendingProjects.delete(recordId);
  projectFromChat.set(null);
  showProjectChat();
  showProjectListChat(project.id, recordId);
  return project;
}

export function beginProjectFromStructuredChat(recordId: string): void {
  const record = get(structuredSessions)[recordId];
  if (!record || !record.standalone || record.lifecycle === 'working') return;
  projectFromChat.set(recordId);
  newFolderPromptOpen.set(true);
}

export type ListChatRowStatus =
  | { kind: 'needs-input' | 'working' | 'failed' | 'unread' }
  | { kind: 'waiting'; at: number };

/**
 * What a project chat row says about its chat, most urgent first: an approval
 * waiting, a turn running, a failed turn, a reply not seen yet, or a wait for
 * a usage limit to reset.
 */
export function listChatRowStatus(input: {
  lifecycle: StructuredSessionRecord['lifecycle'];
  bound: boolean;
  phase?: string | null;
  unread?: boolean;
  /** Its last turn ended on a question that is still open, also after a restart. */
  awaitingAnswer?: boolean;
  continueAt?: number | null;
}): ListChatRowStatus | null {
  if (input.bound && input.phase === 'blocked') return { kind: 'needs-input' };
  // A stored lifecycle can outlive the app; only a live agent is working.
  if (input.bound && (input.phase === 'working' || input.lifecycle === 'working')) return { kind: 'working' };
  if (input.lifecycle === 'failed' || (input.bound && input.phase === 'failed')) return { kind: 'failed' };
  if (input.awaitingAnswer) return { kind: 'needs-input' };
  if (input.continueAt) return { kind: 'waiting', at: input.continueAt };
  if (input.unread) return { kind: 'unread' };
  return null;
}

/**
 * Move a standalone or project list chat. It works in the destination folder
 * from then on. The agent there starts fresh and gets the conversation so far
 * with the next message (the same handover as an agent switch).
 *
 * A standalone chat's own files stay in its chat folder; nothing is copied into
 * the project. Returns an error to show, or null once moved.
 */
export async function moveChatToProject(
  recordId: string,
  project: Pick<Project, 'id' | 'name' | 'root_path'>,
  /** Set when the folder is on another computer: which one, the agent account there, and how the chat says so. */
  to?: { machine: ChatMachine; accountId: string | null; accountLabel: string | null; notice: string },
): Promise<string | null> {
  await recordStartups.get(recordId)?.catch(() => {});
  const record = get(structuredSessions)[recordId];
  if (!record || record.side || record.arenaMetrics || (!record.standalone && !record.listChat)) {
    return 'Only standalone or project chats can move into a project.';
  }
  if (record.listChat && record.projectId === project.id) return 'This chat is already in that project.';
  const paneId = findPaneForRecord(recordId);
  const provider = structuredChatProvider(record.provider);
  const live = paneId !== null ? provider?.get(paneId) ?? null : null;
  if (live?.status === 'working' || live?.approvals.length) return 'Wait for the response to finish before moving the chat.';
  const items = live?.items.length ? live.items : recordItemsSnapshot(recordId);
  // The agent ran in the old folder: close it, so the next message starts one in the new folder.
  if (record.view === 'terminal') {
    await import('./terminal-threads').then((mod) => mod.stopTerminalThread(recordId)).catch(() => {});
  }
  if (paneId !== null && provider) await provider.close(paneId).catch(() => {});
  recordVirtualPanes.delete(recordId);
  const hasConversation = items.some((item) => item.kind === 'user');
  updateStandaloneStructuredRecord(recordId, {
    standalone: false,
    listChat: true,
    projectId: project.id,
    cwd: project.root_path,
    standaloneWorkspaceId: undefined,
    nativeSessionId: null,
    forkSourceId: null,
    seedContext: hasConversation || record.seedContext === true,
    // The agent restarts in the new folder: it gets the brief, with where the work was.
    handoverFrom: hasConversation
      ? record.handoverFrom ?? { agent: agentName(record), cwd: record.cwd, interrupted: false, at: Date.now() }
      : null,
    lifecycle: 'detached',
    ...(to ? { machine: to.machine, accountId: to.accountId, accountLabel: to.accountLabel } : {}),
  });
  recordChatNotice(recordId, `${to?.notice ?? `Moved to ${project.name}`}${hasConversation ? ' · context handed over' : ''}`);
  flushSessionStore();
  return null;
}

export interface ListChatMatch {
  record: StructuredSessionRecord;
  /** The matching text around the query, or null when only the title matched. */
  snippet: string | null;
}

/** A project's list chats whose title or messages contain the query (case ignored). */
export function searchProjectListChats(
  projectId: string,
  query: string,
  state = get(structuredSessions),
  itemsFor: (recordId: string) => readonly TerminalChatItem[] = recordItemsSnapshot,
): ListChatMatch[] {
  return searchListChats(listProjectListChatRecords(projectId, state), query, itemsFor);
}

export function searchListChats(
  records: StructuredSessionRecord[],
  query: string,
  itemsFor: (recordId: string) => readonly TerminalChatItem[] = recordItemsSnapshot,
): ListChatMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: ListChatMatch[] = [];
  for (const record of records) {
    const titleHit = (record.title ?? '').toLowerCase().includes(needle);
    let snippet: string | null = null;
    for (const item of itemsFor(record.id)) {
      if (item.kind !== 'user' && item.kind !== 'assistant') continue;
      const text = item.text.replace(/\s+/g, ' ');
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const start = Math.max(0, at - 30);
      const end = Math.min(text.length, at + needle.length + 50);
      snippet = `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
      break;
    }
    if (titleHit || snippet) matches.push({ record, snippet });
  }
  return matches;
}

function agentName(record: StructuredSessionRecord): string {
  return getAgentDisplayName(record.preset ?? commandForStructuredAgent(record.provider))
    ?? structuredChatProvider(record.provider)?.label
    ?? record.provider;
}

/** Nothing was ever sent, named or pinned in this chat. */
function isUntouchedChat(record: StructuredSessionRecord): boolean {
  return record.view !== 'terminal'
    && record.titleAuto === true && !record.title && !record.pinned && record.lifecycle !== 'working'
    && !recordItemsSnapshot(record.id).some((item) => item.kind === 'user');
}

/** Text or files are waiting in this chat's message box. */
function hasUnsentDraft(recordId: string): boolean {
  return readChatDraft(recordId) !== null;
}

/**
 * Put away: settled or snoozed by the user, or settled on its own after sitting
 * idle, as the sidebar shows it. The app never opens one of these by itself.
 */
function isPutAway(record: StructuredSessionRecord): boolean {
  if (record.settledAt) return true;
  const statusKind = record.lifecycle === 'working' ? 'working' : record.awaitingAnswer ? 'needs-input' : record.lastCompletedAt ? 'unread' : null;
  const bucket = classifyChatBucket(
    { record, active: false, statusKind }, Date.now(), false,
    get(chatAutoSettleEnabled) ? get(chatAutoSettleMs) : null,
  );
  return bucket === 'settled' || bucket === 'snoozed';
}

/**
 * Stop the agents of project chats that were opened but never used, so opening
 * projects does not leave one running per blank chat. The chats stay in the
 * list, and an agent starts again when its chat is shown.
 */
export async function restUntouchedProjectChats(): Promise<void> {
  const resting = (id: string) => {
    const record = get(structuredSessions)[id];
    const paneId = findPaneForRecord(id);
    if (!record?.listChat || record.arenaMetrics || paneId === null || get(projectListChat)?.recordId === id) return false;
    // The record trails its agent by a moment, so a prompt sent just now shows here first.
    const live = structuredChatProvider(record.provider)?.get(paneId);
    return live?.status !== 'working' && !live?.items.some((item) => item.kind === 'user') && isUntouchedChat(record);
  };
  for (const id of Object.keys(get(structuredSessions)).filter(resting)) {
    await recordStartups.get(id)?.catch(() => {});
    // It may have been shown or used while its agent was starting.
    if (resting(id)) await detachStructuredPaneForRecord(id);
  }
}

/**
 * A blank chat for a project: an untouched one already in the project folder,
 * else a new one there. One with an unsent message in it is not blank.
 */
export function emptyOrNewProjectListChat(projectId: string, cwd: string, state = get(structuredSessions)): StructuredSessionRecord {
  const folder = normalizeFolder(cwd);
  const untouched = listProjectListChatRecords(projectId, state).find((record) =>
    normalizeFolder(record.cwd) === folder && !isPutAway(record) && isUntouchedChat(record)
    && !hasUnsentDraft(record.id));
  return untouched ?? createProjectListChat(projectId, cwd);
}

/**
 * The chat a project comes back to: the top one as the sidebar lists them (chats
 * in the project folder come before worktree chats), or null when every chat is
 * settled or snoozed, or it has none.
 */
export function topProjectListChat(projectId: string, rootPath: string, state = get(structuredSessions)): StructuredSessionRecord | null {
  const folder = normalizeFolder(rootPath);
  const chats = listProjectListChatRecords(projectId, state).filter((record) => !isPutAway(record));
  return chats.find((record) => normalizeFolder(record.cwd) === folder) ?? chats[0] ?? null;
}
