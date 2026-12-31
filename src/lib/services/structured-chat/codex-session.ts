import { agentRemoteControl } from '$lib/stores/settings';
import { get as readStoreValue } from '$lib/stores/storeCompat';
/**
 * Structured Codex chat: the user's Codex driven over its app-server protocol
 * (JSON-RPC on stdio), with no terminal. Orca's "Codex Chat" tabs work this
 * way (`src/main/codex/structured/`): the model and reasoning level ride on
 * every `turn/start`, so any model `model/list` reports can be picked, at any
 * level it supports, at any time between turns. A terminal-backed chat can
 * only type `/model` into Codex's own picker.
 *
 * Protocol checked against Codex 0.171 (`codex app-server generate-ts`, and a
 * live `initialize` â†’ `model/list` â†’ `thread/start` â†’ `turn/start` run on
 * 2026-11-20). The process goes through the generic stdio bridge
 * (`acp_start` / `acp_request`, `src-tauri/src/acp.rs`), started from Codex's
 * native binary (`codex_app_server_launch`), never the npm shim.
 *
 * State is kept per pane in this module, not in the view: the view unmounts
 * when its room is hidden, and the conversation must be there on return.
 */
import { paneContextDelivered, paneWireText, sideQuestionLocked, stripSideChatContext } from '$lib/services/side-chat-context';
import { allAnswered, answerLabels, askTitle, type AskAnswer, type AskQuestion } from './ask';
import { parseCodexQuestions, codexAnswers, type CodexQuestion } from './codex-questions';
import { invoke } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { openAcpSession, stderrTail, type AcpNotification, type AcpServerRequest, type AcpSession } from '$lib/services/acp-transport';
import { createStartGate } from './start-gate';
import { accountEnvFor } from '$lib/stores/agentAccounts';
import type { ContextTokenStats, TerminalChatItem } from '$lib/services/terminal-chat';
import type { StructuredChatProvider, StructuredSubagentSession } from './provider';
import { imageDataUrlsFor } from './attachments';
import { prepareStructuredVisuals } from './visuals';
import { aboutYouEnv } from '$lib/stores/aboutYou';
import { todoToolArgs } from '$lib/services/agent-todo-tools';
import { tokenSaverArgs } from '$lib/services/token-limits';
import { RESUME_TURN_PROMPT, withoutApproval } from './state';
import { applyCodexSubagentEvent, endOpenChildren } from './codex-subagents';

export type StructuredAccess = 'ask' | 'auto' | 'full-access';
export interface StructuredBackgroundTask {
  id: string;
  description: string;
  /** File path where the agent writes live stdout/stderr when available (e.g. Claude Code). */
  outputFile?: string | null;
  /** Underlying command string when reported separately from the display description. */
  command?: string | null;
}

export type StoppedTurnReason = 'interrupted' | 'max_tokens' | 'error' | 'stopped';

export interface StructuredStoppedTurn {
  reason: StoppedTurnReason;
  detail: string | null;
  at: number;
}

export interface StructuredModel {
  id: string;
  label: string;
  description: string | null;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
  supportsFast?: boolean;
}

/** One answer an agent offered on its own permission/question request. */
export interface StructuredApprovalOption {
  /** The agent's own option id, sent back verbatim. */
  id: string;
  label: string;
  /** ACP spec kind: allow_once, allow_always, reject_once, reject_always. */
  kind: string | null;
}

export interface StructuredApproval {
  requestId: string | number;
  kind: 'command' | 'fileChange' | 'other';
  title: string;
  detail: string | null;
  /**
   * The answers the agent offered. ACP agents send their own list; Codex and
   * Claude do not, and the view then shows the three access answers instead.
   */
  options?: StructuredApprovalOption[];
  /** Set when the agent is asking the user something: shown as the question card. */
  questions?: AskQuestion[];
}

export interface StructuredChatState {
  availableAccessModes?: StructuredAccess[];
  availableCommands?: { name: string; description: string }[];
  status: 'starting' | 'ready' | 'working' | 'failed' | 'closed';
  error: string | null;
  stoppedTurn?: StructuredStoppedTurn | null;
  items: TerminalChatItem[];
  models: StructuredModel[];
  model: string | null;
  effort: string | null;
  /** Fast mode. Undefined until known: the CLI's own setting then applies. */
  fast?: boolean;
  /** Claude Code's ultracode. (Codex's Ultra is an effort level.) */
  ultracode?: boolean;
  /** The agent's own session mode when it advertises one (`plan`, `agent`…). */
  mode?: string | null;
  access: StructuredAccess;
  threadId: string | null;
  approvals: StructuredApproval[];
  subagents: StructuredSubagentSession[];
  /** Work the agent left running that can outlive its reply. Claude and Codex report it. */
  backgroundTasks?: StructuredBackgroundTask[];
  pendingQueue?: string[];
  restoredMode?: 'native' | 'journal-only' | 'fresh' | null;
  contextUsed: number | null;
  contextWindow: number | null;
  /** Per-category tokens, only where the agent reports them (Claude's `get_context_usage`). */
  contextBreakdown?: { name: string; tokens: number }[] | null;
  /** Detailed token/cache/output/cost counters, when the agent reports them. */
  contextStats?: ContextTokenStats | null;
  /** This chat can be driven from the agent's phone app right now. */
  remoteControl?: boolean;
}

interface Runtime {
  session: AcpSession | null;
  unlisten: UnlistenFn[];
  turnId: string | null;
  cwd: string;
  interrupted?: boolean;
  suppressNextUserMessage?: boolean;
  /** Commands this process started and has not reported finished: id to command line. */
  liveCommands?: Map<string, string>;
}

const states = new Map<number, StructuredChatState>();
const runtimes = new Map<number, Runtime>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeStructuredChats(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getStructuredChat(sessionId: number): StructuredChatState | null {
  return states.get(sessionId) ?? null;
}

function update(sessionId: number, patch: Partial<StructuredChatState> | ((s: StructuredChatState) => Partial<StructuredChatState>)) {
  const prev = states.get(sessionId);
  if (!prev) return;
  const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
  states.set(sessionId, next);
  emit();
}

function upsertItem(sessionId: number, item: TerminalChatItem) {
  update(sessionId, (s) => {
    const at = s.items.findIndex((i) => i.id === item.id);
    if (at < 0) return { items: [...s.items, { ...item, time: item.time ?? new Date().toISOString() }] };
    const items = s.items.slice();
    items[at] = { ...items[at], ...item };
    return { items };
  });
}

function appendText(sessionId: number, itemId: string, kind: TerminalChatItem['kind'], delta: string) {
  update(sessionId, (s) => {
    const at = s.items.findIndex((i) => i.id === itemId);
    if (at < 0) return { items: [...s.items, { id: itemId, kind, text: delta, time: new Date().toISOString() }] };
    const items = s.items.slice();
    items[at] = { ...items[at], text: items[at].text + delta };
    return { items };
  });
}

// â”€â”€ Thread items â†’ chat items â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const rec = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);

/** A Codex file change as the apply_patch text the chat's diff renderer reads. */
export function patchText(changes: unknown): string {
  const out = ['*** Begin Patch'];
  for (const raw of Array.isArray(changes) ? changes : []) {
    const change = rec(raw);
    const path = str(change?.path);
    if (!change || !path) continue;
    const kind = str(rec(change.kind)?.type) ?? 'update';
    const diff = str(change.diff) ?? '';
    if (kind === 'delete') {
      out.push(`*** Delete File: ${path}`);
    } else if (kind === 'add') {
      out.push(`*** Add File: ${path}`);
      for (const line of diff.replace(/\n$/, '').split('\n')) out.push(line.startsWith('+') ? line : `+${line}`);
    } else {
      out.push(`*** Update File: ${path}`);
      for (const line of diff.replace(/\n$/, '').split('\n')) {
        if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('diff ') || line.startsWith('index ')) continue;
        out.push(line);
      }
    }
  }
  out.push('*** End Patch');
  return out.join('\n');
}

/** One Codex `ThreadItem` as the chat's item, or null for ones it doesn't show. */
export function chatItemFor(item: Json): TerminalChatItem | null {
  const id = str(item.id);
  if (!id) return null;
  switch (item.type) {
    case 'userMessage': {
      const parts = Array.isArray(item.content) ? item.content : [];
      const text = stripSideChatContext(parts.map((p) => str(rec(p)?.text) ?? '').filter(Boolean).join('\n'));
      const images = parts.flatMap((part) => {
        const input = rec(part);
        const source = input?.type === 'localImage' ? str(input.path)
          : input?.type === 'image' ? str(input.url) : null;
        return source ? [source] : [];
      });
      return { id, kind: 'user', text, ...(images.length ? { images } : {}) };
    }
    case 'agentMessage':
      return { id, kind: item.phase === 'commentary' ? 'progress' : 'assistant', text: str(item.text) ?? '' };
    case 'reasoning': {
      const summary = Array.isArray(item.summary) ? item.summary.filter((s): s is string => typeof s === 'string') : [];
      return { id, kind: 'reasoning', text: summary.join('\n\n') };
    }
    case 'plan':
      return { id, kind: 'assistant', text: str(item.text) ?? '' };
    case 'commandExecution': {
      const status = str(item.status);
      const exit = typeof item.exitCode === 'number' ? item.exitCode : null;
      return {
        id,
        kind: 'tool',
        text: '',
        toolName: 'shell',
        toolInput: str(item.command) ?? '',
        toolOutput: str(item.aggregatedOutput),
        ...(exit != null ? { exitCode: exit } : {}),
        ...(typeof item.durationMs === 'number' ? { durationMs: item.durationMs } : {}),
        toolStatus: status === 'inProgress' ? 'running' : status === 'failed' || status === 'declined' || (exit != null && exit !== 0) ? 'error' : 'done',
      };
    }
    case 'fileChange': {
      const status = str(item.status);
      const patch = patchText(item.changes);
      return {
        id,
        kind: 'tool',
        text: '',
        toolName: 'apply_patch',
        toolInput: patch,
        // Kept whole here: saved chats shorten `toolInput`.
        toolData: { patch },
        toolStatus: status === 'inProgress' ? 'running' : status === 'completed' ? 'done' : status === 'failed' || status === 'declined' ? 'error' : 'done',
      };
    }
    case 'mcpToolCall': {
      const status = str(item.status);
      return {
        id,
        kind: 'tool',
        text: '',
        toolName: `mcp__${str(item.server) ?? 'server'}__${str(item.tool) ?? 'tool'}`,
        toolInput: JSON.stringify(item.arguments ?? {}),
        // The text a tool answered with; `html_render` names its page there.
        toolOutput: (Array.isArray(rec(item.result)?.content) ? rec(item.result)!.content as unknown[] : []).map((part) => str(rec(part)?.text) ?? '').filter(Boolean).join('\n') || null,
        toolStatus: status === 'inProgress' ? 'running' : status === 'failed' ? 'error' : 'done',
      };
    }
    case 'imageGeneration': {
      const status = str(item.status);
      const saved = str(item.savedPath);
      return {
        id,
        kind: 'tool',
        text: '',
        toolName: 'image_generation',
        toolInput: str(item.revisedPrompt) ?? '',
        toolOutput: saved ? `Saved the image to ${saved}` : null,
        toolStatus: item.failure || status === 'failed' ? 'error' : saved || status === 'completed' ? 'done' : 'running',
      };
    }
    case 'webSearch':
      return { id, kind: 'tool', text: '', toolName: 'web_search', toolInput: str(item.query) ?? '', toolStatus: 'done' };
    case 'contextCompaction':
      return { id, kind: 'notice', text: 'Conversation compacted' };
    default:
      return null;
  }
}

// â”€â”€ Access â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * The approval policy and sandbox each access level runs a turn under.
 *
 * Outside a project (`outsideProject`), `ask` is read-only: Codex otherwise
 * writes inside its working folder without asking, and there it must ask.
 *
 * `questionOnly` (a side chat answering a question) can only read, and cannot
 * ask for more.
 */
export function accessPolicy(access: StructuredAccess, cwd: string, outsideProject = false, questionOnly = false): { approvalPolicy: string; sandboxPolicy: Json } {
  if (questionOnly) return { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } };
  if (access === 'full-access') return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
  if (access === 'ask' && outsideProject) return { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } };
  const workspace = { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  // `auto`: works inside the workspace sandbox without stopping to ask.
  return { approvalPolicy: access === 'auto' ? 'never' : 'on-request', sandboxPolicy: workspace };
}

// â”€â”€ Lifecycle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const codexStartGate = createStartGate();
const ACTIVE_WRITER_RE = /already has an active writer/i;
const ACTIVE_WRITER_RETRY_MS = [500, 1200] as const;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Start (or reuse) the Codex app server behind a structured chat pane. */
export function startCodexChat(sessionId: number, cwd: string, opts: { access?: StructuredAccess; resumeId?: string | null; model?: string | null; effort?: string | null; accountId?: string | null; standaloneBrowser?: { ownerId: string; label?: string } } = {}): Promise<void> {
  return codexStartGate(
    sessionId,
    () => {
      const existing = states.get(sessionId);
      return Boolean(existing && existing.status !== 'failed' && existing.status !== 'closed' && runtimes.has(sessionId));
    },
    () => startCodexSession(sessionId, cwd, opts),
  );
}

async function startCodexSession(sessionId: number, cwd: string, opts: { access?: StructuredAccess; resumeId?: string | null; model?: string | null; effort?: string | null; accountId?: string | null; standaloneBrowser?: { ownerId: string; label?: string } } = {}): Promise<void> {
  const existing = states.get(sessionId);
  if (existing && existing.status !== 'failed' && existing.status !== 'closed' && runtimes.has(sessionId)) return;
  // Clean up any leftover runtime before spawning a replacement so two Codex
  // app-servers can never hold the same thread writer lock at once.
  const previousRuntime = runtimes.get(sessionId);
  if (previousRuntime) {
    runtimes.delete(sessionId);
    for (const off of previousRuntime.unlisten) off();
    await previousRuntime.session?.close().catch(() => undefined);
  }
  states.set(sessionId, {
    status: 'starting',
    error: null,
    stoppedTurn: null,
    items: existing?.items ?? [],
    models: existing?.models ?? [],
    model: opts.model ?? existing?.model ?? null,
    effort: opts.effort ?? existing?.effort ?? null,
    fast: existing?.fast,
    access: opts.access ?? existing?.access ?? 'ask',
    threadId: null,
    approvals: [],
    subagents: existing?.subagents ?? [],
    pendingQueue: [],
    restoredMode: existing?.restoredMode ?? (opts.resumeId ? 'native' : 'fresh'),
    contextUsed: null,
    contextWindow: null,
  });
  emit();
  const runtime: Runtime = { session: null, unlisten: [], turnId: null, cwd };
  runtimes.set(sessionId, runtime);
  const stillCurrent = () => runtimes.get(sessionId) === runtime;
  try {
    // On a remote the app server runs on the box, found on its own PATH.
    const { remoteTarget } = await import('$lib/stores/remoteWorkspace');
    const { get: readStore } = await import('$lib/stores/storeCompat');
    const launch = readStore(remoteTarget)
      ? { command: 'codex', args: ['app-server'], env: {} as Record<string, string> }
      : await invoke<{ command: string; args: string[]; env: Record<string, string> }>('codex_app_server_launch');
    const accountEnv = await accountEnvFor('codex', opts.accountId ?? null);
    let mcpArgs: string[] = [];
    let identityEnv: Record<string, string> = {};
    try {
      const { chatIdentityEnv, injectMcpConfigForAgent, codexMcpArgsForStructured } = await import('$lib/stores/mcpBridge');
      await injectMcpConfigForAgent('codex', cwd).catch((error) => {
        console.warn('Could not sync Codex MCP configuration:', error);
      });
      mcpArgs = await codexMcpArgsForStructured({ standaloneBrowser: opts.standaloneBrowser, sessionId });
      identityEnv = await chatIdentityEnv(sessionId);
    } catch {
      // Best-effort: Codex still starts if MCP config sync is unavailable.
    }
    if (!stillCurrent()) return;
    // Without this Codex offers its question tool only in Plan mode. A `-c` key,
    // not `--enable`, so a Codex that doesn't know the feature still starts.
    const args = [...launch.args, '-c', 'features.default_mode_request_user_input=true', ...mcpArgs];
    const session = await openAcpSession(launch.command, [...args, ...todoToolArgs('codex'), ...tokenSaverArgs('codex')], cwd, { ...launch.env, ...identityEnv, ...accountEnv, ...await prepareStructuredVisuals(sessionId), ...aboutYouEnv() });
    if (!stillCurrent()) {
      await session.close().catch(() => undefined);
      return;
    }
    runtime.session = session;
    const tail = stderrTail(session);
    runtime.unlisten.push(
      await session.onNotification((n) => onNotification(sessionId, n)),
      await session.onRequest((r) => onServerRequest(sessionId, r)),
      // Codex reports a phone's message and the turn itself; only the answered card is news.
      await session.onServerEvent?.((event) => {
        if (runtimes.get(sessionId) !== runtime) return;
        if (event.type === 'answered') update(sessionId, (s) => withoutApproval(s, event.requestId));
        else if (event.type === 'user') {
          if (event.briefed) paneContextDelivered(sessionId);
          update(sessionId, { status: 'working', error: null, stoppedTurn: null });
        }
      }) ?? (() => undefined),
      await session.onExit(() => {
        if (runtimes.get(sessionId) !== runtime) return;
        runtimes.delete(sessionId);
        const reason = tail.text();
        update(sessionId, (s) => {
          if (s.status === 'closed') return {};
          const error = reason ? `Codex stopped: ${reason}` : s.error ?? 'Codex stopped.';
          return {
            status: 'failed',
            error,
            backgroundTasks: [],
            subagents: endOpenChildren(s.subagents, 'Codex stopped before this subagent finished.'),
            ...(s.status === 'working' ? { stoppedTurn: { reason: 'error', detail: error, at: Date.now() } } : {}),
          };
        });
      }),
    );
    void tail.dispose.then((off) => runtime.unlisten.push(off));
    // `experimentalApi` is what makes the `remoteControl/*` methods available.
    await session.request('initialize', { clientInfo: { name: 'spacron', title: 'Spacron', version: '5.1.4' }, capabilities: { experimentalApi: true } });
    await session.notify('initialized', {});
    const listed = await session.request<{ data?: Json[] }>('model/list', { limit: 100, includeHidden: false });
    if (!stillCurrent()) {
      await session.close().catch(() => undefined);
      return;
    }
    const models = (listed.data ?? []).map(toModel).filter((m): m is StructuredModel => m != null);
    const chosen = states.get(sessionId)?.model;
    const fallback = models.find((m) => m.isDefault) ?? models[0] ?? null;
    // An explicit launch selection should reach Codex even when its visible
    // catalogue is incomplete. The thread request can report a rejected model.
    const model = opts.model ?? (chosen && models.some((m) => m.id === chosen) ? chosen : fallback?.id ?? null);
    const current = models.find((m) => m.id === model);
    const requestedEffort = states.get(sessionId)?.effort ?? null;
    const effort = opts.effort
      ?? (requestedEffort && current?.efforts.includes(requestedEffort) ? requestedEffort : current?.defaultEffort ?? null);
    // Chats outside a project have no terminal pane, so their ids are negative.
    const { approvalPolicy, sandboxPolicy } = accessPolicy(states.get(sessionId)!.access, cwd, sessionId < 0, sideQuestionLocked(sessionId));
    // A conversation that ran in the terminal resumes by its thread id.
    const threadParams = {
      ...(opts.resumeId ? { threadId: opts.resumeId } : {}),
      cwd,
      ...(model ? { model } : {}),
      approvalPolicy,
      sandbox: sandboxMode(sandboxPolicy.type),
    };
    let started: { thread?: Json; serviceTier?: string | null } | null = null;
    for (let attempt = 0; ; attempt += 1) {
      try {
        started = await session.request<{ thread?: Json; serviceTier?: string | null }>(
          opts.resumeId ? 'thread/resume' : 'thread/start',
          threadParams,
        );
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const delay = opts.resumeId && ACTIVE_WRITER_RE.test(msg) ? ACTIVE_WRITER_RETRY_MS[attempt] : undefined;
        if (delay === undefined || !stillCurrent()) throw err;
        await waitMs(delay);
        if (!stillCurrent()) {
          await session.close().catch(() => undefined);
          return;
        }
      }
    }
    if (!stillCurrent()) {
      await session.close().catch(() => undefined);
      return;
    }
    const threadId = str(started?.thread?.id);
    if (!threadId) throw new Error('Codex did not start a conversation.');
    // A pick made here wins; otherwise show the tier Codex started on.
    const fast = states.get(sessionId)?.fast ?? (started?.serviceTier === 'priority' || started?.serviceTier === 'fast' ? true : undefined);
    update(sessionId, { status: 'ready', models, model, effort, fast, threadId });
    watchCodexRemoteSetting();
    void setCodexRemoteControl(sessionId, codexRemoteSetting());
  } catch (error) {
    const isCurrent = stillCurrent();
    if (isCurrent) runtimes.delete(sessionId);
    for (const off of runtime.unlisten) off();
    runtime.unlisten = [];
    await runtime.session?.close().catch(() => undefined);
    if (isCurrent) {
      update(sessionId, { status: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
}

/** `undefined` when the setting cannot be read: then Codex is left as it is. */
function codexRemoteSetting(settings?: Record<string, boolean> | null): boolean | undefined {
  try {
    return (settings ?? readStoreValue(agentRemoteControl))?.codex !== false;
  } catch {
    return undefined;
  }
}

/**
 * Best effort. Codex saves this for the whole computer and lets only one of its
 * processes hold the connection, so a second chat reports `errored` and simply
 * shows no indicator.
 */
async function setCodexRemoteControl(sessionId: number, enabled: boolean | undefined): Promise<void> {
  const session = runtimes.get(sessionId)?.session;
  if (!session || enabled === undefined) return;
  try {
    const result = await session.request<Json>(enabled ? 'remoteControl/enable' : 'remoteControl/disable', {});
    update(sessionId, { remoteControl: str(result?.status) === 'connected' });
  } catch (error) {
    console.warn('[codex] Remote control:', error);
  }
}

let watchingCodexRemote = false;
function watchCodexRemoteSetting(): void {
  if (watchingCodexRemote) return;
  watchingCodexRemote = true;
  try {
    agentRemoteControl.subscribe((settings) => {
      for (const id of runtimes.keys()) void setCodexRemoteControl(id, codexRemoteSetting(settings));
    });
  } catch { /* settings are not available outside the app */ }
}

/** A code to enter on the phone, from the chat that holds the connection. */
export async function codexPairingCode(sessionId: number): Promise<string> {
  const session = runtimes.get(sessionId)?.session;
  if (!session) throw new Error('Codex is not running in this chat.');
  const result = await session.request<Json>('remoteControl/pairing/start', { manualCode: true });
  const code = str(result?.manualPairingCode) ?? str(result?.pairingCode);
  if (!code) throw new Error('Codex did not return a pairing code.');
  return code;
}

function toModel(raw: Json): StructuredModel | null {
  const id = str(raw.id) ?? str(raw.model);
  if (!id) return null;
  const efforts = (Array.isArray(raw.supportedReasoningEfforts) ? raw.supportedReasoningEfforts : [])
    .map((e) => str(rec(e)?.reasoningEffort))
    .filter((e): e is string => !!e);
  return {
    id,
    label: str(raw.displayName) ?? id,
    description: str(raw.description),
    efforts,
    defaultEffort: str(raw.defaultReasoningEffort),
    isDefault: raw.isDefault === true,
    supportsFast: Array.isArray(raw.serviceTiers) && raw.serviceTiers.some((tier) => str(rec(tier)?.id) === 'priority'),
  };
}

/** The name `thread/start` and `thread/fork` use for a turn's sandbox policy. */
function sandboxMode(type: unknown): string {
  return type === 'dangerFullAccess' ? 'danger-full-access' : type === 'readOnly' ? 'read-only' : 'workspace-write';
}

/** Send a message as a new turn, with the model and level picked now. */
export async function sendCodexTurn(sessionId: number, text: string, images: string[] = []): Promise<void> {
  const state = states.get(sessionId);
  const runtime = runtimes.get(sessionId);
  if (!state || !runtime?.session || !state.threadId) return;
  const input: Json[] = [];
  const wire = paneWireText(sessionId, text);
  if (wire.text.trim()) input.push({ type: 'text', text: wire.text, text_elements: [] });
  // A resent message carries its images as data URLs, not files.
  for (const image of images) input.push(image.startsWith('data:') ? { type: 'image', url: image } : { type: 'localImage', path: image });
  if (!input.length) return;
  const { approvalPolicy, sandboxPolicy } = accessPolicy(state.access, runtime.cwd, sessionId < 0, sideQuestionLocked(sessionId));
  runtime.interrupted = false;
  runtime.suppressNextUserMessage = false;
  update(sessionId, { status: 'working', error: null, stoppedTurn: null });
  try {
    const reply = await runtime.session.request<{ turn?: Json }>('turn/start', {
      threadId: state.threadId,
      input,
      ...(state.model ? { model: state.model } : {}),
      ...(state.effort ? { effort: state.effort } : {}),
      // "default" is standard speed; leaving it out keeps the thread's tier.
      ...(state.fast === undefined ? {} : { serviceTier: state.fast ? 'priority' : 'default' }),
      approvalPolicy,
      sandboxPolicy,
    });
    runtime.turnId = str(reply.turn?.id);
    wire.sent();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    update(sessionId, { status: 'ready', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
  }
}

/** Resume a stopped Codex turn without showing a synthetic user prompt bubble. */
export async function resumeCodexTurn(sessionId: number): Promise<void> {
  const state = states.get(sessionId);
  const runtime = runtimes.get(sessionId);
  if (!state || !runtime?.session || !state.threadId) return;
  const { approvalPolicy, sandboxPolicy } = accessPolicy(state.access, runtime.cwd, sessionId < 0, sideQuestionLocked(sessionId));
  runtime.interrupted = false;
  runtime.suppressNextUserMessage = true;
  update(sessionId, { status: 'working', error: null, stoppedTurn: null });
  try {
    const reply = await runtime.session.request<{ turn?: Json }>('turn/start', {
      threadId: state.threadId,
      input: [{ type: 'text', text: RESUME_TURN_PROMPT, text_elements: [] }],
      ...(state.model ? { model: state.model } : {}),
      ...(state.effort ? { effort: state.effort } : {}),
      ...(state.fast === undefined ? {} : { serviceTier: state.fast ? 'priority' : 'default' }),
      approvalPolicy,
      sandboxPolicy,
    });
    runtime.turnId = str(reply.turn?.id);
  } catch (error) {
    runtime.suppressNextUserMessage = false;
    const message = error instanceof Error ? error.message : String(error);
    update(sessionId, { status: 'ready', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
  }
}

export async function interruptCodexTurn(sessionId: number): Promise<void> {
  const state = states.get(sessionId);
  const runtime = runtimes.get(sessionId);
  if (!state?.threadId || !runtime?.session || !runtime.turnId) return;
  runtime.interrupted = true;
  try {
    await runtime.session.request('turn/interrupt', { threadId: state.threadId, turnId: runtime.turnId });
  } catch {
    // The turn may have just ended.
  }
}

export function setStructuredModel(sessionId: number, model: string): void {
  update(sessionId, (s) => {
    const next = s.models.find((m) => m.id === model);
    // Keep the level when the new model has it; otherwise its own default.
    const effort = next && s.effort && next.efforts.includes(s.effort) ? s.effort : next?.defaultEffort ?? null;
    // A model without a fast tier goes back to standard speed.
    return { model, effort, ...(s.fast && next && !next.supportsFast ? { fast: false } : {}) };
  });
}

export function setStructuredEffort(sessionId: number, effort: string): void {
  update(sessionId, { effort });
}

export function setStructuredFast(sessionId: number, fast: boolean): void {
  update(sessionId, { fast });
}

export function setStructuredAccess(sessionId: number, access: StructuredAccess): void {
  update(sessionId, { access });
}

const pendingQuestions = new Map<string, { questions: CodexQuestion[]; asked: AskQuestion[] }>();
const questionKey = (sessionId: number, requestId: string | number) => `${sessionId}:${requestId}`;

function codexAsk(questions: CodexQuestion[]): AskQuestion[] {
  return questions.map((q) => ({
    header: q.header || null,
    text: q.question,
    options: q.options.map((o, i) => ({ id: String(i), label: o.label, description: o.description })),
    multiple: false,
    allowOther: q.allowOther,
  }));
}

export async function answerStructuredApproval(sessionId: number, requestId: string | number, decision: 'accept' | 'acceptForSession' | 'decline', optionId?: string, answers?: AskAnswer[]): Promise<void> {
  const runtime = runtimes.get(sessionId);
  const key = questionKey(sessionId, requestId);
  const asking = pendingQuestions.get(key);
  if (asking) {
    pendingQuestions.delete(key);
    update(sessionId, (s) => ({ approvals: s.approvals.filter((a) => a.requestId !== requestId) }));
    if (decision !== 'decline' && allAnswered(asking.asked, answers)) {
      await runtime?.session?.respond(requestId, codexAnswers(Object.fromEntries(asking.questions.map((q, i) => [q.id, answerLabels(asking.asked[i], answers[i])]))));
      return;
    }
    // Skipped: tell Codex no answer is coming.
    await runtime?.session?.respond(requestId, {}, { code: -32000, message: 'The user declined to answer.' });
    return;
  }
  update(sessionId, (s) => ({ approvals: s.approvals.filter((a) => a.requestId !== requestId) }));
  await runtime?.session?.respond(requestId, { decision });
}

export async function closeCodexChat(sessionId: number): Promise<void> {
  const runtime = runtimes.get(sessionId);
  runtimes.delete(sessionId);
  update(sessionId, { status: 'closed' });
  states.delete(sessionId);
  emit();
  for (const off of runtime?.unlisten ?? []) off();
  await runtime?.session?.close().catch(() => undefined);
}

/** Codex is one implementation of the provider contract used by the shared view. */
export const codexProvider: StructuredChatProvider = {
  agent: 'codex',
  label: 'Codex',
  capabilities: {
    rewind: true,
    fork: true,
    rewindMode: 'native-provider',
    forkMode: 'native-provider',
    compact: 'native',
    steering: 'inject',
    contextUsage: true,
    mcp: true,
    subagents: { supported: true, spawn: false, inspectTranscript: true },
    nativeCommands: true,
    supportedAccessModes: ['ask', 'auto', 'full-access'],
  },
  get: getStructuredChat,
  subscribe: subscribeStructuredChats,
  start: startCodexChat,
  send: sendCodexTurn,
  resumeTurn: resumeCodexTurn,
  interrupt: interruptCodexTurn,
  setModel: setStructuredModel,
  setEffort: setStructuredEffort,
  setFast: setStructuredFast,
  setAccess: setStructuredAccess,
  answerApproval: answerStructuredApproval,
  close: closeCodexChat,
  models: (sessionId) => getStructuredChat(sessionId)?.models ?? [],
  processId: (sessionId) => runtimes.get(sessionId)?.session?.id ?? null,
  conversationId: (sessionId) => getStructuredChat(sessionId)?.threadId ?? null,
  // Codex has no rollback: the thread is forked from just before the prompt, and
  // the chat moves to the fork.
  rewind: async (sessionId, target) => {
    const runtime = runtimes.get(sessionId);
    const state = states.get(sessionId);
    const messageId = typeof target === 'object' ? target.turnId : undefined;
    if (!runtime?.session || !state?.threadId || !messageId) return false;
    try {
      const read = await runtime.session.request<{ thread?: Json }>('thread/read', { threadId: state.threadId, includeTurns: true });
      const turns = Array.isArray(read.thread?.turns) ? read.thread.turns.map(rec) : [];
      // Only a prompt that opened its turn: a steered one shares the turn with
      // work that has to stay.
      const at = turns.findIndex((turn) => {
        const items = Array.isArray(turn?.items) ? turn.items.map(rec) : [];
        return items.find((item) => item?.type === 'userMessage')?.id === messageId;
      });
      // The thread's first prompt may have carried the chat's earlier history
      // with it, so that one needs a fresh thread seeded again.
      if (at < 1) return false;
      const { approvalPolicy, sandboxPolicy } = accessPolicy(state.access, runtime.cwd, sessionId < 0, sideQuestionLocked(sessionId));
      const forked = await runtime.session.request<{ thread?: Json }>('thread/fork', {
        threadId: state.threadId,
        beforeTurnId: str(turns[at]?.id),
        excludeTurns: true,
        cwd: runtime.cwd,
        ...(state.model ? { model: state.model } : {}),
        approvalPolicy,
        sandbox: sandboxMode(sandboxPolicy.type),
      });
      const threadId = str(forked.thread?.id);
      if (!threadId || runtimes.get(sessionId) !== runtime) return false;
      runtime.turnId = null;
      update(sessionId, { threadId, items: [], error: null, stoppedTurn: null });
      return true;
    } catch {
      return false;
    }
  },
  fork: async (sessionId) => {
    const runtime = runtimes.get(sessionId);
    const state = states.get(sessionId);
    if (!runtime?.session || !state?.threadId) return false;
    try {
      const res = await runtime.session.request<{ thread?: Json }>('thread/fork', {
        threadId: state.threadId,
      });
      const newThreadId = str(res.thread?.id);
      return { nativeSessionId: newThreadId ?? null };
    } catch {
      return { nativeSessionId: null };
    }
  },
  forkThrough: async (sessionId, itemId) => {
    const runtime = runtimes.get(sessionId);
    const state = states.get(sessionId);
    if (!runtime?.session || !state?.threadId) return null;
    const read = await runtime.session.request<{ thread?: Json }>('thread/read', { threadId: state.threadId, includeTurns: true });
    const turns = Array.isArray(read.thread?.turns) ? read.thread.turns.map(rec) : [];
    // Codex cuts between turns, so only a turn's last message will do.
    const at = turns.findIndex((turn) => {
      const items = Array.isArray(turn?.items) ? turn.items.map(rec) : [];
      return items.filter((item) => item?.type === 'userMessage' || item?.type === 'agentMessage').at(-1)?.id === itemId;
    });
    const next = at < 0 ? undefined : str(turns[at + 1]?.id);
    if (!next) return null;
    const res = await runtime.session.request<{ thread?: Json }>('thread/fork', { threadId: state.threadId, beforeTurnId: next, excludeTurns: true });
    return str(res.thread?.id) ?? null;
  },
  steer: async (sessionId, text, images = []) => {
    const runtime = runtimes.get(sessionId);
    const state = states.get(sessionId);
    if (!runtime?.session || !state?.threadId) return;
    // A steer is a message too, so it carries the follow-up request.
    const wire = paneWireText(sessionId, text);
    try {
      await runtime.session.request('turn/steer', {
        threadId: state.threadId,
        input: [{ type: 'text', text: wire.text, text_elements: [] }, ...images.map((path) => ({ type: 'localImage', path }))],
      });
      wire.sent();
    } catch {
      await sendCodexTurn(sessionId, text, images);
    }
  },
  compact: async (sessionId) => {
    const runtime = runtimes.get(sessionId);
    const state = states.get(sessionId);
    if (!runtime?.session || !state?.threadId) return;
    try {
      await runtime.session.request('thread/compact', { threadId: state.threadId });
    } catch {
      await sendCodexTurn(sessionId, '/compact');
    }
  },
  subagents: (sessionId) => states.get(sessionId)?.subagents ?? [],
};

// â”€â”€ Events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Codex has no list of background work. A command it stops waiting for stays in
 * progress after the turn ends and completes later, so that is the signal.
 */
function trackCommand(sessionId: number, runtime: Runtime, method: string, item: Json) {
  const id = str(item.id);
  if (!id || item.type !== 'commandExecution') return;
  if (method === 'item/started') {
    if (item.source === 'unifiedExecStartup') (runtime.liveCommands ??= new Map()).set(id, str(item.command) ?? 'Command');
  } else if (runtime.liveCommands?.delete(id)) {
    update(sessionId, (s) => ({ backgroundTasks: s.backgroundTasks?.filter((task) => task.id !== id) }));
  }
}

function onNotification(sessionId: number, n: AcpNotification) {
  const method = str(n.method);
  const p = rec(n.params) ?? {};
  const state = states.get(sessionId);
  if (state) {
    const { children, consumed } = applyCodexSubagentEvent(sessionId, state.threadId, state.subagents, method, p);
    if (children !== state.subagents) update(sessionId, { subagents: children });
    if (consumed) return;
  }
  switch (method) {
    case 'item/started':
    case 'item/completed': {
      const item = rec(p.item);
      const chat = item ? chatItemFor(item) : null;
      const runtime = runtimes.get(sessionId);
      if (item?.type === 'agentMessage' && item.phase == null && chat
        && states.get(sessionId)?.items.some((entry) => entry.id === chat.id && entry.kind === 'progress')) {
        chat.kind = 'progress';
      }
      if (item && runtime) trackCommand(sessionId, runtime, method, item);
      if (chat?.kind === 'user' && runtime?.suppressNextUserMessage) {
        if (method === 'item/completed') runtime.suppressNextUserMessage = false;
        break;
      }
      // `item/started` commonly carries an empty assistant shell; the
      // subsequent deltas own its text, so never let an empty completion
      // replace the streamed content already in the store.
      if (chat?.kind === 'user' && chat.images?.length) {
        if (states.get(sessionId)?.items.some((entry) => entry.id === chat.id)) break;
        const { images, ...user } = chat;
        upsertItem(sessionId, user);
        void imageDataUrlsFor(images).then((previews) => {
          if (previews.length && runtime === runtimes.get(sessionId)
            && states.get(sessionId)?.items.some((entry) => entry.id === user.id)) {
            upsertItem(sessionId, { ...user, images: previews });
          }
        });
      } else if (chat?.kind === 'progress' && !chat.text) {
        // The empty start item supplies the phase before any text deltas arrive.
        // A completion without text can also classify an item that already streamed.
        const text = states.get(sessionId)?.items.find((entry) => entry.id === chat.id)?.text ?? '';
        upsertItem(sessionId, { ...chat, text });
      } else if (chat && (chat.text || (chat.kind !== 'assistant' && chat.kind !== 'reasoning'))) {
        upsertItem(sessionId, chat);
      }
      break;
    }
    case 'item/agentMessage/delta':
      if (str(p.itemId)) appendText(sessionId, str(p.itemId)!, 'assistant', str(p.delta) ?? '');
      break;
    case 'item/reasoning/summaryTextDelta':
      if (str(p.itemId)) appendText(sessionId, str(p.itemId)!, 'reasoning', str(p.delta) ?? '');
      break;
    case 'item/commandExecution/outputDelta': {
      const itemId = str(p.itemId);
      if (!itemId) break;
      update(sessionId, (s) => {
        const at = s.items.findIndex((i) => i.id === itemId);
        if (at < 0) return { items: [...s.items, { id: itemId, kind: 'tool', text: '', toolName: 'shell', toolOutput: str(p.delta) ?? '', toolStatus: 'running' }] };
        const items = s.items.slice();
        items[at] = { ...items[at], toolOutput: (items[at].toolOutput ?? '') + (str(p.delta) ?? '') };
        return { items };
      });
      break;
    }
    case 'remoteControl/status/changed':
      update(sessionId, { remoteControl: str(p.status) === 'connected' });
      break;
    case 'turn/plan/updated':
    case 'codex/event/plan_update': {
      const body = rec(p.msg) ?? p;
      const plan = Array.isArray(body.plan) ? body.plan : Array.isArray(body.entries) ? body.entries : null;
      if (plan && plan.length > 0) {
        const turnId = str(p.turnId) ?? str(body.turnId) ?? runtimes.get(sessionId)?.turnId ?? 'current';
        const explanation = str(body.explanation) ?? str(p.explanation);
        upsertItem(sessionId, {
          id: `plan-${turnId}`,
          kind: 'tool',
          text: explanation ?? '',
          toolName: 'update_plan',
          toolStatus: 'done',
          toolData: { plan, ...(explanation ? { explanation } : {}) },
        });
      }
      break;
    }
    case 'turn/started':
      runtimes.get(sessionId)!.turnId = str(rec(p.turn)?.id);
      update(sessionId, { status: 'working' });
      break;
    case 'turn/completed': {
      const runtime = runtimes.get(sessionId);
      const turn = rec(p.turn);
      const turnStatus = str(turn?.status);
      const wasInterrupted = Boolean(runtime?.interrupted);
      if (runtime) {
        runtime.turnId = null;
        runtime.interrupted = false;
        runtime.suppressNextUserMessage = false;
      }
      const stopped = wasInterrupted || turnStatus === 'interrupted' || turnStatus === 'failed';
      const detail = str(rec(turn?.error)?.message) ?? str(turn?.error) ?? null;
      // A failed turn's reason already arrived as an `error` notice.
      const backgroundTasks = [...(runtime?.liveCommands ?? [])].map(([id, description]) => ({ id, description, command: description }));
      update(sessionId, (s) => ({
        status: 'ready',
        approvals: [],
        backgroundTasks,
        stoppedTurn: stopped
          ? { reason: turnStatus === 'failed' ? 'error' : 'interrupted', detail, at: Date.now() }
          : s.error ? s.stoppedTurn ?? null : null,
      }));
      break;
    }
    case 'error': {
      const message = str(rec(p.error)?.message);
      if (message && p.willRetry !== true) {
        upsertItem(sessionId, { id: `error-${str(p.turnId) ?? Date.now()}`, kind: 'notice', text: message });
        update(sessionId, { status: 'ready', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
      }
      break;
    }
    case 'thread/tokenUsage/updated': {
      const usage = rec(p.tokenUsage);
      const last = rec(usage?.last);
      const total = rec(usage?.total);
      const current = last ?? total;
      const used = typeof current?.totalTokens === 'number' ? current.totalTokens : typeof current?.inputTokens === 'number' ? current.inputTokens : null;
      const window = typeof usage?.modelContextWindow === 'number' ? usage.modelContextWindow : null;
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const contextStats: ContextTokenStats | null = current || total ? {
        inputTokens: num(current?.inputTokens),
        cachedTokens: num(current?.cachedInputTokens),
        outputTokens: num(current?.outputTokens),
        reasoningTokens: num(current?.reasoningOutputTokens),
        sessionTotalTokens: num(total?.totalTokens),
        ...(num(total?.inputTokens) != null && num(total?.outputTokens) != null ? {
          sessionUsage: {
            input: Number(total?.inputTokens), cached: num(total?.cachedInputTokens) ?? 0,
            output: Number(total?.outputTokens),
          },
        } : {}),
      } : null;
      update(sessionId, { contextUsed: used, contextWindow: window, ...(contextStats ? { contextStats } : {}) });
      break;
    }
    default:
      break;
  }
}

function onServerRequest(sessionId: number, r: AcpServerRequest) {
  const p = r.params ?? {};
  if (r.method === 'item/commandExecution/requestApproval' || r.method === 'execCommandApproval') {
    const command = str(p.command) ?? (Array.isArray(p.command) ? (p.command as string[]).join(' ') : null);
    update(sessionId, (s) => ({
      approvals: [...s.approvals, { requestId: r.requestId, kind: 'command', title: 'Run this command?', detail: command ?? str(p.reason) }],
    }));
    return;
  }
  if (r.method === 'item/fileChange/requestApproval' || r.method === 'applyPatchApproval') {
    update(sessionId, (s) => {
      // The request names only the item; its patch says which files.
      const patch = s.items.find((item) => item.id === str(p.itemId))?.toolInput ?? '';
      const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
      return { approvals: [...s.approvals, { requestId: r.requestId, kind: 'fileChange', title: 'Apply these file changes?', detail: files.join('\n') || str(p.reason) }] };
    });
    return;
  }
  if (r.method === 'item/tool/requestUserInput') {
    const questions = parseCodexQuestions(p);
    if (questions) {
      const asked = codexAsk(questions);
      pendingQuestions.set(questionKey(sessionId, r.requestId), { questions, asked });
      update(sessionId, (s) => ({ approvals: [...s.approvals, { requestId: r.requestId, kind: 'other', title: askTitle(asked), detail: null, questions: asked }] }));
      return;
    }
  }
  // Requests the chat can't answer yet are declined, so Codex never waits forever.
  void runtimes.get(sessionId)?.session?.respond(r.requestId, {}, { code: -32601, message: `Spacron can't answer ${r.method} yet` });
}


