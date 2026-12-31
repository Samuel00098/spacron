/**
 * Subagent management backed by the native Spacron MCP server and terminal sessions.
 *
 * Instead of relying on skill files or non-uniform provider-internal subagents,
 * this wires structured chat directly to Spacron's MCP server:
 * - Spawns child agents in isolated git worktrees via `spawnAgentPreset`.
 * - Registers them in the Spacron MCP registry via `registerAgent`.
 * - Delivers tasks and follow-up prompts via `sendOrchestratorFollowUpWhenReady`.
 * - Enables live pane opening on stage via `requestRoomControl('focus', 'agent:<id>')`.
 * - Enables child process teardown via `killSession`.
 *
 * A child belongs to the parent's *structured session record* (`ss_…`), not to
 * whichever project happens to be active: the project and cwd come from that
 * record, so switching projects while a chat is open cannot file a child under
 * the wrong one. The record also owns the children's state (status, reports,
 * answers, exit reason and a short timeline), so the panel comes back after a
 * reload; `restoreMcpSubagents` rebuilds it and marks a child whose session is
 * gone as `lost` rather than pretending it finished.
 *
 * Only a `done` report completes a child. A process that goes away without one
 * ends as `exited`, with its exit code, so a guess never reads as a result.
 * The final report stays on the parent's card (and in its record); it is not
 * injected into the parent agent's own conversation.
 */

import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import {
  createTerminalSession,
  getActiveTerminalProjectId,
  getAgentDisplayName,
  killSession,
  sessions,
  setSessionWorktree,
  spawnAgentPreset,
  updateSessionTitle,
} from '$lib/stores/terminal';
import { registerAgent, unregisterAgent } from '$lib/stores/mcpBridge';
import { createTaskWorktree, type WorktreeInfo } from '$lib/services/orchestrator/worktree-manager';
import {
  applyOrchestratorAgentName,
  sendOrchestratorFollowUpWhenReady,
} from '$lib/services/orchestrator/terminal-lease';
import { ensureOrchestratorBrief } from '$lib/services/orchestrator/orchestrator-brief';
import { layoutSnapshot, requestRoomControl } from '$lib/stores/layoutControl';
import {
  markStructuredChatPane,
  structuredChatAgentFor,
  structuredChatPanes,
  type StructuredChatAgent,
} from './panes';
import { structuredAccessFor } from './defaults';
import type { StructuredSubagentLogEntry, StructuredSubagentSession } from './provider';
import { recordForPane, structuredSessions } from './session-store';
import { addSideChat, removeSideChat, showSideChat } from './side-chats';
import { autoCloseCompletedSubagents, subagentOpenIn } from './subagent-pane-policy';
import { deriveSubagentTitle } from './subagent-title';

export { deriveSubagentTitle };

// Map: parentSessionId (pane id) -> StructuredSubagentSession[]
const subagentStore = new Map<number, StructuredSubagentSession[]>();
// Lightweight parent pointer for children whose parent is a plain terminal
// agent (not tracked in `subagentStore`), so their Back button still works.
const parentLinks = new Map<number, number>();
const listeners = new Map<number, Set<() => void>>();
const observedStatus = new Map<string, StructuredSubagentSession['status']>();
const closingPanes = new Map<string, Promise<void>>();
const globalListeners = new Set<() => void>();
const childWatchers = new Map<number, () => void>();


/** Timeline entries kept per child; older ones are dropped. */
const MAX_LOG_ENTRIES = 30;
/** Children kept on one record; a long chat does not grow its record forever. */
export const MAX_CHILDREN_PER_RECORD = 20;

export function clearMcpSubagents(): void {
  for (const unsub of childWatchers.values()) {
    try { unsub(); } catch { /* ignore */ }
  }
  childWatchers.clear();
  subagentStore.clear();
  observedStatus.clear();
  closingPanes.clear();
  parentLinks.clear();
  listeners.clear();
  globalListeners.clear();
}

function notify(parentSessionId: number): void {
  for (const child of listMcpSubagents(parentSessionId)) {
    const previous = observedStatus.get(child.id);
    observedStatus.set(child.id, child.status);
    if (previous && previous !== 'completed' && child.status === 'completed' && get(autoCloseCompletedSubagents)) {
      queueMicrotask(() => {
        if (findSubagentById(child.id)?.subagent !== child || child.status !== 'completed') return;
        void closeMcpSubagentPane(child.id).catch((error) => {
          console.warn('[mcp-subagents] Could not close the completed pane:', error);
        });
      });
    }
  }
  const set = listeners.get(parentSessionId);
  if (set) {
    for (const listener of set) {
      try {
        listener();
      } catch (e) {
        console.error('[mcp-subagents] Listener error:', e);
      }
    }
  }
  for (const listener of globalListeners) {
    try {
      listener();
    } catch (e) {
      console.error('[mcp-subagents] Global listener error:', e);
    }
  }
}

export function subscribeAllMcpSubagents(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/** True when `childSessionId` is already tracked as a child of one of `visibleParentIds`. */
export function isTrackedChildOfAny(childSessionId: number, visibleParentIds: ReadonlySet<number>): boolean {
  const found = findSubagentByChildSessionId(childSessionId);
  return found !== null && visibleParentIds.has(found.parentSessionId);
}

export function subscribeMcpSubagents(parentSessionId: number, listener: () => void): () => void {
  let set = listeners.get(parentSessionId);
  if (!set) {
    set = new Set();
    listeners.set(parentSessionId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      listeners.delete(parentSessionId);
    }
  };
}

export function listMcpSubagents(parentSessionId: number): StructuredSubagentSession[] {
  return subagentStore.get(parentSessionId)?.slice() ?? [];
}

export function findSubagentById(subagentId: string): { subagent: StructuredSubagentSession; parentSessionId: number } | null {
  for (const [parentSessionId, list] of subagentStore.entries()) {
    const sub = list.find((s) => s.id === subagentId);
    if (sub) return { subagent: sub, parentSessionId };
  }
  return null;
}

export function findSubagentByChildSessionId(childSessionId: number): { subagent: StructuredSubagentSession; parentSessionId: number } | null {
  for (const [parentSessionId, list] of subagentStore.entries()) {
    const sub = list.find((s) => s.childSessionId === childSessionId);
    if (sub) return { subagent: sub, parentSessionId };
  }
  return null;
}

function childIsActive(status: StructuredSubagentSession['status']): boolean {
  return status === 'starting' || status === 'running' || status === 'needs-input';
}

/** Close an ended child's pane while keeping its result in the parent panel. */
export function closeMcpSubagentPane(subagentId: string): Promise<void> {
  const existing = closingPanes.get(subagentId);
  if (existing) return existing;
  const found = findSubagentById(subagentId);
  if (!found || childIsActive(found.subagent.status)) {
    return Promise.resolve();
  }
  const { subagent, parentSessionId } = found;
  const paneId = subagent.childSessionId;
  if (paneId == null) return Promise.resolve();
  const closing = Promise.resolve().then(async () => {
    if (findSubagentById(subagentId)?.subagent !== subagent || childIsActive(subagent.status)) return;
    subagent.childSessionId = undefined;
    try {
      if (subagent.view === 'chat') {
        const { structuredChatPanes } = await import('./panes');
        const agent = get(structuredChatPanes)[paneId];
        if (agent) {
          const { closeStructuredChat } = await import('./registry');
          await closeStructuredChat(agent, paneId);
        }
      }
      await killSession(paneId);
      if (subagent.view === 'chat') {
        const { forgetStructuredChatPane } = await import('./panes');
        forgetStructuredChatPane(paneId);
      }
    } catch (error) {
      subagent.childSessionId = paneId;
      throw error;
    }
    await persistChildren(parentSessionId);
    notify(parentSessionId);
  });
  closingPanes.set(subagentId, closing);
  return closing.finally(() => {
    if (closingPanes.get(subagentId) === closing) closingPanes.delete(subagentId);
  });
}

/** Remove the child card and end any live pane, leaving the spawn receipt. */
export async function removeMcpSubagent(subagentId: string): Promise<void> {
  const found = findSubagentById(subagentId);
  if (!found) return;
  const { subagent, parentSessionId } = found;
  await persistChildren(parentSessionId);
  if (findSubagentById(subagentId)?.subagent !== subagent) return;
  if (childIsActive(subagent.status)) await cancelMcpSubagent(subagentId);
  else await closeMcpSubagentPane(subagentId);
  const children = subagentStore.get(parentSessionId) ?? [];
  if (!children.includes(subagent)) return;
  subagentStore.set(parentSessionId, children.filter((child) => child !== subagent));
  observedStatus.delete(subagentId);
  notify(parentSessionId);
  await persistChildren(parentSessionId, subagent.parentRecordId);
}

// ---------------------------------------------------------------------------
// Timeline, durable state and the parent's own context
// ---------------------------------------------------------------------------

function addLog(subagent: StructuredSubagentSession, kind: string, text?: string): void {
  const entry: StructuredSubagentLogEntry = { at: Date.now(), kind, ...(text ? { text } : {}) };
  subagent.log = [...(subagent.log ?? []), entry].slice(-MAX_LOG_ENTRIES);
}

/**
 * Write the children onto their parent's structured session record. The record
 * is what survives a reload (and is pruned with the other records), so a
 * second storage key would only drift from it.
 */
async function persistChildren(parentSessionId: number, knownRecordId?: string | null): Promise<void> {
  const list = subagentStore.get(parentSessionId);
  const recordId = knownRecordId ?? list?.[0]?.parentRecordId;
  if (!recordId) return;
  try {
    const { recordSubagentSnapshot } = await import('./session-store');
    const current = subagentStore.get(parentSessionId);
    if (!current || current.some((child) => child.parentRecordId !== recordId)) return;
    recordSubagentSnapshot(recordId, current.slice(-MAX_CHILDREN_PER_RECORD));
  } catch (error) {
    console.warn('[mcp-subagents] Could not persist subagent state:', error);
  }
}

/**
 * The parent chat's own project and folder, read from its persisted record.
 * The active project is only a fallback for a pane that has no record yet
 * (e.g. a chat that is still starting).
 *
 * Imported lazily: `session-store` imports the provider registry, which imports
 * this module, so a static import would close that cycle.
 */
async function resolveParentSession(parentSessionId: number): Promise<{ recordId: string | null; projectId: string | null; cwd: string | null }> {
  try {
    const { recordForPane } = await import('./session-store');
    const record = recordForPane(parentSessionId);
    if (record) return { recordId: record.id, projectId: record.projectId, cwd: record.cwd };
  } catch (error) {
    console.warn('[mcp-subagents] Could not read the parent session record:', error);
  }
  return { recordId: null, projectId: getActiveTerminalProjectId(), cwd: null };
}

/**
 * Strip the report-path boilerplate appended by Rust `delegate_task` so the
 * sub-agent card shows the user's real task rather than internal path rules.
 */
export function cleanSubagentAssignment(prompt: string): string {
  const idx = prompt.indexOf('\n\nCommit your work on your branch as you go.');
  const idxMain = prompt.indexOf('\n\nYou are working in the project\'s main checkout, shared with the user and other agents.');
  const cut = [idx, idxMain].filter((n) => n >= 0).sort((a, b) => a - b)[0];
  return (cut !== undefined ? prompt.slice(0, cut) : prompt).trim();
}

/** Best-effort write/clear of `.spacron/reports/<name>.md` so Rust `delegate_task` / `check_task` sees structured-chat completion immediately. */
async function writeWorkerReport(name: string | undefined, kind: 'done' | 'blocked' | 'clear_blocked', content: string): Promise<void> {
  const trimmed = name?.trim();
  if (!trimmed) return;
  try {
    await invoke('mcp_write_worker_report', { name: trimmed, kind, content });
  } catch {
    // Non-Tauri test environment or no project root set.
  }
}

/** True when `items` contains a non-empty assistant reply after the latest user turn. */
function latestReplyAfterUser(items: readonly { kind: string; text: string }[]): string | null {
  let lastUserIdx = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i].kind === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const start = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const replyParts: string[] = [];
  for (let i = start; i < items.length; i += 1) {
    if (items[i].kind === 'assistant' && items[i].text.trim()) {
      replyParts.push(items[i].text.trim());
    }
  }
  return replyParts.length ? replyParts.join('\n\n') : null;
}

/**
 * Subscribe to a structured-chat child's live provider state so the parent
 * chat's sub-agent card stays up to date (streaming output, needs-input
 * approvals, completed final reply, and errors) AND reports back to Rust
 * `delegate_task` / `check_task` when done.
 */
async function watchStructuredChild(
  parentSessionId: number,
  childSessionId: number,
  agent: StructuredChatAgent,
): Promise<void> {
  if (childWatchers.has(childSessionId)) return;
  try {
    const { getStructuredChat, subscribeStructuredChat } = await import('./registry');
    let sawWorking = false;
    const sync = () => {
      const found = findSubagentByChildSessionId(childSessionId);
      if (!found) {
        childWatchers.get(childSessionId)?.();
        childWatchers.delete(childSessionId);
        return;
      }
      const { subagent } = found;
      if (subagent.status === 'cancelled') return;
      const state = getStructuredChat(agent, childSessionId);
      if (!state) return;

      let changed = false;
      const fullReply = latestReplyAfterUser(state.items);
      const lastTool = [...state.items].reverse().find((item) => item.kind === 'tool');
      const snippet = fullReply
        || (lastTool?.toolName ? `Running ${lastTool.toolName}…` : undefined);

      if (snippet) {
        const preview = snippet.length > 600 ? `${snippet.slice(0, 600)}…` : snippet;
        if (preview !== subagent.output) {
          subagent.output = preview;
          changed = true;
        }
      }

      if (state.approvals.length > 0) {
        const question = state.approvals[0].title || 'The child agent needs your input.';
        if (subagent.status !== 'needs-input' || subagent.question !== question) {
          subagent.status = 'needs-input';
          subagent.question = question;
          addLog(subagent, 'needs-input', question);
          void writeWorkerReport(subagent.name, 'blocked', question);
          changed = true;
        }
      } else if (state.status === 'working') {
        sawWorking = true;
        if (subagent.status !== 'running') {
          subagent.status = 'running';
          subagent.question = undefined;
          changed = true;
        }
      } else if (state.status === 'failed') {
        const errText = state.error || 'The child chat stopped with an error.';
        if (subagent.status !== 'failed') {
          subagent.status = 'failed';
          subagent.output = errText;
          subagent.completedAt = Date.now();
          addLog(subagent, 'failed', errText);
          void writeWorkerReport(subagent.name, 'blocked', `Failed: ${errText}`);
          changed = true;
        }
      } else if (state.status === 'ready' && (sawWorking || Boolean(fullReply)) && subagent.status === 'running') {
        const finalReport = fullReply || 'Completed the delegated task.';
        subagent.status = 'completed';
        subagent.completedAt = Date.now();
        subagent.question = undefined;
        subagent.exit = undefined;
        addLog(subagent, 'completed', finalReport.slice(0, 180));
        // Signal Rust `await_worker_report` / `check_task` immediately, and
        // notify the parent structured chat if it is already idle.
        void writeWorkerReport(subagent.name, 'done', finalReport);
        changed = true;
      }

      if (changed) {
        void persistChildren(parentSessionId);
        notify(parentSessionId);
      }
    };

    const unsub = subscribeStructuredChat(agent, sync);
    childWatchers.set(childSessionId, unsub);
    sync();
  } catch (err) {
    console.warn('[mcp-subagents] Could not watch structured child chat:', err);
  }
}

/**
 * Deliver a prompt to a structured chat once its provider is ready.
 */
async function sendPromptToStructuredChild(
  agent: StructuredChatAgent,
  childSessionId: number,
  prompt: string,
): Promise<boolean> {
  const { getStructuredChat, sendStructuredChat, subscribeStructuredChat } = await import('./registry');
  const trimmed = prompt.trim();
  if (!trimmed) return true;
  if (getStructuredChat(agent, childSessionId)?.status === 'ready') {
    await sendStructuredChat(agent, childSessionId, trimmed);
    return true;
  }
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub();
      resolve(ok);
    };
    const unsub = subscribeStructuredChat(agent, () => {
      const current = getStructuredChat(agent, childSessionId);
      if (current?.status === 'ready') {
        void sendStructuredChat(agent, childSessionId, trimmed)
          .then(() => finish(true))
          .catch(() => finish(false));
      } else if (current?.status === 'failed' || current?.status === 'closed' || !current) {
        finish(false);
      }
    });
    const timer = setTimeout(() => finish(false), 30_000);
  });
}

/**
 * Launch a child agent as a real structured chat pane (when the target preset
 * supports structured chat), writing rules files, naming it, registering it
 * with the Spacron MCP server, and sending the delegated prompt.
 */
/** Sync a user-edited or auto-generated title back onto the tracked subagent. */
export function syncSubagentTitle(childSessionId: number, title: string): void {
  const clean = title.trim().slice(0, 120);
  if (!clean) return;
  const hit = findSubagentByChildSessionId(childSessionId);
  if (!hit || hit.subagent.title === clean) return;
  hit.subagent.title = clean;
  void persistChildren(hit.parentSessionId);
  notify(hit.parentSessionId);
}

async function upgradeSubagentTitleInBackground(opts: {
  parentSessionId: number;
  subagentId: string;
  childSessionId: number;
  preset: string;
  cwd?: string;
  assignment: string;
  placeholder: string;
}): Promise<void> {
  const sample = cleanSubagentAssignment(opts.assignment);
  if (!sample || sample.length < 16) return;
  try {
    const mod = await import('./session-store');
    if (typeof mod.generateStructuredChatTitle !== 'function') return;
    const generated = (await mod.generateStructuredChatTitle({
      preset: opts.preset,
      cwd: opts.cwd ?? null,
      text: sample,
    })).trim();
    if (!generated || generated === opts.placeholder) return;
    const hit = findSubagentById(opts.subagentId);
    // Respect manual user renames made while the title request was in flight.
    if (!hit || hit.subagent.title !== opts.placeholder) return;
    hit.subagent.title = generated;
    updateSessionTitle(opts.childSessionId, generated);
    try {
      mod.renameStructuredSession?.(opts.childSessionId, generated);
    } catch {
      // Session store may be mocked in tests.
    }
    void persistChildren(opts.parentSessionId);
    notify(opts.parentSessionId);
  } catch {
    // Keep the immediate derived title.
  }
}

export async function launchStructuredChildChat(opts: {
  preset: string;
  cwd: string | undefined;
  projectId: string | null;
  name: string;
  title?: string;
  prompt?: string;
  worktree?: WorktreeInfo | null;
  /** Runs after the child chat is started and registered, BEFORE the prompt is sent, so sub-agent watchers never miss a fast turn. */
  onBeforePrompt?: (childSessionId: number, structuredAgent: StructuredChatAgent) => Promise<void> | void;
}): Promise<{ childSessionId: number; structuredAgent: StructuredChatAgent } | null> {
  const structuredAgent = structuredChatAgentFor(opts.preset);
  if (!structuredAgent || typeof createTerminalSession !== 'function') return null;

  const { startStructuredChat, structuredChatProvider } = await import('./registry');
  if (!structuredChatProvider(structuredAgent)) return null;

  const isDev = (() => {
    try { return get(layoutSnapshot).ambient === 'development'; } catch { return false; }
  })();

  const childSessionId = await createTerminalSession(opts.cwd, undefined, opts.projectId ?? undefined, {
    assignPane: false,
    agentPreset: opts.preset,
    threadHosted: true,
    isDev,
  });
  if (childSessionId == null) return null;

  if (opts.worktree) {
    setSessionWorktree(childSessionId, opts.worktree);
  }

  const displayAgent = getAgentDisplayName(opts.preset) || opts.preset;
  const initialTitle = opts.title?.trim() || deriveSubagentTitle(opts.prompt ?? '', displayAgent) || displayAgent;

  try {
    const { markSubagentRecord } = await import('./session-store');
    markSubagentRecord?.(childSessionId);
  } catch {
    // Session store may be mocked in tests.
  }

  markStructuredChatPane(childSessionId, structuredAgent, opts.preset, 'chat');
  applyOrchestratorAgentName(childSessionId, opts.name);
  updateSessionTitle(childSessionId, initialTitle);

  if (opts.cwd) {
    try {
      await ensureOrchestratorBrief(opts.cwd);
    } catch (err) {
      console.warn('[mcp-subagents] Failed to ensure child orchestrator brief:', err);
    }
  }

  await startStructuredChat(structuredAgent, childSessionId, opts.cwd ?? '.', {
    access: structuredAccessFor(opts.preset),
  });

  try {
    const { renameStructuredSession } = await import('./session-store');
    renameStructuredSession(childSessionId, initialTitle);
  } catch {
    // Session store may be mocked in tests.
  }

  try {
    await registerAgent(childSessionId, opts.name, opts.preset, opts.name, opts.worktree?.branch);
  } catch (err) {
    console.warn('[mcp-subagents] Failed to register structured child in MCP server:', err);
  }

  await opts.onBeforePrompt?.(childSessionId, structuredAgent);

  if (opts.prompt?.trim()) {
    void sendPromptToStructuredChild(structuredAgent, childSessionId, opts.prompt).catch((err) => {
      console.warn('[mcp-subagents] Failed to deliver task prompt to structured child:', err);
    });
  }

  return { childSessionId, structuredAgent };
}

/**
 * Attach an already-launched child agent (structured chat or terminal) to a
 * parent structured chat so its card renders inside the parent chat and its
 * indented child row appears under the parent in the sidebar.
 */
export async function attachMcpSubagent(
  parentSessionId: number,
  child: {
    childSessionId: number;
    preset: string;
    name?: string;
    title?: string;
    assignment: string;
    branch?: string;
    cwd?: string;
    view: 'chat' | 'terminal';
    structuredAgent?: StructuredChatAgent | null;
  },
): Promise<StructuredSubagentSession> {
  const parent = await resolveParentSession(parentSessionId);
  const subagentId = `mcp_sub_${Date.now()}_${child.childSessionId}`;
  const cleanedAssignment = cleanSubagentAssignment(child.assignment) || child.assignment.trim() || 'Delegated task';
  const displayAgent = getAgentDisplayName(child.preset) || child.preset;
  const explicitTitle = child.title?.trim() || '';
  const initialTitle = explicitTitle || deriveSubagentTitle(cleanedAssignment, displayAgent) || displayAgent;
  const subagent: StructuredSubagentSession = {
    id: subagentId,
    parentSessionId,
    parentRecordId: parent.recordId,
    origin: 'spacron',
    childSessionId: child.childSessionId,
    childRecordId: recordForPane(child.childSessionId)?.id,
    agent: child.preset,
    name: child.name,
    title: initialTitle,
    view: child.view,
    assignment: cleanedAssignment,
    status: 'running',
    startedAt: Date.now(),
    branch: child.branch,
  };
  addLog(
    subagent,
    'spawn',
    child.branch
      ? `Started ${child.view === 'chat' ? 'structured chat' : 'terminal'} in ${child.cwd ?? 'worktree'} on ${child.branch}.`
      : `Started ${child.view === 'chat' ? 'structured chat' : 'terminal'} in ${child.cwd ?? "the chat's folder"}.`,
  );

  const existing = subagentStore.get(parentSessionId) ?? [];
  subagentStore.set(parentSessionId, [...existing, subagent]);
  watchSessions();
  if (child.view === 'chat' && child.structuredAgent) {
    void watchStructuredChild(parentSessionId, child.childSessionId, child.structuredAgent);
  }
  void persistChildren(parentSessionId);
  notify(parentSessionId);

  if (!explicitTitle) {
    void upgradeSubagentTitleInBackground({
      parentSessionId,
      subagentId,
      childSessionId: child.childSessionId,
      preset: child.preset,
      cwd: child.cwd,
      assignment: cleanedAssignment,
      placeholder: initialTitle,
    });
  }

  return subagent;
}

/**
 * Spawn a new child subagent using the Spacron MCP server.
 * Runs in the main checkout by default; only creates an isolated git worktree
 * when `options.workspace === 'new_worktree'` is explicitly requested.
 * Launches as a structured chat whenever the target agent supports it, falling
 * back to a terminal pane for CLI-only agents.
 */
export async function spawnMcpSubagent(
  parentSessionId: number,
  assignment: string,
  options?: { preset?: string; model?: string; name?: string; title?: string; workspace?: 'main' | 'new_worktree' },
): Promise<StructuredSubagentSession> {
  const preset = options?.preset?.trim() || 'claude';
  const parent = await resolveParentSession(parentSessionId);
  const projectId = parent.projectId;

  let worktree: WorktreeInfo | null = null;
  if (projectId && options?.workspace === 'new_worktree') {
    try {
      worktree = await createTaskWorktree({
        projectId,
        taskId: `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label: preset,
      });
    } catch (err) {
      console.warn('[mcp-subagents] Could not create worktree branch, falling back to main cwd:', err);
    }
  }

  const childCwd = worktree?.path ?? parent.cwd ?? undefined;
  const chosenName = options?.name?.trim() || getAgentDisplayName(preset) || preset;
  const explicitTitle = options?.title?.trim() || undefined;

  // Prefer a structured chat child when the target preset supports it and
  // structured chat hosting is available.
  let attached: StructuredSubagentSession | null = null;
  const structuredLaunch = await launchStructuredChildChat({
    preset,
    cwd: childCwd,
    projectId,
    name: chosenName,
    title: explicitTitle,
    prompt: assignment,
    worktree,
    onBeforePrompt: async (childSessionId, structuredAgent) => {
      attached = await attachMcpSubagent(parentSessionId, {
        childSessionId,
        preset,
        name: chosenName,
        title: explicitTitle,
        assignment,
        branch: worktree?.branch,
        cwd: childCwd,
        view: 'chat',
        structuredAgent,
      });
    },
  }).catch(() => null);

  if (structuredLaunch && attached) {
    return attached;
  }

  // Fallback: terminal PTY agent (CLI-only presets, or test environments mocking only spawnAgentPreset).
  const childSessionId = await spawnAgentPreset(preset, childCwd, {
    activate: false,
    projectId: projectId ?? undefined,
    onSessionCreated: (createdSessionId) => {
      if (worktree) {
        setSessionWorktree(createdSessionId, worktree);
      }
    },
  });

  if (childSessionId == null) {
    throw new Error(`Failed to spawn child subagent '${preset}'.`);
  }

  const assignedName = `${preset}-${childSessionId}`;
  try {
    await registerAgent(childSessionId, assignedName, preset, preset, worktree?.branch);
  } catch (err) {
    console.warn('[mcp-subagents] Failed to register subagent in MCP server:', err);
  }

  void sendOrchestratorFollowUpWhenReady(childSessionId, assignment).catch((err) => {
    console.warn('[mcp-subagents] Failed to deliver task prompt to subagent:', err);
  });

  return attachMcpSubagent(parentSessionId, {
    childSessionId,
    preset,
    name: options?.name?.trim() || undefined,
    title: explicitTitle,
    assignment,
    branch: worktree?.branch,
    cwd: childCwd,
    view: 'terminal',
  });
}

export interface ParentSessionRef {
  parentSessionId: number;
  parentRecordId: string | null;
  subagent: StructuredSubagentSession | null;
}

/**
 * Record a parent link for a child spawned by a non-structured (terminal)
 * parent agent so the child pane can still offer a Back button to its parent.
 */
export function linkChildToParentSession(childSessionId: number, parentSessionId: number): void {
  if (childSessionId === parentSessionId) return;
  parentLinks.set(childSessionId, parentSessionId);
  for (const listener of globalListeners) {
    try {
      listener();
    } catch (e) {
      console.error('[mcp-subagents] Global listener error:', e);
    }
  }
}

/** Return the parent chat/agent session for a delegated child session, if any. */
export function getParentForChildSession(childSessionId: number): ParentSessionRef | null {
  const found = findSubagentByChildSessionId(childSessionId);
  if (found) {
    return {
      parentSessionId: found.parentSessionId,
      parentRecordId: found.subagent.parentRecordId ?? null,
      subagent: found.subagent,
    };
  }
  const linkedParent = parentLinks.get(childSessionId);
  if (linkedParent != null) {
    return {
      parentSessionId: linkedParent,
      parentRecordId: null,
      subagent: null,
    };
  }
  return null;
}

/**
 * Open and focus the subagent's terminal pane in the Spacron workspace.
 */
export function openMcpSubagentPane(subagentId: string, alternate = false): void {
  const found = findSubagentById(subagentId);
  if (!found || found.subagent.childSessionId == null) return;
  const paneId = found.subagent.childSessionId;
  const hasPane = Boolean(get(structuredChatPanes)[paneId]) || get(sessions).some((s) => s.id === paneId);
  if (hasPane && (get(subagentOpenIn) === 'side') !== alternate) {
    const parentRecordId = found.subagent.parentRecordId ?? recordForPane(found.parentSessionId)?.id ?? null;
    addSideChat({
      paneId,
      parentPaneId: found.parentSessionId,
      parentRecordId,
      subagent: true,
      projectId: recordForPane(paneId)?.projectId ?? getActiveTerminalProjectId(),
    });
    // Asked for by name, so go to its chat when another one is on screen.
    showSideChat(paneId);
    return;
  }
  removeSideChat(paneId);
  requestRoomControl('focus', `agent:${paneId}`);
}

function closeRightSidebarAndFocusParentChat(): void {
  const closeSidebar = () => {
    void import('$lib/stores/layout')
      .then((mod) => mod.setRightSidebarVisible?.(false))
      .catch(() => {});
  };
  closeSidebar();
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.requestAnimationFrame(() => {
      closeSidebar();
      const composers = document.querySelectorAll<HTMLTextAreaElement>(
        '.standalone-chat-layer .terminal-chat-composer textarea, .rooms-table .terminal-chat-composer textarea',
      );
      for (const el of composers) {
        if (el.closest('.right-sidebar, .side-chat-pane, [aria-hidden="true"]')) continue;
        if (el.offsetParent === null) continue;
        el.focus();
        break;
      }
    });
  }
}

/**
 * Navigate from a delegated child session back to its parent chat or agent.
 * Closes the right sidebar and focuses the parent chat on the main stage.
 */
export function openMcpParentSession(childSessionId: number): boolean {
  const ref = getParentForChildSession(childSessionId);
  if (!ref) return false;
  if (ref.parentSessionId < 0) {
    void (async () => {
      try {
        const record = ref.parentRecordId
          ? get(structuredSessions)[ref.parentRecordId]
          : recordForPane(ref.parentSessionId);
        if (!record) return;
        if (record.side) {
          if (showSideChat(ref.parentSessionId)) return;
        }
        const { showProjectListChat, showStandaloneStructuredChat } = await import('$lib/stores/chatNavigation');
        if (record.listChat && record.projectId) {
          const { switchToProject } = await import('$lib/stores/workspace');
          switchToProject(record.projectId);
          showProjectListChat(record.projectId, record.id);
        } else if (record.standalone) {
          showStandaloneStructuredChat(record.id);
        }
        closeRightSidebarAndFocusParentChat();
      } catch (err) {
        console.warn('[mcp-subagents] Could not navigate to parent chat:', err);
      }
    })();
    return true;
  }
  closeRightSidebarAndFocusParentChat();
  requestRoomControl('focus', `agent:${ref.parentSessionId}`);
  return true;
}

/**
 * Cancel and terminate a running subagent.
 */
export async function cancelMcpSubagent(subagentId: string): Promise<void> {
  const found = findSubagentById(subagentId);
  if (!found) return;
  const { subagent, parentSessionId } = found;

  // Mark it cancelled *before* killing: the session watcher must not read the
  // kill as an unexpected exit.
  subagent.status = 'cancelled';
  subagent.completedAt = Date.now();
  addLog(subagent, 'cancel', 'Cancelled from the parent chat.');
  void persistChildren(parentSessionId);
  notify(parentSessionId);

  const paneId = subagent.childSessionId;
  if (paneId != null) {
    childWatchers.get(paneId)?.();
    childWatchers.delete(paneId);
    await closeMcpSubagentPane(subagentId);
    try {
      await unregisterAgent(paneId);
    } catch (e) {
      console.warn('[mcp-subagents] Error unregistering agent:', e);
    }
  }
}

/**
 * Answer a subagent that is waiting for input (`needs-input`).
 */
export async function answerMcpSubagent(subagentId: string, answer: string): Promise<void> {
  const found = findSubagentById(subagentId);
  if (!found) return;
  const { subagent, parentSessionId } = found;

  subagent.status = 'running';
  subagent.answer = answer;
  subagent.question = undefined;
  addLog(subagent, 'answer', answer);
  void persistChildren(parentSessionId);
  notify(parentSessionId);

  if (subagent.childSessionId != null) {
    void writeWorkerReport(subagent.name, 'clear_blocked', '');
    const structuredAgent = get(structuredChatPanes)[subagent.childSessionId]
      ?? (subagent.view === 'chat' ? structuredChatAgentFor(subagent.agent) : null);
    if (structuredAgent) {
      const { sendStructuredChat } = await import('./registry');
      await sendStructuredChat(structuredAgent, subagent.childSessionId, answer);
      return;
    }
    await sendOrchestratorFollowUpWhenReady(subagent.childSessionId, answer);
  }
}

/**
 * Handle turn completion or input requests from the Spacron MCP server (`mcp:agent-report`).
 */
export function handleSubagentReport(
  sessionId: number,
  state: 'done' | 'needs_input' | 'failed' | 'working',
  detail?: string,
): void {
  const found = findSubagentByChildSessionId(sessionId);
  if (!found) return;
  const { subagent, parentSessionId } = found;
  if (subagent.status === 'cancelled') return;

  if (state === 'done') {
    subagent.status = 'completed';
    subagent.output = detail ?? subagent.output;
    subagent.completedAt = Date.now();
    subagent.exit = undefined;
    addLog(subagent, 'report:done', detail);
  } else if (state === 'needs_input') {
    subagent.status = 'needs-input';
    subagent.question = detail ?? 'The agent needs your input to continue.';
    addLog(subagent, 'report:needs_input', detail);
  } else if (state === 'failed') {
    subagent.status = 'failed';
    subagent.output = detail ?? subagent.output;
    subagent.completedAt = Date.now();
    addLog(subagent, 'report:failed', detail);
  } else if (state === 'working') {
    subagent.status = 'running';
    addLog(subagent, 'report:working', detail);
  }

  void persistChildren(parentSessionId);
  notify(parentSessionId);
}

/**
 * Rebuild a pane's children from its record, after a reload or when another
 * record is resumed in this pane. A child whose session is still running is
 * reattached; one that is gone and never reported an end is `lost`, so the
 * panel says what actually happened instead of showing it as finished.
 */
export function restoreMcpSubagents(parentSessionId: number, recordId: string, children: StructuredSubagentSession[]): void {
  const live = get(sessions);
  const restored = children.map((child) => reconcileRestoredChild(child, parentSessionId, recordId, live));
  for (const child of restored) observedStatus.set(child.id, child.status);
  if (restored.length) {
    subagentStore.set(parentSessionId, restored);
    watchSessions();
    void persistChildren(parentSessionId);
  } else {
    subagentStore.delete(parentSessionId);
  }
  notify(parentSessionId);
}

function reconcileRestoredChild(
  child: StructuredSubagentSession,
  parentSessionId: number,
  recordId: string,
  live: { id: number; isRunning: boolean }[],
): StructuredSubagentSession {
  const next: StructuredSubagentSession = {
    ...child,
    parentSessionId,
    parentRecordId: recordId,
    origin: child.origin ?? 'spacron',
    log: [...(child.log ?? [])],
  };
  const session = child.childSessionId != null ? live.find((s) => s.id === child.childSessionId) : undefined;
  if (!childIsActive(next.status)) {
    if (!session) next.childSessionId = undefined;
    return next;
  }
  if (session?.isRunning) {
    next.status = 'running';
    next.exit = undefined;
    addLog(next, 'restored', 'Reattached to its running terminal session.');
    return next;
  }
  next.status = 'lost';
  next.exit = { clean: false, code: null, detail: 'Its terminal session is gone and it sent no final report.' };
  next.completedAt = next.completedAt ?? Date.now();
  addLog(next, 'lost', next.exit.detail);
  return next;
}

// Watch the sessions store: a child that stops running without a report ended,
// but it did not necessarily succeed. Only a `done` report means completed.
// Started on the first child, not at import: this module sits in an import
// cycle with the terminal store, which may not have finished loading yet.
let watchingSessions = false;
function watchSessions(): void {
  if (watchingSessions) return;
  watchingSessions = true;
  sessions.subscribe(onSessionsChanged);
}
function onSessionsChanged(sessionList: typeof sessions extends { subscribe(run: (v: infer T) => void): unknown } ? T : never): void {
  for (const [parentSessionId, list] of subagentStore.entries()) {
    let changed = false;
    for (const sub of list) {
      if (sub.childSessionId == null) continue;
      if (sub.status !== 'running' && sub.status !== 'starting' && sub.status !== 'needs-input') continue;
      const session = sessionList.find((s) => s.id === sub.childSessionId);
      // Not in the list at all means "not created yet" as often as "gone":
      // a pane is added to `sessions` after its process starts.
      if (!session || session.isRunning) continue;
      const code = session.lastExitCode ?? null;
      sub.status = 'exited';
      sub.completedAt = Date.now();
      sub.exit = {
        clean: code === 0,
        code,
        detail: code == null
          ? 'The agent process ended before it sent a final report.'
          : `The agent process ended (exit code ${code}) before it sent a final report.`,
      };
      addLog(sub, 'exit', sub.exit.detail);
      changed = true;
    }
    if (changed) {
      void persistChildren(parentSessionId);
      notify(parentSessionId);
    }
  }
}
