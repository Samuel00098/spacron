/**
 * Claude Code's native structured transport: stream-json over stdin/stdout
 * (the same `-p --input-format stream-json` protocol the Agent SDK drives).
 *
 * Verified against Claude Code 2.1.329 on Windows (2026-11-20):
 * - `initialize` is a `control_request`; its response has `models` (with
 *   `value`, `displayName`, `supportedEffortLevels`) but no session id. The
 *   id arrives on every stdout frame as `session_id`.
 * - A session with no completed turn is not saved, so `--resume <id>` on it
 *   exits with "No conversation found with session ID". The conversation id is
 *   therefore only reported (and resumable) after the first turn completes.
 * - Without `--permission-prompt-tool stdio`, tool permission prompts are
 *   denied silently in print mode; with it they arrive as `can_use_tool`
 *   control requests, answered with `{behavior, updatedInput | message}`.
 */
import { ensureClaudeOrchestratorSkill } from '$lib/services/orchestrator/orchestrator-brief';
import { paneContextDelivered, paneWireText, sideQuestionLocked } from '$lib/services/side-chat-context';
import { openAgentSession, stderrTail, withTimeout, type AcpNotification, type AcpSession } from '$lib/services/acp-transport';
import { accountEnvFor } from '$lib/stores/agentAccounts';
import { imageDataUrlsFor, parseImageDataUrl } from './attachments';
import { prepareStructuredVisuals } from './visuals';
import { aboutYouEnv } from '$lib/stores/aboutYou';
import { todoToolEnv } from '$lib/services/agent-todo-tools';
import { tokenSaverEnv } from '$lib/services/token-limits';
import { get } from '$lib/stores/storeCompat';
import { autoAllowsDesktopTool } from '$lib/services/desktop-tool-approval';
import { agentRemoteControl, chatAutoAnswerInline, claudeMcpOff } from '$lib/stores/settings';
import { remoteControlWanted, remoteUserText } from './claude-remote';
import type { ContextTokenStats, TerminalChatItem } from '$lib/services/terminal-chat';
import type { StructuredChatProvider, StructuredSubagentSession } from './provider';
import type { StructuredAccess, StructuredModel } from './codex-session';
import { initialStructuredState, RESUME_TURN_PROMPT, StructuredStateStore, withoutApproval } from './state';
import { allAnswered, answerLabels, askTitle, type AskAnswer, type AskQuestion } from './ask';
import { answeredInput, isAskUserQuestion, parseAskUserQuestion, type ClaudeQuestion } from './claude-questions';
import type { StructuredApproval, StructuredBackgroundTask } from './codex-session';
import { createStartGate } from './start-gate';

type Json = Record<string, unknown>;
const str = (value: unknown): string | null => typeof value === 'string' ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

function textFrom(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textFrom).filter(Boolean).join('');
  const row = rec(value);
  return row ? textFrom(row.text ?? row.delta ?? row.content ?? row.output ?? row.message) : '';
}

const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const INITIALIZE_TIMEOUT_MS = 60_000;

function claudeAsk(questions: ClaudeQuestion[]): AskQuestion[] {
  return questions.map((q) => ({
    header: q.header,
    text: q.question,
    options: q.options.map((o, i) => ({ id: String(i), label: o.label, description: o.description })),
    multiple: q.multiSelect,
    allowOther: true,
  }));
}

interface Runtime {
  automaticCompact?: boolean;
  session: AcpSession;
  cwd: string;
  requestId: number;
  /** Claude's session id from its frames; reported once a turn has completed. */
  pendingSessionId: string | null;
  controls: Map<string, { resolve: (frame: Json) => void; reject: (error: Error) => void }>;
  /** Tool input per permission request, echoed back as `updatedInput`. */
  permissionInputs: Map<string, { input: Json; suggestions: unknown }>;
  /** `AskUserQuestion` requests waiting for the user. */
  questions: Map<string, { input: Json; asked: AskQuestion[] }>;
  stderr: ReturnType<typeof stderrTail>;
  exited: boolean;
  interrupted?: boolean;
  /** Ids of messages sent from here, to tell them from ones typed on the phone. */
  sentHere: Set<string>;
  /** Output files and commands captured for live background tasks. */
  backgroundTaskMeta: Map<string, { outputFile?: string; command?: string }>;
  remote?: boolean;
  /** The question-only deny rules are in force. */
  questionOnly?: boolean;
}

const stores = new StructuredStateStore();
const sessions = new Map<number, Runtime>();

function nextId(runtime: Runtime): string {
  runtime.requestId += 1;
  return `spacron-claude-${Date.now()}-${runtime.requestId}`;
}

function permissionMode(access: StructuredAccess | undefined): string | null {
  if (access === 'full-access') return 'bypassPermissions';
  if (access === 'auto') return 'acceptEdits';
  return null;
}

/** The CLI arguments for a structured Claude session. Exported for tests. */
export function claudeArgs(options: { effort?: string | null; resumeId?: string | null; access?: StructuredAccess; forkSession?: boolean; resumeAt?: string | null; mcpConfigPath?: string | null }): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    // Echoes user messages, which is how ones typed on the phone show up here.
    '--replay-user-messages',
    '--permission-prompt-tool', 'stdio',
    // Lets "Full access" be switched on later in the session; it is not
    // enabled by this flag alone.
    '--allow-dangerously-skip-permissions',
  ];
  const mode = permissionMode(options.access);
  if (mode) args.push('--permission-mode', mode);
  if (options.effort && CLAUDE_EFFORTS.has(options.effort)) args.push('--effort', options.effort);
  if (options.resumeId) args.push('--resume', options.resumeId);
  // A new session id with the resumed history; the source stays untouched.
  if (options.resumeId && options.forkSession) args.push('--fork-session');
  if (options.resumeId && options.forkSession && options.resumeAt) args.push('--resume-session-at', options.resumeAt);
  if (options.mcpConfigPath) args.push('--mcp-config', options.mcpConfigPath);
  return args;
}

/**
 * Claude's `get_context_usage` control response (seen live, 2026-11-21):
 * `{ categories: [{ name, tokens, kind: 'used'|'deferred'|'buffer'|'free' }],
 * totalTokens, maxTokens }`. Only the categories that really occupy the window
 * are listed; deferred, buffer and free space are not "used".
 */
export function contextUsageFrom(response: unknown): { contextUsed: number; contextWindow: number | null; contextBreakdown: { name: string; tokens: number }[] } | null {
  const r = rec(response);
  const total = typeof r?.totalTokens === 'number' ? r.totalTokens : null;
  if (total == null) return null;
  const categories = Array.isArray(r?.categories) ? r.categories : [];
  const breakdown = categories.flatMap((entry) => {
    const c = rec(entry);
    return c && c.kind === 'used' && typeof c.name === 'string' && typeof c.tokens === 'number' && c.tokens > 0 ? [{ name: c.name, tokens: c.tokens }] : [];
  });
  return { contextUsed: total, contextWindow: typeof r?.maxTokens === 'number' ? r.maxTokens : null, contextBreakdown: breakdown };
}

/**
 * The conversation size one `assistant` frame was answered with: the prompt of
 * that one model call. The `result` frame's usage is no use for this, as it adds
 * up every call in the turn. Null for a subagent's call, which has its own context.
 */
export function promptTokensFrom(frame: unknown): number | null {
  const value = rec(frame);
  if (!value || value.type !== 'assistant' || value.parent_tool_use_id) return null;
  const usage = rec(rec(value.message)?.usage);
  if (!usage) return null;
  const used = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((sum, key) => sum + (typeof usage[key] === 'number' ? usage[key] as number : 0), 0);
  return used > 0 ? used : null;
}

export function modelFrom(raw: unknown): StructuredModel | null {
  if (typeof raw === 'string') return { id: raw, label: raw, description: null, efforts: [], defaultEffort: null, isDefault: false };
  const row = rec(raw);
  if (!row) return null;
  const id = str(row.value) ?? str(row.id) ?? str(row.model);
  if (!id) return null;
  const rawEfforts = row.supportedEffortLevels ?? row.efforts ?? row.reasoningEfforts ?? rec(row.options)?.effort;
  const efforts = Array.isArray(rawEfforts)
    ? rawEfforts.map((item) => str(rec(item)?.value) ?? str(rec(item)?.id) ?? str(item)).filter((item): item is string => !!item)
    : [];
  return {
    id,
    label: str(row.displayName) ?? str(row.name) ?? id,
    description: str(row.description),
    efforts: row.supportsEffort === false ? [] : efforts,
    defaultEffort: str(row.defaultEffort) ?? str(row.defaultReasoningEffort),
    isDefault: row.isDefault === true || id === 'default',
    supportsFast: row.supportsFastMode === true,
  };
}

function toolSummary(name: string | null, input: Json): string {
  const pick = str(input.command) ?? str(input.file_path) ?? str(input.path) ?? str(input.pattern) ?? str(input.url) ?? str(input.description);
  return pick ? pick.slice(0, 400) : name ?? '';
}

/**
 * `/compact` answers "Compacted" followed by a line for each of the user's own
 * PreCompact/PostCompact hooks. Hooks that worked are not news; failures stay.
 */
function withoutCompactHooks(text: string | undefined): string | undefined {
  if (!text?.startsWith('Compacted')) return text;
  const kept = text.replace(/\s*(?:Pre|Post)Compact \[[^\n]*\] completed successfully(?:: [^\n]*)?/g, '').trim();
  return kept === 'Compacted' ? 'Conversation compacted.' : kept;
}

/**
 * Map one Claude stream-json frame to chat items. An assistant frame can hold
 * text, thinking and tool calls together; a user frame carries tool results.
 */
export function chatItemsForClaude(frame: Json, automaticCompact = false): TerminalChatItem[] {
  const type = str(frame.type);
  const message = rec(frame.message);
  const id = str(frame.uuid) ?? str(message?.id) ?? `claude-${Date.now()}`;
  const content = Array.isArray(message?.content) ? message.content.map(rec).filter((part): part is Json => part !== null) : [];
  const items: TerminalChatItem[] = [];

  if (type === 'assistant') {
    content.forEach((part, index) => {
      const partType = str(part.type);
      const partId = content.length > 1 ? `${id}-${index}` : id;
      if (partType === 'text' && str(part.text)?.trim()) items.push({ id: partId, kind: 'assistant', text: str(part.text)! });
      else if (partType === 'thinking' && str(part.thinking)?.trim()) items.push({ id: partId, kind: 'reasoning', text: str(part.thinking)! });
      else if (partType === 'tool_use') {
        const input = rec(part.input) ?? {};
        const name = str(part.name) ?? 'tool';
        const isSubagent = name.toLowerCase() === 'agent' || name.toLowerCase() === 'task' || 'subagent_type' in input || 'subagentType' in input;
        const subagentId = isSubagent ? str(part.id) ?? `sub-${Date.now()}` : undefined;
        items.push({ id: str(part.id) ?? partId, kind: 'tool', text: toolSummary(name, input), toolName: name, toolInput: JSON.stringify(input), toolData: input, toolStatus: 'running', subagentId });
      }
    });
    if (!content.length) {
      const text = textFrom(message?.content);
      if (text) items.push({ id, kind: 'assistant', text });
    }
    return items;
  }

  if (type === 'user') {
    // What a shell command changed on disk, reported beside its result.
    const shellDiff = content.filter((part) => str(part.type) === 'tool_result').length === 1
      ? rec(rec(frame.tool_use_result)?.bashEditDiff) : null;
    for (const part of content) {
      if (str(part.type) === 'tool_result' && str(part.tool_use_id)) {
        const exitCode = part.is_error === true ? /^Exit code (\d+)/.exec(textFrom(part.content))?.[1] : undefined;
        items.push({
          id: str(part.tool_use_id)!,
          kind: 'tool',
          text: '',
          toolOutput: textFrom(part.content) || null,
          toolStatus: part.is_error === true ? 'error' : 'done',
          ...(exitCode ? { exitCode: Number(exitCode) } : {}),
          ...(shellDiff ? { toolData: { bashEditDiff: shellDiff } } : {}),
        });
      }
    }
    // Output of a local slash command (`/cost`, `/context`…) comes back as a
    // user frame wrapped in tags; show it as the command's reply.
    const text = typeof message?.content === 'string' ? message.content : '';
    const local = withoutCompactHooks(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(text)?.[1]?.trim());
    if (local && !(automaticCompact && local === 'Conversation compacted.')) items.push({ id, kind: 'command-output', text: local });
    return items;
  }

  if (type === 'result' && (frame.is_error === true || (str(frame.subtype) && str(frame.subtype) !== 'success'))) {
    const reason = textFrom(frame.result) || (Array.isArray(frame.errors) ? frame.errors.map(textFrom).join('\n') : '') || 'Claude could not finish this turn.';
    items.push({ id, kind: 'notice', text: reason });
  }
  return items;
}

/**
 * Claude's own subagent, from its tool call or that call's result. The agent is
 * always Claude: the tool is named `Agent`, which is also Cursor's command. A
 * result frame carries no input, so what the call said is kept from `previous`.
 */
export function claudeSubagentFrom(
  parentSessionId: number,
  id: string,
  item: Pick<TerminalChatItem, 'toolData' | 'toolStatus' | 'toolOutput'>,
  previous?: StructuredSubagentSession,
): StructuredSubagentSession {
  const input = rec(item.toolData) ?? {};
  const ended = item.toolStatus === 'done' || item.toolStatus === 'error';
  return {
    id,
    parentSessionId,
    agent: 'claude',
    name: str(input.name) ?? str(input.subagent_type) ?? str(input.subagentType) ?? previous?.name,
    model: str(input.model) ?? previous?.model,
    assignment: str(input.description) ?? str(input.prompt) ?? previous?.assignment ?? 'Subagent',
    status: item.toolStatus === 'error' ? 'failed' : item.toolStatus === 'done' ? 'completed' : 'running',
    output: item.toolOutput ?? undefined,
    startedAt: previous?.startedAt ?? Date.now(),
    ...(ended ? { completedAt: Date.now() } : {}),
  };
}

/** Single-item form kept for callers that only need the first item. */
export function chatItemForClaude(frame: Json): TerminalChatItem | null {
  return chatItemsForClaude(frame)[0] ?? null;
}

function ownMessageId(runtime: Runtime): string {
  const id = crypto.randomUUID();
  runtime.sentHere.add(id);
  return id;
}

function failControls(runtime: Runtime, error: Error): void {
  for (const pending of runtime.controls.values()) pending.reject(error);
  runtime.controls.clear();
}

async function control(sessionId: number, subtype: string, request: Json = {}, timeoutMs = 120_000): Promise<Json> {
  const runtime = sessions.get(sessionId);
  if (!runtime || runtime.exited) throw new Error('Claude is not running');
  const requestId = nextId(runtime);
  const pending = new Promise<Json>((resolve, reject) => runtime.controls.set(requestId, { resolve, reject }));
  await runtime.session.writeRaw(`${JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype, ...request } })}\n`);
  try {
    return await withTimeout(pending, timeoutMs, `Claude did not answer ${subtype}`);
  } finally {
    runtime.controls.delete(requestId);
  }
}

/** Best effort: a chat works the same when Remote Control cannot be had. */
async function setRemoteControl(sessionId: number, enabled: boolean): Promise<void> {
  const runtime = sessions.get(sessionId);
  if (!runtime || runtime.exited || Boolean(runtime.remote) === enabled) return;
  runtime.remote = enabled;
  const name = runtime.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  try {
    await control(sessionId, 'remote_control', enabled ? { enabled, name: `Spacron · ${name || 'chat'}` } : { enabled });
    if (sessions.get(sessionId) === runtime) stores.update(sessionId, { remoteControl: enabled });
  } catch (error) {
    runtime.remote = !enabled;
    if (sessions.get(sessionId) !== runtime || runtime.exited) return;
    const reason = error instanceof Error ? error.message : String(error);
    console.warn('[claude] Remote Control:', reason);
    void import('$lib/stores/notification')
      .then(({ showToast }) => showToast(`Claude remote control is unavailable: ${reason}`, 'warning', 8000))
      .catch(() => undefined);
  }
}

function offEverywhere(): string[] {
  try { return get(claudeMcpOff) ?? []; } catch { return []; }
}

// The Settings switch applies to chats already open.
let watchingRemoteSetting = false;
function watchRemoteSetting(): void {
  if (watchingRemoteSetting) return;
  watchingRemoteSetting = true;
  try {
    agentRemoteControl.subscribe((settings) => {
      for (const id of sessions.keys()) void setRemoteControl(id, remoteControlWanted('claude', settings));
    });
  } catch { /* settings are not available outside the app */ }
}

type ClaudeStartOptions = { access?: StructuredAccess; resumeId?: string | null; model?: string | null; effort?: string | null; accountId?: string | null; forkSession?: boolean; resumeAt?: string | null; standaloneBrowser?: { ownerId: string; label?: string } };
const claudeStartGate = createStartGate();
/** A second start for a pane joins the one in flight instead of spawning a rival CLI. */
function start(sessionId: number, cwd: string, options: ClaudeStartOptions = {}): Promise<void> {
  return claudeStartGate(sessionId, () => {
    const existing = sessions.get(sessionId);
    return Boolean(existing && !existing.exited);
  }, () => startSession(sessionId, cwd, options));
}

async function startSession(sessionId: number, cwd: string, options: ClaudeStartOptions): Promise<void> {
  const active = sessions.get(sessionId);
  if (active && !active.exited) return;
  if (active) {
    sessions.delete(sessionId);
    await active.session.close().catch(() => undefined);
  }
  watchRemoteSetting();
  const previous = stores.get(sessionId);
  stores.set(sessionId, initialStructuredState(options.access, previous ?? undefined));
  const access = options.access ?? previous?.access ?? 'ask';
  const targetEffort = options.effort ?? previous?.effort ?? null;
  let runtime: Runtime | null = null;
  try {
    const accountEnv = await accountEnvFor('claude', options.accountId ?? null);
    await ensureClaudeOrchestratorSkill(cwd);
    let mcpConfigPath: string | null = null;
    let mcpEnv: Record<string, string> = {};
    try {
      const { chatIdentityEnv, claudeMcpConfigPath, BROWSER_STARTUP_TIMEOUT_MS, BROWSER_TOOL_TIMEOUT_MS } = await import('$lib/stores/mcpBridge');
      mcpConfigPath = await claudeMcpConfigPath(
        cwd,
        sessionId,
        options.standaloneBrowser ? { standaloneBrowser: options.standaloneBrowser } : undefined,
      );
      mcpEnv = {
        MCP_TIMEOUT: String(BROWSER_STARTUP_TIMEOUT_MS),
        MCP_TOOL_TIMEOUT: String(BROWSER_TOOL_TIMEOUT_MS),
        ...await chatIdentityEnv(sessionId),
      };
    } catch {
      // Best-effort: Claude still starts if MCP config preparation is unavailable.
    }
    const session = await openAgentSession('claude', claudeArgs({ effort: targetEffort, resumeId: options.resumeId ?? null, access, forkSession: options.forkSession, resumeAt: options.resumeAt, mcpConfigPath }), cwd, { ...mcpEnv, ...accountEnv, ...await prepareStructuredVisuals(sessionId), ...aboutYouEnv(), ...todoToolEnv('claude'), ...tokenSaverEnv('claude') });
    runtime = {
      session,
      cwd,
      requestId: 0,
      sentHere: new Set(),
      // A fork has no id of its own yet: reporting the source's would alias it.
      pendingSessionId: options.forkSession ? null : options.resumeId ?? null,
      controls: new Map(),
      permissionInputs: new Map(),
      questions: new Map(),
      backgroundTaskMeta: new Map(),
      stderr: stderrTail(session),
      exited: false,
    };
    sessions.set(sessionId, runtime);
    const current = runtime;
    await session.onNotification((notification) => onFrame(sessionId, notification));
    await session.onRawLine((line) => {
      try { onFrame(sessionId, JSON.parse(line) as Json); } catch { /* not a frame */ }
    });
    await session.onServerEvent?.((event) => {
      if (sessions.get(sessionId) !== current) return;
      if (event.type === 'user') {
        if (event.briefed) paneContextDelivered(sessionId);
        // Claude may echo it back; it is already in the chat.
        current.sentHere.add(event.id.replace(/^user-/, ''));
        stores.upsert(sessionId, { id: event.id, kind: 'user', text: event.text });
        stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
      } else if (event.type === 'answered') dropRequest(sessionId, String(event.requestId));
    });
    await session.onExit(() => {
      current.exited = true;
      const reason = current.stderr.text();
      failControls(current, new Error(reason ?? 'Claude exited.'));
      if (sessions.get(sessionId) !== current) return;
      stores.update(sessionId, (state) => {
        if (state.status === 'closed') return {};
        const error = reason ? `Claude stopped: ${reason}` : state.error ?? 'Claude stopped.';
        return {
          status: 'failed',
          error,
          backgroundTasks: [],
          ...(state.status === 'working' ? { stoppedTurn: { reason: 'error', detail: error, at: Date.now() } } : {}),
        };
      });
    });
    const initialized = await control(sessionId, 'initialize', {}, INITIALIZE_TIMEOUT_MS);
    const rawModels = initialized.models ?? rec(initialized.modelCatalog)?.models ?? [];
    const models = (Array.isArray(rawModels) ? rawModels : []).map(modelFrom).filter((model): model is StructuredModel => model !== null);
    const defaultModel = models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null;
    const targetModel = options.model ?? previous?.model ?? null;
    const chosenModel = targetModel && models.some((model) => model.id === targetModel) ? targetModel : defaultModel;
    const entry = models.find((model) => model.id === chosenModel);
    const effort = targetEffort && entry?.efforts.includes(targetEffort) ? targetEffort : entry?.defaultEffort ?? null;
    stores.update(sessionId, {
      status: 'ready',
      error: null,
      models,
      model: chosenModel,
      effort,
      access,
      fast: previous?.fast ?? (initialized.fast_mode_state === 'on' ? true : undefined),
      threadId: options.forkSession ? null : options.resumeId ?? null,
    });
    if (chosenModel && chosenModel !== defaultModel) {
      void control(sessionId, 'set_model', { model: chosenModel }).catch(() => undefined);
    }
    // A new process starts without the switches this chat had on.
    if (previous?.fast !== undefined) setFast(sessionId, previous.fast);
    if (previous?.ultracode) setUltracode(sessionId, true);
    if (remoteControlWanted('claude')) void setRemoteControl(sessionId, true);
    // A project opened after the "all projects" switch was set still gets it.
    for (const serverName of offEverywhere()) {
      void control(sessionId, 'mcp_toggle', { serverName, enabled: false }).catch(() => undefined);
    }
  } catch (error) {
    const reason = runtime?.stderr.text();
    const message = error instanceof Error ? error.message : String(error);
    if (runtime && sessions.get(sessionId) === runtime) {
      sessions.delete(sessionId);
      await runtime.session.close().catch(() => undefined);
    }
    stores.update(sessionId, { status: 'failed', error: reason && !message.includes(reason) ? `${message}: ${reason}` : message });
  }
}

/**
 * Tools a question-only side chat may not use. Deny rules rather than the
 * permission prompt alone: the user's own allow rules skip that prompt.
 */
const QUESTION_DENIED = [
  'Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'Task', 'Agent', 'Workflow', 'Skill', 'Monitor',
  'SendMessage', 'SendToProject', 'SendToProjectContext', 'SavePlugin', 'PushNotification', 'RemoteTrigger',
  'CronCreate', 'CronDelete', 'ScheduleWakeup', 'EnterWorktree', 'ExitWorktree', 'mcp__*',
];

/** Whether a question-only side chat may be asked about this tool at all. */
export function questionAllowsTool(tool: string): boolean {
  return /^(Read|Glob|Grep|LS|LSP|NotebookRead|WebFetch|WebSearch|ToolSearch)$/.test(tool);
}

/** Put the question-only rules in force, or lift them, before a message goes out. */
async function syncQuestionRules(sessionId: number, runtime: Runtime): Promise<void> {
  const locked = sideQuestionLocked(sessionId);
  if (locked === Boolean(runtime.questionOnly)) return;
  await control(sessionId, 'apply_flag_settings', { settings: { permissions: { deny: locked ? QUESTION_DENIED : [] } } }, 15_000);
  runtime.questionOnly = locked;
}

async function send(sessionId: number, text: string, images: string[] = [], automaticCompact = false): Promise<void> {
  const runtime = sessions.get(sessionId);
  const state = stores.get(sessionId);
  if (!runtime || !state || (!text.trim() && !images.length)) return;
  if (runtime.exited) {
    stores.update(sessionId, { status: 'failed', error: 'Claude is not running. Reconnect to continue.' });
    return;
  }
  runtime.interrupted = false;
  // A path attachment has to be read before it can be sent as an image block.
  const dataUrls = await imageDataUrlsFor(images);
  runtime.automaticCompact = automaticCompact;
  if (!automaticCompact) stores.upsert(sessionId, { id: `user-${Date.now()}`, kind: 'user', text, images: dataUrls.length ? dataUrls : undefined });
  stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
  const content: Json[] = [];
  for (const image of dataUrls) {
    const parsed = parseImageDataUrl(image);
    if (parsed) content.push({ type: 'image', source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data } });
  }
  const wire = paneWireText(sessionId, text);
  if (wire.text.trim()) content.push({ type: 'text', text: wire.text });
  if (!content.length) {
    stores.update(sessionId, { status: 'ready', error: 'Those attachments could not be read as images.' });
    return;
  }
  try {
    await syncQuestionRules(sessionId, runtime);
    await runtime.session.writeRaw(`${JSON.stringify({ type: 'user', uuid: ownMessageId(runtime), message: { role: 'user', content } })}\n`);
    wire.sent();
  } catch (error) {
    const message = `Couldn't send to Claude: ${error instanceof Error ? error.message : String(error)}`;
    stores.update(sessionId, { status: 'failed', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
  }
}

async function resumeTurn(sessionId: number): Promise<void> {
  const runtime = sessions.get(sessionId);
  const state = stores.get(sessionId);
  if (!runtime || !state) return;
  if (runtime.exited) {
    stores.update(sessionId, { status: 'failed', error: 'Claude is not running. Reconnect to continue.' });
    return;
  }
  runtime.interrupted = false;
  stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
  try {
    await runtime.session.writeRaw(`${JSON.stringify({ type: 'user', uuid: ownMessageId(runtime), message: { role: 'user', content: [{ type: 'text', text: RESUME_TURN_PROMPT }] } })}\n`);
  } catch (error) {
    const message = `Couldn't resume Claude: ${error instanceof Error ? error.message : String(error)}`;
    stores.update(sessionId, { status: 'failed', error: message, stoppedTurn: { reason: 'error', detail: message, at: Date.now() } });
  }
}

async function interrupt(sessionId: number): Promise<void> {
  const runtime = sessions.get(sessionId);
  if (runtime) runtime.interrupted = true;
  try { await control(sessionId, 'interrupt', {}, 15_000); } catch { /* the turn may have just finished */ }
}

function setModel(sessionId: number, model: string): void {
  const state = stores.get(sessionId);
  const next = state?.models.find((candidate) => candidate.id === model);
  if (state?.fast && next && !next.supportsFast) setFast(sessionId, false);
  stores.update(sessionId, { model });
  void control(sessionId, 'set_model', { model }).catch((error) => stores.update(sessionId, { error: `Claude kept its model: ${error instanceof Error ? error.message : String(error)}` }));
}

function setEffort(sessionId: number, effort: string): void {
  // Claude takes effort at launch (`--effort`); it is used on the next start.
  stores.update(sessionId, { effort });
  void control(sessionId, 'apply_flag_settings', { settings: { effort } }).catch(() => undefined);
}

/**
 * Both switches are flag settings, applied to the running session (checked on
 * Claude Code 2.1.332). Fast mode is off in `-p` mode until a flag setting
 * asks for it, so this is also the opt-in.
 */
function setFast(sessionId: number, fast: boolean): void {
  stores.update(sessionId, { fast });
  void control(sessionId, 'apply_flag_settings', { settings: { fastMode: fast } })
    .catch((error) => stores.update(sessionId, { fast: !fast, error: `Claude kept its speed: ${error instanceof Error ? error.message : String(error)}` }));
}

function setUltracode(sessionId: number, on: boolean): void {
  stores.update(sessionId, { ultracode: on });
  void (async () => {
    // Ultracode runs on dynamic workflows, switched on for this session only.
    await control(sessionId, 'apply_flag_settings', { settings: on ? { enableWorkflows: true, ultracode: true } : { ultracode: false, enableWorkflows: null } });
    if (!on) return;
    const applied = rec((await control(sessionId, 'get_settings', {}, 15_000)).applied);
    if (applied?.ultracode === false) throw new Error('this model or account does not offer it');
  })().catch((error) => stores.update(sessionId, { ultracode: !on, error: `Ultracode didn't change: ${error instanceof Error ? error.message : String(error)}` }));
}

function setAccess(sessionId: number, access: StructuredAccess): void {
  stores.update(sessionId, { access });
  const mode = permissionMode(access) ?? 'default';
  void control(sessionId, 'set_permission_mode', { mode }).catch((error) => stores.update(sessionId, { error: `Claude kept its permission mode: ${error instanceof Error ? error.message : String(error)}` }));
}

async function answerApproval(sessionId: number, requestId: string | number, decision: 'accept' | 'acceptForSession' | 'decline', optionId?: string, answers?: AskAnswer[]): Promise<void> {
  const runtime = sessions.get(sessionId);
  const asking = runtime?.questions.get(String(requestId));
  if (runtime && asking && decision !== 'decline' && allAnswered(asking.asked, answers)) {
    runtime.questions.delete(String(requestId));
    stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
    const chosen = Object.fromEntries(asking.asked.map((q, i) => [q.text, answerLabels(q, answers[i]).join(', ')]));
    await runtime.session.writeRaw(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: String(requestId), response: { behavior: 'allow', updatedInput: answeredInput(asking.input, chosen) } } })}\n`);
    return;
  }
  runtime?.questions.delete(String(requestId));
  stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
  if (!runtime) return;
  const asked = runtime.permissionInputs.get(String(requestId));
  runtime.permissionInputs.delete(String(requestId));
  const response = decision === 'decline'
    ? { behavior: 'deny', message: 'The user declined this action.' }
    : {
      behavior: 'allow',
      updatedInput: asked?.input ?? {},
      ...(decision === 'acceptForSession' && Array.isArray(asked?.suggestions) ? { updatedPermissions: asked.suggestions } : {}),
    };
  await runtime.session.writeRaw(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: String(requestId), response } })}\n`);
}

async function close(sessionId: number): Promise<void> {
  const runtime = sessions.get(sessionId);
  sessions.delete(sessionId);
  stores.update(sessionId, { status: 'closed' });
  stores.delete(sessionId);
  if (runtime) failControls(runtime, new Error('Claude was closed'));
  await runtime?.session.close().catch(() => undefined);
}

/** The CLI sends its whole live set each time; `ambient` ones are its own housekeeping. */
export function backgroundTasksFrom(frame: Json): StructuredBackgroundTask[] {
  return (Array.isArray(frame.tasks) ? frame.tasks : []).flatMap((entry) => {
    const task = rec(entry);
    const id = str(task?.task_id);
    if (!id || task?.ambient === true) return [];
    const outputFile = str(task?.output_file) ?? str(task?.outputFile) ?? str(task?.log_file) ?? str(task?.logPath);
    const command = str(task?.command);
    return [{
      id,
      description: str(task?.description) ?? 'Background task',
      ...(outputFile ? { outputFile } : {}),
      ...(command ? { command } : {}),
    }];
  });
}

/** The task a `task_notification` says is over, if it says so. */
export function endedBackgroundTask(frame: Json): string | null {
  if (frame.type !== 'system' || frame.subtype !== 'task_notification') return null;
  if (!['completed', 'failed', 'stopped', 'killed'].includes(str(frame.status) ?? '')) return null;
  return str(frame.task_id) ?? str(frame.taskId);
}

const CLAUDE_BG_ID_RE = /\bbackground\b[^.\r\n]*?\bID:\s*([A-Za-z0-9_-]+)/i;
const CLAUDE_BG_OUTPUT_RE = /Output(?:\s+is\s+being\s+written\s+to|\s+file)?:\s*([^\r\n]+)/i;

/**
 * Extract background-task output paths and commands from Claude stream-json
 * system notifications (`task_started` / `task_progress` / `task_notification`)
 * and `Bash` tool results (`tool_use_result` or its text body).
 */
export function extractClaudeBackgroundTaskMeta(
  frame: Json,
): { id: string; outputFile?: string; command?: string; toolUseId?: string }[] {
  const results: { id: string; outputFile?: string; command?: string; toolUseId?: string }[] = [];
  const type = str(frame.type);

  if (type === 'system') {
    const subtype = str(frame.subtype);
    if (subtype === 'task_started' || subtype === 'task_progress' || subtype === 'task_notification') {
      const id = str(frame.task_id) ?? str(frame.taskId);
      if (id) {
        const outputFile = str(frame.output_file) ?? str(frame.outputFile) ?? str(frame.log_file) ?? str(frame.logPath) ?? undefined;
        const command = str(frame.command) ?? undefined;
        const toolUseId = str(frame.tool_use_id) ?? str(frame.toolUseId) ?? undefined;
        if (outputFile || command || toolUseId) results.push({ id, outputFile, command, toolUseId });
      }
    }
    return results;
  }

  if (type === 'user') {
    const toolResult = rec(frame.tool_use_result);
    if (toolResult) {
      const id = str(toolResult.backgroundTaskId) ?? str(toolResult.task_id) ?? str(toolResult.taskId);
      const outputFile = str(toolResult.outputFile) ?? str(toolResult.output_file) ?? str(toolResult.log_file) ?? undefined;
      const command = str(toolResult.command) ?? undefined;
      if (id && (outputFile || command)) results.push({ id, outputFile, command });
    }
    const content = Array.isArray(rec(frame.message)?.content)
      ? (rec(frame.message)!.content as unknown[]).map(rec).filter((part): part is Json => part !== null)
      : [];
    for (const part of content) {
      if (str(part.type) !== 'tool_result') continue;
      const body = textFrom(part.content);
      if (!body) continue;
      const idMatch = CLAUDE_BG_ID_RE.exec(body);
      const outMatch = CLAUDE_BG_OUTPUT_RE.exec(body);
      if (idMatch?.[1] && outMatch?.[1]) {
        // The CLI goes on after the path: "….output. You will be notified when…".
        const outputFile = (/^.*?\.output(?![\w\\/])/.exec(outMatch[1])?.[0] ?? outMatch[1]).trim().replace(/[.)]+$/, '');
        if (outputFile) {
          results.push({ id: idMatch[1], outputFile, toolUseId: str(part.tool_use_id) ?? undefined });
        }
      }
    }
  }

  return results;
}

/**
 * What a `task_*` frame says about the command a tool call is running. Claude
 * streams no output for it: it only names the task whose file holds the output,
 * and at the end how long the command took.
 */
export function claudeCommandUpdate(frame: Json): { id: string; patch: Pick<TerminalChatItem, 'liveTask' | 'durationMs'> } | null {
  if (str(frame.type) !== 'system') return null;
  const id = str(frame.tool_use_id);
  const taskId = str(frame.task_id);
  const conversationId = str(frame.session_id);
  if (!id || !taskId) return null;
  if (frame.subtype === 'task_started' && frame.task_type === 'local_bash' && conversationId) {
    return { id, patch: { liveTask: { conversationId, taskId } } };
  }
  if (frame.subtype === 'task_notification' && typeof frame.duration_ms === 'number') {
    return { id, patch: { durationMs: frame.duration_ms } };
  }
  return null;
}

/** Take down a card that was answered or withdrawn somewhere else. */
function dropRequest(sessionId: number, requestId: string): void {
  const runtime = sessions.get(sessionId);
  runtime?.permissionInputs.delete(requestId);
  runtime?.questions.delete(requestId);
  stores.update(sessionId, (state) => withoutApproval(state, requestId));
}

function onFrame(sessionId: number, frame: AcpNotification | Json): void {
  const value = frame as Json;
  const runtime = sessions.get(sessionId);
  const type = str(value.type);
  const sid = str(value.session_id);
  if (runtime && sid) runtime.pendingSessionId = sid;

  if (type === 'control_response') {
    const response = rec(value.response);
    const requestId = str(response?.request_id);
    const pending = requestId ? runtime?.controls.get(requestId) : undefined;
    if (!pending) return;
    if (str(response?.subtype) === 'error') pending.reject(new Error(str(response?.error) ?? str(rec(response?.error)?.message) ?? 'Claude rejected the request'));
    else pending.resolve(rec(response?.response) ?? {});
    return;
  }
  // Answered on the phone (or withdrawn): take the card down here too.
  if (type === 'control_cancel_request') {
    const requestId = str(value.request_id);
    if (!requestId) return;
    dropRequest(sessionId, requestId);
    return;
  }
  const typedElsewhere = runtime?.remote ? remoteUserText(value, runtime.sentHere) : null;
  if (typedElsewhere) {
    stores.upsert(sessionId, { id: `user-${typedElsewhere.id}`, kind: 'user', text: typedElsewhere.text });
    stores.update(sessionId, { status: 'working', error: null, stoppedTurn: null });
    return;
  }
  if (type === 'control_request') {
    const request = rec(value.request);
    const requestId = str(value.request_id);
    if (request?.subtype === 'can_use_tool' && requestId) {
      const input = rec(request.input) ?? {};
      const tool = str(request.tool_name) ?? 'a tool';
      // Never auto-allowed: allowing it blind would answer with nothing.
      if (isAskUserQuestion(tool) && runtime) {
        const questions = parseAskUserQuestion(input);
        if (questions) {
          const asked = claudeAsk(questions);
          runtime.questions.set(requestId, { input, asked });
          stores.update(sessionId, (state) => ({ approvals: [...state.approvals, { requestId, kind: 'other', title: askTitle(asked), detail: null, questions: asked }] }));
          return;
        }
      }
      if (sideQuestionLocked(sessionId) && !questionAllowsTool(tool)) {
        void runtime?.session.writeRaw(`${JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: requestId,
            response: { behavior: 'deny', message: 'This side chat only answers a question. Answer without this action.' },
          },
        })}\n`).catch(() => undefined);
        return;
      }
      const access = stores.get(sessionId)?.access ?? 'ask';
      const autoAnswer = get(chatAutoAnswerInline);
      const isRead = /read|view|list|glob|grep|search/i.test(tool);
      const isWrite = /edit|write|create|replace/i.test(tool);
      const canAuto = access === 'full-access'
        || (access === 'auto' && (isRead || isWrite))
        || (autoAnswer && isRead)
        || autoAllowsDesktopTool(tool);
      if (canAuto) {
        void runtime?.session.writeRaw(`${JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: requestId,
            response: { behavior: 'allow', updatedInput: input },
          },
        })}\n`).catch(() => undefined);
        return;
      }
      runtime?.permissionInputs.set(requestId, { input, suggestions: request.permission_suggestions });
      stores.update(sessionId, (state) => ({
        approvals: [...state.approvals, {
          requestId,
          kind: /bash|shell|command/i.test(tool) ? 'command' : /edit|write/i.test(tool) ? 'fileChange' : 'other',
          title: `Claude wants to use ${tool}`,
          detail: toolSummary(tool, input) || null,
        }],
      }));
    } else if (requestId && runtime) {
      // Unknown host requests must still be answered or Claude waits forever.
      void runtime.session.writeRaw(`${JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Spacron does not handle ${String(request?.subtype)}` } })}\n`).catch(() => undefined);
    }
    return;
  }

  for (const item of chatItemsForClaude(value, runtime?.automaticCompact)) {
    // A tool result carries no summary of its own: keep the call's.
    const existing = item.kind === 'tool' && !item.text ? stores.get(sessionId)?.items.find((candidate) => candidate.id === item.id) : undefined;
    const finalItem = existing ? {
      ...item,
      text: existing.text,
      subagentId: existing.subagentId ?? item.subagentId,
      ...(item.toolData ? { toolData: { ...rec(existing.toolData), ...rec(item.toolData) } } : {}),
    } : item;
    stores.upsert(sessionId, finalItem);
    if (finalItem.subagentId) {
      const subagentId = finalItem.subagentId;
      const previous = stores.get(sessionId)?.subagents.find((sa) => sa.id === subagentId);
      const subagentSession = claudeSubagentFrom(sessionId, subagentId, { ...finalItem, toolData: finalItem.toolData ?? existing?.toolData }, previous);
      stores.update(sessionId, (s) => ({
        subagents: [...s.subagents.filter((sa) => sa.id !== subagentId), subagentSession],
      }));
    }
  }

  const commandUpdate = claudeCommandUpdate(value);
  const commandItem = commandUpdate && stores.get(sessionId)?.items.find((item) => item.id === commandUpdate.id);
  // A finished row belongs to a command that moved to the background: leave it.
  if (commandUpdate && commandItem?.toolStatus === 'running' && !commandItem.subagentId) {
    stores.upsert(sessionId, { ...commandItem, ...commandUpdate.patch });
  }

  if (runtime) {
    const metaUpdates = extractClaudeBackgroundTaskMeta(value);
    if (metaUpdates.length > 0) {
      let enriched = false;
      for (const entry of metaUpdates) {
        let command = entry.command;
        if (!command && entry.toolUseId) {
          const toolItem = stores.get(sessionId)?.items.find((candidate) => candidate.id === entry.toolUseId);
          const toolData = rec(toolItem?.toolData);
          command = str(toolData?.command) ?? undefined;
        }
        const prev = runtime.backgroundTaskMeta.get(entry.id);
        const next = {
          outputFile: entry.outputFile ?? prev?.outputFile,
          command: command ?? prev?.command,
        };
        if (next.outputFile !== prev?.outputFile || next.command !== prev?.command) {
          runtime.backgroundTaskMeta.set(entry.id, next);
          enriched = true;
        }
      }
      if (enriched) {
        stores.update(sessionId, (s) => {
          if (!s.backgroundTasks?.length) return {};
          return {
            backgroundTasks: s.backgroundTasks.map((task) => {
              const meta = runtime.backgroundTaskMeta.get(task.id);
              if (!meta) return task;
              return {
                ...task,
                ...(meta.outputFile && !task.outputFile ? { outputFile: meta.outputFile } : {}),
                ...(meta.command && !task.command ? { command: meta.command } : {}),
              };
            }),
          };
        });
      }
    }
  }

  if (type === 'system' && str(value.subtype) === 'init') {
    const model = str(value.model);
    if (model && !stores.get(sessionId)?.model) stores.update(sessionId, { model });
  }
  if (type === 'system' && str(value.subtype) === 'background_tasks_changed') {
    const tasks = backgroundTasksFrom(value).map((task) => {
      const meta = runtime?.backgroundTaskMeta.get(task.id);
      if (!meta) return task;
      return {
        ...task,
        ...(meta.outputFile && !task.outputFile ? { outputFile: meta.outputFile } : {}),
        ...(meta.command && !task.command ? { command: meta.command } : {}),
      };
    });
    stores.update(sessionId, { backgroundTasks: tasks });
  }
  // A finished task leaves the box even if no new live set follows.
  const endedTask = endedBackgroundTask(value);
  if (endedTask && stores.get(sessionId)?.backgroundTasks?.some((task) => task.id === endedTask)) {
    stores.update(sessionId, (s) => ({ backgroundTasks: s.backgroundTasks?.filter((task) => task.id !== endedTask) }));
  }
  if (type === 'assistant') {
    const used = promptTokensFrom(value);
    const message = !value.parent_tool_use_id ? rec(value.message) : null;
    const usage = rec(message?.usage);
    const reportedModel = str(message?.model);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const statsPatch: Partial<ContextTokenStats> | null = usage ? {
      ...(reportedModel ? { reportedModel } : {}),
      inputTokens: num(usage.input_tokens),
      cachedTokens: num(usage.cache_read_input_tokens),
      cacheWriteTokens: num(usage.cache_creation_input_tokens),
      outputTokens: num(usage.output_tokens),
    } : null;
    stores.update(sessionId, (s) => ({
      status: 'working',
      ...(used ? { contextUsed: used } : {}),
      ...(statsPatch ? { contextStats: { ...(s.contextStats ?? {}), ...statsPatch } } : {}),
    }));
  }
  if (type === 'result') {
    if (runtime) runtime.automaticCompact = false;
    const subtype = str(value.subtype);
    const isError = value.is_error === true || (Boolean(subtype) && subtype !== 'success');
    const errorText = isError
      ? (textFrom(value.result) || (Array.isArray(value.errors) ? value.errors.map(textFrom).join('\n') : '') || 'Claude could not finish this turn.')
      : null;
    const wasInterrupted = Boolean(runtime?.interrupted);
    if (runtime) runtime.interrupted = false;
    const resultUsage = rec(value.usage);
    const resultSum = resultUsage
      ? ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']
          .reduce((sum, key) => sum + (typeof resultUsage[key] === 'number' ? resultUsage[key] as number : 0), 0)
      : 0;
    const cached = Number(resultUsage?.cache_read_input_tokens) || 0;
    const output = Number(resultUsage?.output_tokens) || 0;
    const costUsd = typeof value.total_cost_usd === 'number' && Number.isFinite(value.total_cost_usd) ? value.total_cost_usd : null;
    stores.update(sessionId, (s) => ({
      status: 'ready',
      error: errorText,
      stoppedTurn: wasInterrupted || isError
        ? {
            reason: wasInterrupted ? 'interrupted' : subtype === 'error_max_turns' ? 'max_tokens' : 'error',
            detail: errorText,
            at: Date.now(),
          }
        : null,
      approvals: [],
      // Claude reports what it really ran: show Fast mode off if it refused.
      ...(value.fast_mode_state === 'off' && s.fast ? { fast: false } : {}),
      // The conversation now exists on disk, so it can be resumed by this id.
      threadId: runtime?.pendingSessionId ?? s.threadId ?? null,
      ...(resultSum > 0 || costUsd != null
        ? {
            contextStats: {
              ...(s.contextStats ?? {}),
              ...(resultSum > 0 ? {
                sessionTotalTokens: (s.contextStats?.sessionTotalTokens ?? 0) + resultSum,
                sessionUsage: {
                  input: (s.contextStats?.sessionUsage?.input ?? 0) + resultSum - output,
                  cached: (s.contextStats?.sessionUsage?.cached ?? 0) + cached,
                  output: (s.contextStats?.sessionUsage?.output ?? 0) + output,
                },
              } : {}),
              ...(costUsd != null ? { cost: { amount: costUsd, currency: 'USD' } } : {}),
            },
          }
        : {}),
    }));
    // The CLI can say what fills the window; best effort, the last call's size stays.
    void control(sessionId, 'get_context_usage', {}, 15_000).then((response) => {
      const usage = contextUsageFrom(response);
      if (usage) stores.update(sessionId, usage);
    }).catch(() => undefined);
  }
}

export const claudeProvider: StructuredChatProvider = {
  agent: 'claude',
  label: 'Claude',
  capabilities: {
    // Stream-json has no rollback RPC: `rewind` restarts the process from the
    // last kept reply, or re-seeds a fresh one from the shortened journal. `fork` is the CLI's own `--fork-session`, applied
    // when the new chat first starts.
    rewind: true,
    fork: true,
    rewindMode: 'conversation-reset',
    forkMode: 'native-provider',
    compact: 'native',
    steering: 'inject',
    contextUsage: true,
    mcp: true,
    subagents: { supported: true, spawn: false, inspectTranscript: true },
    nativeCommands: true,
    supportedAccessModes: ['ask', 'auto', 'full-access'],
  },
  get: stores.get.bind(stores),
  subscribe: stores.subscribe.bind(stores),
  start,
  send,
  resumeTurn,
  interrupt,
  setModel,
  setEffort,
  setFast,
  setUltracode,
  setAccess,
  answerApproval,
  close,
  models: (sessionId) => stores.get(sessionId)?.models ?? [],
  processId: (sessionId) => sessions.get(sessionId)?.session.id ?? null,
  conversationId: (sessionId) => stores.get(sessionId)?.threadId ?? null,
  rewind: async (sessionId, target) => {
    // Claude stream-json does not expose a native rollback RPC.
    // Returning false signals session-store to restart the process, from
    // `resumePoint` or with re-seeded history, without the undone turn.
    return false;
  },
  // The last reply, by the uuid its item is named after (see `chatItemsForClaude`).
  // None when the last prompt got no reply: resuming earlier would lose that prompt.
  resumePoint: (items) => {
    for (let i = items.length - 1; i >= 0 && items[i].kind !== 'user'; i -= 1) {
      const uuid = items[i].kind === 'assistant' ? /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.exec(items[i].id)?.[0] : null;
      if (uuid) return uuid;
    }
    return null;
  },
  fork: async (sessionId) => {
    // No id exists until the fork runs; hand back the session to fork from.
    return { nativeSessionId: null, forkSourceId: stores.get(sessionId)?.threadId ?? null };
  },
  steer: async (sessionId, text, images = []) => {
    await send(sessionId, text, images);
  },
  compact: async (sessionId, automatic) => {
    await send(sessionId, '/compact', [], automatic);
  },
  subagents: (sessionId) => stores.get(sessionId)?.subagents ?? [],
};
