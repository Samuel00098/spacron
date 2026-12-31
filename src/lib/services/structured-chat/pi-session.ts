/**
 * Pi's JSONL RPC mode (`pi --mode rpc`) behind the same provider contract.
 * Verified on Windows (2026-11-20): commands are `{type, id}` lines and are
 * answered by `{type: 'response', id, command, success, data}`;
 * `get_state.data.model` is the current model and
 * `get_available_models.data.models` the catalog, where ids repeat across
 * providers.
 */
import { paneWireText, sideQuestionLocked } from '$lib/services/side-chat-context';
import { openAgentSession, stderrTail, withTimeout, type AcpSession } from '$lib/services/acp-transport';
import { accountEnvFor } from '$lib/stores/agentAccounts';
import { askTitle } from './ask';
import { parsePiDialog, piDialogResponse, type PiDialog } from './pi-questions';
import { acpImageBlocks, imageDataUrlsFor } from './attachments';
import { autoCompactDue, autoCompactNotice, resetAutoCompact } from './auto-compact';
import { prepareStructuredVisuals } from './visuals';
import { aboutYouEnv } from '$lib/stores/aboutYou';
import { get } from '$lib/stores/storeCompat';
import { chatAutoAnswerInline } from '$lib/stores/settings';
import type { ContextTokenStats } from '$lib/services/terminal-chat';
import type { StructuredChatProvider } from './provider';
import type { StructuredAccess, StructuredModel } from './codex-session';
import { initialStructuredState, RESUME_TURN_PROMPT, StructuredStateStore } from './state';
import { createCommandTimer, spokenExitCode } from './command-result';
import { createStartGate } from './start-gate';

const piStartGate = createStartGate();
const commandTimer = createCommandTimer();
import { commandRows, setAgentCommands } from '$lib/services/agent-commands';

type Json = Record<string, unknown>;
const str = (value: unknown): string | null => typeof value === 'string' ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

function textFrom(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textFrom).filter(Boolean).join('');
  const row = rec(value);
  return row ? textFrom(row.text ?? row.delta ?? row.content ?? row.output ?? row.message) : '';
}

function assistantTextFrom(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return textFrom(content);
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      const row = rec(block);
      if (!row) return '';
      const blockType = str(row.type);
      if (blockType && blockType !== 'text') return '';
      return str(row.text) ?? '';
    })
    .filter(Boolean)
    .join('');
}

interface PendingRpc {
  resolve: (frame: Json) => void;
  reject: (error: Error) => void;
}

interface PiRuntime {
  session: AcpSession;
  requestId: number;
  responses: Map<string, PendingRpc>;
  /** Pi's session id; published to `threadId` once Pi has persisted the session file. */
  pendingSessionId: string | null;
  exited?: boolean;
  interrupted?: boolean;
  unclean?: boolean;
  failed?: boolean;
}

const stores = new StructuredStateStore();
const sessions = new Map<number, PiRuntime>();

const BASE_PI_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high'];

function piEffortsFor(row: Json): string[] {
  if (row.reasoning !== true) return [];
  const levels = [...BASE_PI_EFFORTS];
  const map = rec(row.thinkingLevelMap);
  if (map) {
    for (const extra of ['xhigh', 'max']) {
      if (extra in map && map[extra] != null) levels.push(extra);
    }
  }
  return levels;
}

/** One Pi catalog entry, keyed `provider/id` so equal ids from two providers stay apart. */
export function piModelRef(row: Json | null): StructuredModel | null {
  const id = str(row?.id);
  if (!row || !id) return null;
  const provider = str(row.provider);
  return {
    id: provider ? `${provider}/${id}` : id,
    label: `${str(row.name) ?? id}${provider ? ` · ${provider}` : ''}`,
    description: null,
    efforts: piEffortsFor(row),
    defaultEffort: null,
    isDefault: false,
  };
}

export function piModelsFrom(raw: unknown): StructuredModel[] {
  return (Array.isArray(raw) ? raw : []).map((entry) => piModelRef(rec(entry))).filter((model): model is StructuredModel => model !== null);
}

function failPending(runtime: PiRuntime, reason: string): void {
  const error = new Error(reason);
  for (const waiter of runtime.responses.values()) waiter.reject(error);
  runtime.responses.clear();
}

function rpcRequest(runtime: PiRuntime, command: string, params: Json): Promise<Json> {
  if (runtime.exited) return Promise.reject(new Error('Pi exited before responding'));
  const id = nextId(runtime);
  const answered = new Promise<Json>((resolve, reject) => {
    runtime.responses.set(id, { resolve, reject });
  });
  void runtime.session.writeRaw(`${JSON.stringify({ type: command, id, ...params })}\n`).catch((error) => {
    const waiter = runtime.responses.get(id);
    if (waiter) {
      runtime.responses.delete(id);
      waiter.reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
  return answered;
}
const activeAssistantIds = new Map<number, string>();
const activeReasoningIds = new Map<number, string>();

function modelListFrom(frame: Json): StructuredModel[] {
  const state = rec(frame.state) ?? frame;
  const raw = state.models ?? state.availableModels ?? rec(state.modelCatalog)?.models;
  if (!Array.isArray(raw)) return [];
  const models: Array<StructuredModel | null> = raw.map((entry): StructuredModel | null => {
    if (typeof entry === 'string') return { id: entry, label: entry, description: null, efforts: [], defaultEffort: null, isDefault: false };
    const row = rec(entry);
    if (!row) return null;
    const id = str(row.id) ?? str(row.model) ?? str(row.value);
    if (!id) return null;
    return { id, label: str(row.name) ?? str(row.displayName) ?? id, description: str(row.description), efforts: [], defaultEffort: null, isDefault: row.isDefault === true };
  });
  return models.filter((entry): entry is StructuredModel => entry !== null);
}

/** Asks Pi to compact once a finished run leaves it over the chosen size. */
function compactIfDue(sessionId: number, runtime: PiRuntime): void {
  const state = stores.get(sessionId);
  if (!state || runtime.unclean || runtime.failed || state.status !== 'ready' || state.approvals.length) return;
  if (!autoCompactDue(sessionId, state.contextUsed)) return;
  stores.upsert(sessionId, autoCompactNotice(sessionId, state.contextUsed!));
  // Working until Pi answers, so a queued follow-up waits for it.
  stores.update(sessionId, { status: 'working' });
  const finish = (error: string | null, used?: number | null) => {
    if (sessions.get(sessionId)?.session !== runtime.session) return;
    stores.update(sessionId, { status: 'ready', ...(used !== undefined ? { contextUsed: used } : {}) });
    if (error) stores.upsert(sessionId, { id: `auto-compact-failed-${Date.now()}`, kind: 'notice', text: `Auto-compact did not work: ${error}` });
  };
  void withTimeout(rpcRequest(runtime, 'compact', {}), 300_000, 'Pi did not finish compacting')
    .then((reply) => {
      if (reply.success === false) return finish(str(reply.error) ?? 'Pi refused.');
      const after = rec(reply.data)?.estimatedTokensAfter;
      finish(null, typeof after === 'number' ? after : null);
    })
    .catch((error) => finish(error instanceof Error ? error.message : String(error)));
}

function nextId(runtime: { requestId: number }): string { runtime.requestId += 1; return `spacron-pi-${Date.now()}-${runtime.requestId}`; }

export function chatItemForPi(frame: Json, fallbackId?: string): import('$lib/services/terminal-chat').TerminalChatItem | null {
  const type = str(frame.type) ?? str(frame.event);
  const id = str(frame.id) ?? str(frame.messageId) ?? fallbackId ?? `pi-${Date.now()}`;
  const message = rec(frame.message);
  const role = str(message?.role);

  if (type === 'message_update') {
    const update = rec(frame.assistantMessageEvent);
    if (update) {
      const updateType = str(update.type);
      if (updateType === 'text_delta') {
        const delta = str(update.delta);
        return delta ? { id, kind: 'assistant', text: delta } : null;
      }
      if (updateType === 'thinking_delta') {
        const delta = str(update.delta);
        return delta ? { id, kind: 'reasoning', text: delta } : null;
      }
      // `text_end`, `thinking_end`, `toolcall_delta`, `start`, `done`, `error`:
      // already streamed via deltas or handled by `message_end` / `tool_execution_*`.
      return null;
    }
    const delta = textFrom(frame.text ?? frame.content ?? frame.delta ?? frame.output);
    return delta ? { id, kind: 'assistant', text: delta } : null;
  }

  if (type === 'message_start' || type === 'message_end') {
    if (role && role !== 'assistant') return null;
    const text = message ? assistantTextFrom(message.content) : textFrom(frame.text ?? frame.content ?? frame.delta ?? frame.output);
    return text ? { id, kind: 'assistant', text } : null;
  }

  if (type === 'message' || type === 'assistant' || type === 'response') {
    if (role && role !== 'assistant') return null;
    const text = textFrom(frame.text ?? frame.content ?? frame.delta ?? frame.output) || assistantTextFrom(message?.content);
    return text ? { id, kind: 'assistant', text } : null;
  }

  if (type === 'tool_start' || type === 'tool_call' || type === 'tool_execution_start') {
    const toolId = str(frame.toolCallId) ?? id;
    return { id: toolId, kind: 'tool', text: '', toolName: str(frame.toolName) ?? str(frame.name) ?? 'tool', toolInput: JSON.stringify(frame.args ?? frame.input ?? {}), toolStatus: 'running' };
  }
  if (type === 'tool_execution_update') {
    const toolId = str(frame.toolCallId) ?? id;
    const toolOutput = textFrom(frame.partialResult ?? frame.result ?? frame.output ?? frame.text ?? frame.content);
    return {
      id: toolId,
      kind: 'tool',
      text: '',
      toolName: str(frame.toolName) ?? str(frame.name) ?? 'tool',
      ...(frame.args !== undefined ? { toolInput: JSON.stringify(frame.args) } : {}),
      ...(toolOutput ? { toolOutput } : {}),
      toolStatus: 'running',
    };
  }
  if (type === 'tool_end' || type === 'tool_result' || type === 'tool_execution_end') {
    const toolId = str(frame.toolCallId) ?? id;
    const toolOutput = textFrom(frame.result ?? frame.output ?? frame.text ?? frame.content);
    const exitCode = frame.isError === true ? spokenExitCode(toolOutput, /Command exited with code (\d+)\s*$/) : null;
    return { id: toolId, kind: 'tool', text: '', toolName: str(frame.toolName) ?? str(frame.name) ?? 'tool', toolOutput, toolStatus: frame.isError === true ? 'error' : 'done', ...(exitCode ? { exitCode } : {}) };
  }
  if (type === 'thinking' || type === 'reasoning' || type === 'thinking_delta') {
    const text = textFrom(frame.text ?? frame.content ?? frame.delta ?? frame.output);
    return text ? { id, kind: 'reasoning', text } : null;
  }
  if (type === 'error' || type === 'agent_error' || type === 'extension_error') {
    const text = textFrom(frame.error ?? frame.message ?? frame.text ?? frame.content);
    return { id, kind: 'notice', text: text || 'Pi reported an error.' };
  }
  return null;
}

async function sendRpc(runtime: PiRuntime, command: string, params: Json): Promise<void> {
  const frame = command === 'prompt'
    ? { type: command, id: nextId(runtime), ...params, streamingBehavior: 'followUp' }
    : { type: command, id: nextId(runtime), ...params };
  await runtime.session.writeRaw(`${JSON.stringify(frame)}\n`);
}

function clearDialogsFor(sessionId: number): void {
  const prefix = `${sessionId}:`;
  for (const key of dialogs.keys()) {
    if (key.startsWith(prefix)) dialogs.delete(key);
  }
}

function publishSessionId(sessionId: number, runtime: PiRuntime): void {
  if (!runtime.pendingSessionId) return;
  const current = stores.get(sessionId);
  if (current && current.threadId !== runtime.pendingSessionId) {
    stores.update(sessionId, { threadId: runtime.pendingSessionId });
  }
}

/** Extension dialogs waiting for an answer, by `sessionId:requestId`. */
const dialogs = new Map<string, PiDialog>();

export const piProvider: StructuredChatProvider = {
  agent: 'pi', label: 'Pi',
  capabilities: {
    rewind: false,
    fork: false,
    rewindMode: 'none',
    forkMode: 'none',
    compact: 'journal-only',
    steering: 'queue',
    contextUsage: false,
    mcp: true,
    subagents: { supported: false, spawn: false, inspectTranscript: false },
    nativeCommands: false,
    supportedAccessModes: ['ask'],
  },
  get: stores.get.bind(stores), subscribe: stores.subscribe.bind(stores),
  start(sessionId, cwd, options = {}) {
    // A second start for a pane joins the one in flight instead of spawning a rival CLI.
    return piStartGate(sessionId, () => sessions.has(sessionId), async () => {
    if (sessions.has(sessionId)) return;
    stores.set(sessionId, initialStructuredState(options.access, stores.get(sessionId) ?? undefined));
    resetAutoCompact(sessionId);
    let tail: ReturnType<typeof stderrTail> | null = null;
    let runtime: PiRuntime | null = null;
    try {
      const accountEnv = await accountEnvFor('pi', options.accountId);
      let identityEnv: Record<string, string> = {};
      try {
        const { chatIdentityEnv, injectMcpConfigForAgent } = await import('$lib/stores/mcpBridge');
        await injectMcpConfigForAgent(
          'pi',
          cwd,
          options.standaloneBrowser ? { standaloneBrowser: options.standaloneBrowser } : undefined,
        );
        identityEnv = await chatIdentityEnv(sessionId);
      } catch {
        // Best-effort: Pi still starts if MCP config sync is unavailable.
      }
      const args = ['--mode', 'rpc', ...(options.resumeId ? ['--session', options.resumeId] : [])];
      const session = await openAgentSession('pi', args, cwd, { ...identityEnv, ...accountEnv, ...await prepareStructuredVisuals(sessionId), ...aboutYouEnv() });
      tail = stderrTail(session);
      const stderr = tail;
      const startedRuntime: PiRuntime = { session, requestId: 0, responses: new Map(), pendingSessionId: options.resumeId ?? null };
      runtime = startedRuntime;
      sessions.set(sessionId, startedRuntime);
      await session.onExit(() => {
        if (sessions.get(sessionId) !== startedRuntime) return;
        startedRuntime.exited = true;
        sessions.delete(sessionId);
        activeAssistantIds.delete(sessionId);
        activeReasoningIds.delete(sessionId);
        clearDialogsFor(sessionId);
        const reason = stderr.text();
        const error = reason ? `Pi stopped: ${reason}` : stores.get(sessionId)?.error ?? 'Pi stopped.';
        failPending(startedRuntime, error);
        stores.update(sessionId, (state) => {
          if (state.status === 'closed') return {};
          return {
            status: 'failed',
            error,
            ...(state.status === 'working' ? { stoppedTurn: { reason: 'error', detail: error, at: Date.now() } } : {}),
          };
        });
      });
      const refreshUsage = (compactAfter: boolean) => {
        // Pi sends no usage on its own; a Pi without this command just reports none.
        void withTimeout(rpcRequest(startedRuntime, 'get_session_stats', {}), 10_000, 'Pi did not report its usage')
          .then((stats) => {
            const data = rec(stats.data);
            const usage = rec(data?.contextUsage);
            if (!usage) return;
            const tokensRec = rec(data?.tokens);
            const costRaw = data?.cost;
            const costNum = typeof costRaw === 'number' ? costRaw : typeof rec(costRaw)?.total === 'number' ? rec(costRaw)!.total as number : null;
            const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
            const contextStats: ContextTokenStats | null = tokensRec || costNum != null ? {
              inputTokens: num(tokensRec?.input),
              outputTokens: num(tokensRec?.output),
              cachedTokens: num(tokensRec?.cacheRead),
              cacheWriteTokens: num(tokensRec?.cacheWrite),
              sessionTotalTokens: num(tokensRec?.total),
              ...(num(tokensRec?.input) != null && num(tokensRec?.output) != null ? {
                sessionUsage: {
                  input: Number(tokensRec?.input) + (num(tokensRec?.cacheRead) ?? 0) + (num(tokensRec?.cacheWrite) ?? 0),
                  cached: num(tokensRec?.cacheRead) ?? 0,
                  output: Number(tokensRec?.output),
                },
              } : {}),
              cost: costNum != null ? { amount: costNum, currency: 'USD' } : null,
            } : null;
            stores.update(sessionId, {
              contextUsed: typeof usage.tokens === 'number' ? usage.tokens : null,
              contextWindow: typeof usage.contextWindow === 'number' ? usage.contextWindow : null,
              ...(contextStats ? { contextStats } : {}),
            });
            // Only once settled: earlier events can arrive while Pi is still working.
            if (compactAfter) compactIfDue(sessionId, startedRuntime);
          })
          .catch(() => {});
      };
      const handleFrame = (frame: Json) => {
        const type = (str(frame.type) ?? str(frame.event) ?? '').toLowerCase();
        if (type === 'response') {
          const id = str(frame.id);
          const waiter = id ? startedRuntime.responses.get(id) : undefined;
          if (waiter) { startedRuntime.responses.delete(id!); waiter.resolve(frame); return; }
          if (str(frame.command) === 'prompt') {
            if (frame.success === false) {
              startedRuntime.interrupted = false;
              startedRuntime.unclean = true;
              startedRuntime.failed = true;
              const message = str(frame.error) ?? 'Pi rejected the prompt.';
              stores.update(sessionId, {
                status: 'ready',
                error: message,
                stoppedTurn: { reason: 'error', detail: message, at: Date.now() },
              });
            } else if (str(rec(frame.data)?.disposition) === 'handled') {
              startedRuntime.interrupted = false;
              stores.update(sessionId, { status: 'ready', approvals: [], stoppedTurn: null });
            }
          }
          return;
        }
        if (type === 'extension_ui_request') {
          const dialog = parsePiDialog(frame);
          if (dialog === 'cancel') {
            void startedRuntime.session.writeRaw(`${JSON.stringify({ type: 'extension_ui_response', id: frame.id, cancelled: true })}\n`).catch(() => undefined);
            stores.update(sessionId, { error: 'A Pi extension asked for typed input, which this chat can\'t collect yet, so it was cancelled.' });
          } else if (dialog) {
            dialogs.set(`${sessionId}:${dialog.id}`, dialog);
            const asked = [{ header: dialog.message ? dialog.title : null, text: dialog.message ?? dialog.title, options: dialog.options.map((o) => ({ ...o, description: null })), multiple: false, allowOther: false }];
            stores.update(sessionId, (state) => ({
              approvals: [...state.approvals, { requestId: dialog.id, kind: 'other', title: askTitle(asked), detail: null, questions: asked }],
            }));
          }
          return;
        }
        if (type === 'thinking_level_changed') {
          const level = str(frame.level);
          if (level) stores.update(sessionId, { effort: level });
          return;
        }
        if (type === 'auto_retry_end' && frame.success === false) {
          const finalError = str(frame.finalError);
          if (finalError) {
            startedRuntime.failed = true;
            stores.upsert(sessionId, { id: `pi-${sessionId}-retry-error-${Date.now()}`, kind: 'notice', text: finalError });
          }
          return;
        }
        const isConfirm = type === 'confirmation' || type === 'permission_request' || type === 'confirm' || type === 'approval_request' || (type === 'request' && /confirm|permission/i.test(str(frame.subtype) ?? ''));
        if (isConfirm) {
          const reqId = str(frame.requestId) ?? str(frame.id) ?? `pi-${sessionId}-req-${Date.now()}`;
          const tool = str(frame.tool) ?? str(frame.toolName) ?? str(frame.tool_name) ?? str(frame.name) ?? 'tool';
          const access = stores.get(sessionId)?.access ?? 'ask';
          const autoAnswer = get(chatAutoAnswerInline);
          const isRead = /read|view|list|glob|grep|search/i.test(tool);
          const isWrite = /edit|write|create|replace/i.test(tool);
          if (sideQuestionLocked(sessionId) && (!isRead || isWrite)) {
            void startedRuntime.session.writeRaw(`${JSON.stringify({ type: 'response', id: reqId, confirmed: false, decision: 'decline', success: false })}\n`).catch(() => undefined);
            return;
          }
          const canAuto = access === 'full-access'
            || (access === 'auto' && (isRead || isWrite))
            || (autoAnswer && isRead);
          if (canAuto) {
            void startedRuntime.session.writeRaw(`${JSON.stringify({
              type: 'response',
              id: reqId,
              confirmed: true,
              decision: 'accept',
              success: true,
            })}\n`).catch(() => undefined);
            return;
          }
          stores.update(sessionId, (state) => ({
            approvals: [...state.approvals, {
              requestId: reqId,
              kind: /bash|shell|command|exec/i.test(tool) ? 'command' : /edit|write|file/i.test(tool) ? 'fileChange' : 'other',
              title: str(frame.title) ?? str(frame.message) ?? `Pi wants to use ${tool}`,
              detail: str(frame.command) ?? str(frame.detail) ?? str(frame.description) ?? (frame.args ? JSON.stringify(frame.args) : null),
            }],
          }));
          return;
        }
        const messageRec = rec(frame.message);
        const messageRole = str(messageRec?.role);
        // Pi flushes its session file on the first user/assistant message; only
        // then is `--session <id>` resumable across a restart.
        if (type === 'message_end' && (messageRole === 'user' || messageRole === 'assistant')) {
          publishSessionId(sessionId, startedRuntime);
        }
        // A failed reply still settles; a retry that works clears this again.
        if (type === 'message_end' && messageRole === 'assistant') {
          const errMsg = str(messageRec?.errorMessage);
          startedRuntime.failed = Boolean(errMsg);
          if (errMsg && str(messageRec?.stopReason) === 'error') {
            stores.upsert(sessionId, { id: `pi-${sessionId}-err-${Date.now()}`, kind: 'notice', text: errMsg });
          }
        }
        const updateType = str(rec(frame.assistantMessageEvent)?.type);
        const streaming = type === 'message_update' || type === 'assistant_delta' || type === 'text_delta' || type === 'thinking_delta';
        const isReasoningDelta = type === 'thinking_delta' || (type === 'message_update' && updateType === 'thinking_delta');
        let fallbackId: string | undefined;
        if (streaming) {
          if (isReasoningDelta) {
            fallbackId = activeReasoningIds.get(sessionId) ?? `pi-${sessionId}-reasoning-${Date.now()}`;
            activeReasoningIds.set(sessionId, fallbackId);
          } else {
            fallbackId = activeAssistantIds.get(sessionId) ?? `pi-${sessionId}-assistant-${Date.now()}`;
            activeAssistantIds.set(sessionId, fallbackId);
          }
        } else if (type === 'message_end' && messageRole === 'assistant') {
          // Reconcile the streamed assistant bubble in place instead of duplicating it.
          fallbackId = activeAssistantIds.get(sessionId);
        }
        const item = chatItemForPi(frame, fallbackId);
        if (item) {
          if (streaming && (item.kind === 'assistant' || item.kind === 'reasoning')) stores.append(sessionId, item.id, item.kind, item.text);
          else {
            if (item.kind === 'tool' && item.toolName === 'bash') {
              if (item.toolStatus === 'running') commandTimer.start(sessionId, item.id);
              else {
                const durationMs = commandTimer.finish(sessionId, item.id);
                if (durationMs) item.durationMs = durationMs;
              }
            }
            stores.upsert(sessionId, item);
          }
        }
        if (type === 'message_end' && messageRole === 'assistant') {
          activeAssistantIds.delete(sessionId);
          activeReasoningIds.delete(sessionId);
        }
        const models = modelListFrom(frame);
        if (models.length) stores.update(sessionId, { models, model: stores.get(sessionId)?.model && models.some((model) => model.id === stores.get(sessionId)?.model) ? stores.get(sessionId)?.model : models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null });
        if (streaming || type === 'agent_start' || type === 'turn_start' || type === 'tool_start' || type === 'tool_call' || type === 'tool_execution_start' || type === 'tool_execution_update') {
          stores.update(sessionId, { status: 'working' });
        }
        if (type === 'turn_end') {
          activeAssistantIds.delete(sessionId);
          activeReasoningIds.delete(sessionId);
          refreshUsage(false);
        }
        if (['agent_settled', 'idle', 'response_end'].includes(type)) {
          activeAssistantIds.delete(sessionId);
          activeReasoningIds.delete(sessionId);
          const wasInterrupted = Boolean(startedRuntime.interrupted);
          startedRuntime.interrupted = false;
          stores.update(sessionId, {
            status: 'ready',
            approvals: [],
            stoppedTurn: wasInterrupted ? { reason: 'interrupted', detail: null, at: Date.now() } : null,
          });
          refreshUsage(type === 'agent_settled');
        }
        if (type === 'error' || type === 'agent_error') {
          startedRuntime.interrupted = false;
          startedRuntime.unclean = true;
          const message = textFrom(frame.error ?? frame.message ?? frame) || 'Pi reported an error.';
          stores.update(sessionId, {
            status: 'ready',
            error: message,
            stoppedTurn: { reason: 'error', detail: message, at: Date.now() },
          });
        }
      };
      await session.onNotification(handleFrame);
      await session.onRawLine((line) => { try { handleFrame(JSON.parse(line) as Json); } catch { /* diagnostics are not chat frames */ } });
      // Ready only once Pi has answered: a process that started but can't
      // serve RPC must not look connected.
      const state = await withTimeout(rpcRequest(startedRuntime, 'get_state', {}), 30_000, 'Pi did not answer get_state');
      if (state.success === false) throw new Error(str(state.error) ?? 'Pi refused get_state');
      const stateData = rec(state.data);
      const current = piModelRef(rec(stateData?.model));
      const stateSessionId = str(stateData?.sessionId);
      const messageCount = typeof stateData?.messageCount === 'number' ? stateData.messageCount : 0;
      startedRuntime.pendingSessionId = stateSessionId ?? options.resumeId ?? null;
      // Pi only creates its `.jsonl` file once a message is written. Reporting
      // an unsaved id causes `--session <id>` to fail with exit 1 on restart.
      const persistedThreadId = options.resumeId
        ? (stateSessionId ?? options.resumeId)
        : (messageCount > 0 ? stateSessionId : null);
      let models: StructuredModel[] = [];
      try {
        const listed = await withTimeout(rpcRequest(startedRuntime, 'get_available_models', {}), 30_000, 'Pi did not list its models');
        models = piModelsFrom(rec(listed.data)?.models ?? listed.data);
      } catch {
        // The catalog is optional; the current model still shows.
      }
      if (startedRuntime.exited || sessions.get(sessionId) !== startedRuntime) return;
      if (current && !models.some((model) => model.id === current.id)) models.unshift(current);
      // Pi's own slash commands, for the chat's `/` menu. Optional, so it never delays the chat.
      void withTimeout(rpcRequest(startedRuntime, 'get_commands', {}), 30_000, 'Pi did not list its commands')
        .then((listed) => setAgentCommands('pi', cwd, commandRows(rec(listed.data)?.commands)))
        .catch(() => {});
      stores.update(sessionId, { status: 'ready', error: null, threadId: persistedThreadId, models, model: current?.id ?? models[0]?.id ?? null, effort: str(stateData?.thinkingLevel) ?? null });
    } catch (error) {
      if (runtime && sessions.get(sessionId) === runtime) {
        runtime.exited = true;
        sessions.delete(sessionId);
        activeAssistantIds.delete(sessionId);
        activeReasoningIds.delete(sessionId);
        clearDialogsFor(sessionId);
        failPending(runtime, error instanceof Error ? error.message : String(error));
        await runtime.session.close().catch(() => undefined);
      }
      const message = error instanceof Error ? error.message : String(error);
      const reason = tail?.text();
      stores.update(sessionId, { status: 'failed', error: reason && !message.includes(reason) ? `${message}: ${reason}` : message });
    }
    });
  },
  async send(sessionId, text, images = []) {
    const runtime = sessions.get(sessionId);
    if (!runtime || (!text.trim() && !images.length)) return;
    const previews = await imageDataUrlsFor(images);
    if (previews.length !== images.length) {
      stores.update(sessionId, { status: 'ready', error: 'Could not read an attached image.' });
      return;
    }
    const imageBlocks = acpImageBlocks(previews).map((image) => ({ type: 'image', ...image }));
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    runtime.interrupted = false;
    runtime.unclean = false;
    runtime.failed = false;
    stores.upsert(sessionId, { id: `user-${Date.now()}`, kind: 'user', text, ...(previews.length ? { images: previews } : {}) });
    stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
    const wire = paneWireText(sessionId, text);
    await sendRpc(runtime, 'prompt', { message: wire.text, ...(imageBlocks.length ? { images: imageBlocks } : {}) });
    wire.sent();
  },
  async resumeTurn(sessionId) {
    const runtime = sessions.get(sessionId);
    if (!runtime) return;
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    runtime.interrupted = false;
    runtime.unclean = false;
    runtime.failed = false;
    stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
    try {
      await sendRpc(runtime, 'prompt', { message: RESUME_TURN_PROMPT });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stores.update(sessionId, { status: 'ready', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
    }
  },
  async interrupt(sessionId) {
    const runtime = sessions.get(sessionId);
    if (runtime) {
      runtime.interrupted = true;
      runtime.unclean = true;
      await sendRpc(runtime, 'abort', {});
    }
  },
  setModel(sessionId, model) {
    const runtime = sessions.get(sessionId);
    stores.update(sessionId, { model });
    // Model ids repeat across providers, so the catalog id is `provider/id`.
    const slash = model.indexOf('/');
    if (runtime) void sendRpc(runtime, 'set_model', slash > 0 ? { provider: model.slice(0, slash), modelId: model.slice(slash + 1) } : { model });
  },
  setEffort(sessionId, effort) { const runtime = sessions.get(sessionId); stores.update(sessionId, { effort }); if (runtime) void sendRpc(runtime, 'set_thinking_level', { level: effort }); },
  setAccess(sessionId, access: StructuredAccess) {
    const runtime = sessions.get(sessionId);
    stores.update(sessionId, { access });
    if (runtime) {
      void sendRpc(runtime, 'set_access', { access }).catch(() => undefined);
      void sendRpc(runtime, 'set_permission_mode', { mode: access === 'full-access' ? 'yolo' : access === 'auto' ? 'auto' : 'ask' }).catch(() => undefined);
    }
  },
  async answerApproval(sessionId, requestId, decision, _optionId, answers) {
    const runtime = sessions.get(sessionId);
    const dialogKey = `${sessionId}:${requestId}`;
    const dialog = dialogs.get(dialogKey);
    if (dialog) {
      dialogs.delete(dialogKey);
      stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
      await runtime?.session.writeRaw(`${JSON.stringify(piDialogResponse(dialog, decision === 'decline' ? undefined : answers?.[0]?.optionIds[0]))}\n`).catch(() => undefined);
      return;
    }
    stores.update(sessionId, (state) => ({
      approvals: state.approvals.filter((approval) => approval.requestId !== requestId),
    }));
    if (!runtime) return;
    const confirmed = decision !== 'decline';
    await runtime.session.writeRaw(`${JSON.stringify({
      type: 'response',
      id: String(requestId),
      confirmed,
      decision,
      success: confirmed,
    })}\n`).catch(() => undefined);
  },
  async close(sessionId) {
    const runtime = sessions.get(sessionId);
    sessions.delete(sessionId);
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    clearDialogsFor(sessionId);
    if (runtime) {
      runtime.exited = true;
      failPending(runtime, 'Pi session closed');
    }
    commandTimer.forget(sessionId);
    stores.delete(sessionId);
    await runtime?.session.close().catch(() => undefined);
  },
  models: (sessionId) => stores.get(sessionId)?.models ?? [],
  conversationId: (sessionId) => stores.get(sessionId)?.threadId ?? null,
  subagents: (sessionId) => stores.get(sessionId)?.subagents ?? [],
};
