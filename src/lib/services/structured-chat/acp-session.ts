import { builtinAcpLauncher } from '$lib/services/acp-launchers';
import { getAcpCommandOverride, getDiscoveredAcpCommand } from '$lib/stores/acpRegistry';
/** One ACP client for agents whose CLI exposes `session/new`/`session/prompt`. */
import { paneContextDelivered, paneWireText, sideQuestionLocked, stripSideChatContext } from '$lib/services/side-chat-context';
import { autoCompactDue, autoCompactNotice, offersCompact, resetAutoCompact } from './auto-compact';
import {
  ACP_NO_CLIENT_TOOLS,
  authenticateAcp,
  createAcpNativeSession,
  initializeAcp,
  openAgentSession,
  promptAcpNativeSession,
  setAcpSessionMode,
  setAcpSessionModel,
  stderrTail,
  withTimeout,
  type AcpServerRequest,
  type AcpSession,
} from '$lib/services/acp-transport';
import { acpApprovalDecision } from '$lib/services/acp-approval-policy';
import { chooseAntigravityAcpMode } from '$lib/services/acp-permission-modes';
import { accountEnvFor } from '$lib/stores/agentAccounts';
import { antigravityHomeArgs } from '$lib/services/antigravity-home';
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { autoAllowsDesktopTool } from '$lib/services/desktop-tool-approval';
import { chatAutoAnswerInline } from '$lib/stores/settings';
import type { ContextTokenStats, TerminalChatItem } from '$lib/services/terminal-chat';
import type { StructuredAccess, StructuredApproval, StructuredApprovalOption, StructuredChatState, StructuredModel } from './codex-session';
import { acpAskAnswer, acpAskCard, acpAskSkip, askKindFor, askReplyText, parseAcpQuestions, parseAntigravityAsk, type AcpAskKind, type AcpAskQuestion } from './acp-questions';
import { allAnswered, askTitle, type AskAnswer, type AskQuestion } from './ask';
import { ELICITATION_AGENTS, ELICITATION_DECLINE, elicitationAccept, isPermissionQuestion, parseElicitation, permissionQuestion, type Elicitation } from './acp-elicitation';
import { acpImageBlocks, imageDataUrlsFor } from './attachments';
import { prepareStructuredVisuals } from './visuals';
import { aboutYouEnv } from '$lib/stores/aboutYou';
import type { StructuredChatProvider } from './provider';
import { initialStructuredState, RESUME_TURN_PROMPT, StructuredStateStore, withoutApproval } from './state';
import { acpExitCode, createCommandTimer } from './command-result';
import { createStartGate } from './start-gate';
import { createAcpSubagentTracker } from './acp-subagents';
import { createAcpBackgroundTracker, type BackgroundReport } from './acp-background-tasks';
import { endOpenChildren } from './codex-subagents';
import { acpCommandsFrom, setAgentCommands } from '$lib/services/agent-commands';

type Json = Record<string, unknown>;
const str = (value: unknown): string | null => typeof value === 'string' ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

function textFrom(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textFrom).filter(Boolean).join('');
  const row = rec(value);
  if (!row) return '';
  return textFrom(row.text ?? row.delta ?? row.content ?? row.output ?? row.rawOutput ?? row.message);
}

/**
 * `authMethod`: an auth method that reuses the CLI's own saved login, sent as
 * `authenticate` before `session/new`. Cursor needs it: without it,
 * `session/new` never answers (seen with cursor-agent on Windows, 2026-11-20).
 */
export const ACP_LAUNCHES: Record<string, { command: string; args: string[]; label: string; env?: Record<string, string>; authMethod?: string }> = {
  opencode: { command: 'opencode', args: ['acp'], label: 'OpenCode', env: { OPENCODE_CLIENT: 'acp' } },
  grok: { command: 'grok', args: ['agent', 'stdio'], label: 'Grok' },
  antigravity: { command: 'agy', args: ['acp'], label: 'Antigravity', env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } },
  cursor: { command: 'cursor-agent', args: ['--disable-auto-update', 'acp'], label: 'Cursor', authMethod: 'cursor_login' },
  copilot: { command: 'copilot', args: ['--acp'], label: 'Copilot' },
  kimi: { command: 'kimi', args: ['acp'], label: 'Kimi' },
  hermes: { command: 'hermes', args: ['acp'], label: 'Hermes' },
  omp: { command: 'omp', args: ['acp'], label: 'OMP', env: { PI_NO_PTY: '1' } },
};

function modelFrom(raw: unknown): StructuredModel | null {
  if (typeof raw === 'string') return { id: raw, label: raw, description: null, efforts: [], defaultEffort: null, isDefault: false };
  const row = rec(raw);
  if (!row) return null;
  const id = str(row.id) ?? str(row.modelId) ?? str(row.value) ?? str(row.name);
  if (!id) return null;
  // Grok lists a model's reasoning levels under `_meta`.
  const effortRows = row.efforts ?? row.reasoningEfforts ?? rec(row._meta)?.reasoningEfforts ?? rec(row.options)?.effort;
  const marked = Array.isArray(effortRows) ? rec(effortRows.find((effort) => rec(effort)?.default === true)) : null;
  const efforts = Array.isArray(effortRows) ? effortRows.map((effort) => str(rec(effort)?.id) ?? str(rec(effort)?.value) ?? str(effort)).filter((effort): effort is string => !!effort) : [];
  return { id, label: str(row.name) ?? str(row.displayName) ?? id, description: str(row.description), efforts, defaultEffort: str(row.defaultEffort) ?? str(marked?.id), isDefault: row.isDefault === true };
}

function configOptionId(option: Json): string | null {
  return str(option.configId) ?? str(option.id) ?? str(option.category) ?? str(option.name);
}

function configOptionValue(option: Json): string | null {
  return str(option.currentValue) ?? str(option.value) ?? str(option.defaultValue);
}

function configOptionsFrom(value: Json): Json[] {
  return (Array.isArray(value.configOptions) ? value.configOptions : [])
    .map(rec)
    .filter((option): option is Json => option !== null);
}

function currentConfigValue(value: Json, id: string): string | null {
  const option = configOptionsFrom(value).find((candidate) => configOptionId(candidate)?.toLowerCase() === id || candidate.category === id);
  return option ? configOptionValue(option) : null;
}

export function permissionConfig(record: Json) {
  for (const option of configOptionsFrom(record)) {
    const id = configOptionId(option);
    const permissionKeys = ['permission', 'permissions', 'permissionmode', 'approvalmode'];
    const normalize = (key: string) => key.toLowerCase().replace(/[-_ ]/g, '');
    if (!id || (id !== 'allow_all'
      && ![id, str(option.category) ?? ''].some((key) => permissionKeys.includes(normalize(key))))) continue;
    const choices: Partial<Record<StructuredAccess, string>> = {};
    const entries = Array.isArray(option.options) ? option.options : [];
    for (const entry of entries.flatMap((item) => {
      const group = rec(item)?.options;
      return Array.isArray(group) ? group : [item];
    })) {
      const choice = rec(entry);
      const value = str(choice?.value) ?? str(entry);
      if (!value) continue;
      const key = value.toLowerCase().replace(/_/g, '-');
      const name = str(choice?.name)?.trim().toLowerCase();
      const access = explicitPermissionAccess(key)
        ?? explicitPermissionAccess(name?.replace(/ /g, '-') ?? '')
        ?? (id === 'allow_all' && key === 'off' ? 'ask' : undefined)
        ?? (id === 'allow_all' && key === 'on' ? 'full-access' : undefined);
      if (access) choices[access] ??= value;
    }
    if (Object.keys(choices).length) return { id, choices };
  }
  return undefined;
}

function permissionChoices(choices: Partial<Record<StructuredAccess, string>> | undefined): StructuredAccess[] | undefined {
  const order: StructuredAccess[] = ['ask', 'auto', 'full-access'];
  return choices && order.filter((access) => choices[access]);
}

function explicitPermissionAccess(key: string): StructuredAccess | undefined {
  if (['ask', 'manual', 'supervised'].includes(key)) return 'ask';
  if (['auto', 'assisted', 'accept-edits', 'acceptedits', 'auto-edit'].includes(key)) return 'auto';
  if (['allow-all', 'full-access', 'yolo', 'bypass-permissions', 'bypasspermissions'].includes(key)) return 'full-access';
  return undefined;
}

function advertisedPermissionModes(modes: readonly string[]): Partial<Record<StructuredAccess, string>> | undefined {
  const choices: Partial<Record<StructuredAccess, string>> = {};
  for (const mode of modes) {
    const access = explicitPermissionAccess(mode.toLowerCase().replace(/_/g, '-'));
    if (access) choices[access] ??= mode;
  }
  // A standalone "ask" can be a Q&A persona. Require an explicit bypass or
  // edit-approval mode before interpreting legacy modes as permissions.
  if (!choices['full-access'] && !modes.some((mode) => /^accept[-_]?edits$/i.test(mode))) return undefined;
  const defaultMode = modes.find((mode) => mode.toLowerCase() === 'default');
  if (defaultMode) choices.ask ??= defaultMode;
  return choices;
}

const KNOWN_EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const KNOWN_EFFORT_SET = new Set<string>(KNOWN_EFFORT_ORDER);

function sortEffortLevels(levels: readonly string[]): string[] {
  return [...levels].sort((a, b) => {
    const ia = KNOWN_EFFORT_ORDER.indexOf(a.toLowerCase() as typeof KNOWN_EFFORT_ORDER[number]);
    const ib = KNOWN_EFFORT_ORDER.indexOf(b.toLowerCase() as typeof KNOWN_EFFORT_ORDER[number]);
    if (ia === -1 && ib === -1) return 0;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/** The reasoning-level select: `effort`, or whatever the agent files under `thought_level` (Grok: `reasoning_effort`, Antigravity: `thought_level`). */
function effortOption(value: Json): Json | null {
  const options = configOptionsFrom(value);
  return options.find((option) => configOptionId(option)?.toLowerCase() === 'effort')
    ?? options.find((option) => option.category === 'thought_level')
    ?? null;
}

function effortChoices(value: Json): { hasOption: boolean; efforts: string[]; current: string | null } {
  const option = effortOption(value);
  if (!option) return { hasOption: false, efforts: [], current: null };
  const raw = Array.isArray(option.options) ? option.options : [];
  const efforts = raw
    .map((entry) => str(rec(entry)?.value) ?? str(rec(entry)?.id) ?? str(entry))
    .filter((entry): entry is string => Boolean(entry));
  return { hasOption: true, efforts, current: configOptionValue(option) };
}

/** Parse both legacy ACP model lists and the v2 `configOptions` model select. */
export function modelsFrom(value: Json): StructuredModel[] {
  const modelContainer = rec(value.models);
  const configOptions = configOptionsFrom(value);
  const candidates = Array.isArray(value.models)
    ? value.models
    : modelContainer?.availableModels ?? modelContainer?.models ?? rec(value.model)?.models ?? [];
  const legacyListed: StructuredModel[] = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const model = modelFrom(candidate);
    if (model && !legacyListed.some((existing) => existing.id === model.id)) legacyListed.push(model);
  }

  const configListed: StructuredModel[] = [];
  let selectedConfigModel: string | null = null;
  for (const option of configOptions) {
    if (configOptionId(option)?.toLowerCase() !== 'model' && option.category !== 'model') continue;
    selectedConfigModel ??= configOptionValue(option);
    const values = Array.isArray(option.options) ? option.options : [];
    for (const entry of values) {
      const model = modelFrom(entry);
      if (model && !configListed.some((candidate) => candidate.id === model.id)) {
        configListed.push({ ...model, isDefault: model.isDefault || model.id === configOptionValue(option) });
      }
    }
  }

  const thought = effortChoices(value);

  // When a server exposes the v2 `configOptions` model select (e.g. Antigravity),
  // use it as the authoritative list rather than duplicating it with the legacy
  // `models.availableModels` flat effort-suffixed variants. Still mine those
  // legacy variants for each model's available effort levels.
  if (configListed.length > 0) {
    const legacyById = new Map(legacyListed.map((model) => [model.id, model]));
    const legacyEffortsByBase = new Map<string, string[]>();
    for (const legacy of legacyListed) {
      const match = legacy.id.match(/^(.+)-([a-z0-9]+)$/i);
      if (!match) continue;
      const [, base, suffix] = match;
      const level = suffix.toLowerCase();
      if (!KNOWN_EFFORT_SET.has(level)) continue;
      const bucket = legacyEffortsByBase.get(base) ?? [];
      if (!bucket.includes(level)) bucket.push(level);
      legacyEffortsByBase.set(base, bucket);
    }

    return configListed.map((model) => {
      const legacyMatch = legacyById.get(model.id);
      const isActive = Boolean(selectedConfigModel) && model.id === selectedConfigModel;
      const legacyEfforts = legacyEffortsByBase.get(model.id) ?? [];
      const efforts = isActive && thought.hasOption
        ? thought.efforts
        : model.efforts.length
          ? model.efforts
          : legacyMatch?.efforts.length
            ? legacyMatch.efforts
            : legacyEfforts.length
              ? sortEffortLevels(legacyEfforts)
              : [];
      const defaultEffort = isActive && thought.current
        ? thought.current
        : model.defaultEffort ?? legacyMatch?.defaultEffort ?? null;
      return {
        ...model,
        description: model.description ?? legacyMatch?.description ?? null,
        efforts,
        defaultEffort,
      };
    });
  }

  if (thought.efforts.length > 0) {
    const activeLegacyId = str(modelContainer?.currentModelId) ?? str(value.currentModelId);
    return legacyListed.map((model) => {
      if (model.efforts.length) return model;
      if (activeLegacyId && model.id !== activeLegacyId) return model;
      return { ...model, efforts: thought.efforts, defaultEffort: model.defaultEffort ?? thought.current };
    });
  }

  return legacyListed;
}

/** Provider-neutral ACP update mapping; dialects can add fields without changing the view. */
export function chatItemForAcpUpdate(agent: string, notification: Json, fallbackId?: string): TerminalChatItem | null {
  const params = rec(notification.params) ?? notification;
  const update = rec(params.update) ?? params;
  const kind = String(update.sessionUpdate ?? update.type ?? '').toLowerCase().replace(/[-\s]/g, '_');
  const id = str(update.id) ?? str(update.toolCallId) ?? fallbackId ?? `${agent}-${Date.now()}`;
  const text = textFrom(update.content ?? update.message ?? update.text ?? update.delta ?? update.output ?? update.rawOutput);
  if (kind.includes('agent_message') || kind.includes('assistant_message') || kind === 'text_delta' || kind === 'message_chunk') return text ? { id, kind: 'assistant', text } : null;
  if (kind.includes('agent_thought') || kind.includes('assistant_thought') || kind.includes('reasoning') || kind === 'thought_chunk') return text ? { id, kind: 'reasoning', text } : null;
  if (kind.includes('user_message')) return { id, kind: 'user', text: stripSideChatContext(text) };
  if (kind.includes('tool_call') || kind.includes('tool_result') || kind.includes('tool_use')) {
    const isUpdate = kind.includes('tool_call_update') || kind.includes('tool_result');
    const rawInput = update.rawInput ?? update.input ?? update.arguments;
    const input = rec(rawInput);
    const fileDiffs = (Array.isArray(update.content) ? update.content : [])
      .map(rec)
      .filter((part) => part?.type === 'diff' && typeof part.path === 'string' && typeof part.newText === 'string');
    const fileOperation = update.kind === 'edit' || update.kind === 'move' || update.kind === 'delete' ? update.kind : null;
    const filePaths = fileOperation && Array.isArray(update.locations)
      ? update.locations.map((location) => str(rec(location)?.path)).filter(Boolean) : [];
    const status = String(update.status ?? '').toLowerCase();
    const reported = !status && kind.includes('tool_call_update') ? undefined
      : /fail|error|cancel/.test(status) ? 'error'
        : /progress|running|pending/.test(status) || (!status && !isUpdate) ? 'running' : 'done';
    const ended = reported === 'done' || reported === 'error';
    const exitCode = ended ? acpExitCode(update.rawOutput) : null;
    // Agents call a command "completed" whatever it exited with.
    const toolStatus = exitCode ? 'error' : reported;
    // An update that carries no output must not blank what already streamed in.
    const hasOutput = ended || !!text || update.content != null || update.rawOutput != null;
    const toolName = str(update.title) ?? str(update.name);
    const acpKind = str(update.kind);
    return {
      id, kind: 'tool', text: '',
      ...(toolStatus ? { toolStatus } : {}),
      ...(toolName ? { toolName } : !isUpdate ? { toolName: 'tool' } : {}),
      ...(rawInput != null ? { toolInput: JSON.stringify(rawInput) } : {}),
      ...(input || acpKind || fileDiffs.length || filePaths.length ? {
        toolData: {
          ...input,
          ...(acpKind ? { acpKind } : {}),
          ...(fileDiffs.length ? { fileDiffs } : {}),
          ...(filePaths.length ? { filePaths, fileOperation } : {}),
        },
      } : {}),
      ...(isUpdate && hasOutput ? { toolOutput: text } : {}),
      ...(exitCode != null ? { exitCode } : {}),
    };
  }
  if (kind === 'plan' || kind.includes('plan_update')) {
    const entries = Array.isArray(update.entries)
      ? update.entries
      : Array.isArray(update.plan)
        ? update.plan
        : Array.isArray(update.steps)
          ? update.steps
          : Array.isArray(update.todos)
            ? update.todos
            : null;
    if (entries && entries.length > 0) {
      return {
        id: str(update.planId) ?? str(update.id) ?? 'plan-current',
        kind: 'tool',
        text,
        toolName: 'update_plan',
        toolStatus: 'done',
        toolData: { plan: entries },
      };
    }
    return { id, kind: 'reasoning', text: text || JSON.stringify(update.entries ?? []) };
  }
  if (kind.includes('error')) return { id, kind: 'notice', text: text || 'The agent reported an error.' };
  return null;
}

/**
 * The ACP answer to a permission request. Option ids are the agent's own
 * (`allow`, `proceed_once`, …), so pick by the option's `kind`; the spec
 * kinds are allow_once, allow_always, reject_once and reject_always.
 */
export function permissionOutcome(options: Json[], decision: 'accept' | 'acceptForSession' | 'decline', explicitOptionId?: string): Json {
  // A numbered answer picks the agent's own option, whatever kind it declares.
  if (explicitOptionId && options.some((option) => (str(option.optionId) ?? str(option.id)) === explicitOptionId)) {
    return { outcome: { outcome: 'selected', optionId: explicitOptionId } };
  }
  const byKind = (...kinds: string[]) => options.find((option) => kinds.includes(String(option.kind ?? '').toLowerCase()));
  const chosen = decision === 'decline'
    ? byKind('reject_once', 'reject_always')
    : decision === 'acceptForSession'
      ? byKind('allow_always') ?? byKind('allow_once')
      : byKind('allow_once') ?? byKind('allow_always');
  const optionId = chosen ? str(chosen.optionId) ?? str(chosen.id) : null;
  if (optionId) return { outcome: { outcome: 'selected', optionId } };
  if (decision === 'decline') return { outcome: { outcome: 'cancelled' } };
  // No options offered: the spec's own ids are the best guess.
  return { outcome: { outcome: 'selected', optionId: decision === 'acceptForSession' ? 'allow_always' : 'allow_once' } };
}

/**
 * The answers an ACP permission request offered, as the view's question card
 * shows them: the agent's own ids and labels, in the order it sent them.
 */
export function approvalOptions(options: readonly Json[]): StructuredApprovalOption[] {
  const out: StructuredApprovalOption[] = [];
  for (const option of options) {
    const id = str(option.optionId) ?? str(option.id);
    if (!id) continue;
    out.push({
      id,
      label: str(option.name) ?? str(option.label) ?? str(option.title) ?? id,
      kind: str(option.kind),
    });
  }
  return out;
}

/** The session mode ids an ACP agent advertised (`modes.availableModes` or a `mode` config select). */
export function advertisedModes(record: Json): string[] {
  const listed = rec(record.modes)?.availableModes;
  const fromModes = Array.isArray(listed) ? listed.map((mode) => str(rec(mode)?.id)).filter((id): id is string => !!id) : [];
  if (fromModes.length) return fromModes;
  const option = configOptionsFrom(record).find((candidate) => configOptionId(candidate)?.toLowerCase() === 'mode');
  const values = Array.isArray(option?.options) ? option.options : [];
  return values.map((value) => str(rec(value)?.value) ?? str(rec(value)?.id) ?? str(value)).filter((id): id is string => !!id);
}

/**
 * The agent's own permission mode for `access`, or null when it has none.
 * OpenCode (build/plan), Cursor (agent/plan/ask) and Grok (none) have no
 * permission modes, so nothing is sent to them.
 */
export function permissionModeFor(modes: readonly string[], access: StructuredAccess, agent?: string): string | null {
  if (agent === 'antigravity') {
    return chooseAntigravityAcpMode({ availableModes: modes.map((id) => ({ id })), currentModeId: null }, access === 'ask' ? 'supervised' : access);
  }
  const lower = new Map(modes.map((mode) => [mode.toLowerCase(), mode]));
  const pick = (...ids: string[]) => ids.map((id) => lower.get(id)).find((mode): mode is string => !!mode) ?? null;
  if (access === 'full-access') return pick('bypasspermissions', 'bypass-permissions', 'yolo', 'full-access', 'auto');
  if (access === 'auto') return pick('acceptedits', 'accept-edits', 'auto-edit', 'autoedit');
  // Only an explicit `default`: Cursor's `ask` mode is read-only Q&A, not
  // "ask before acting".
  return pick('default');
}

/** What a side chat that only answers a question may ask to do. */
export function questionAllowsKind(kind: string | null): boolean {
  return ['read', 'search', 'fetch', 'think'].includes(String(kind ?? '').toLowerCase());
}

/**
 * Whether Spacron answers a permission request itself. Full access approves
 * everything; Auto approves reading and editing files, and asks for the rest
 * (commands, network, deletes). The ACP `kind`s are read, edit, delete, move,
 * search, execute, think, fetch, other.
 */
export function autoApproves(access: StructuredAccess, kind: string | null, autoAnswer = false): boolean {
  if (access === 'full-access') return true;
  if (access === 'auto') return ['read', 'edit', 'search', 'think'].includes(String(kind ?? '').toLowerCase());
  if (autoAnswer) return ['read', 'search', 'think'].includes(String(kind ?? '').toLowerCase());
  return false;
}

function capabilitiesForAgent(agent: string): import('./provider').StructuredProviderCapabilities {
  switch (agent) {
    case 'copilot':
    case 'antigravity':
      return {
        rewind: false,
        fork: false,
        rewindMode: 'none',
        forkMode: 'none',
        compact: 'journal-only',
        steering: 'queue',
        contextUsage: true,
        mcp: true,
        // Read from the agent's own tool calls: ACP has no subagent RPC, so a
        // child can be shown but not started or opened from here.
        subagents: { supported: true, spawn: false, inspectTranscript: false },
        nativeCommands: agent === 'copilot',
        supportedAccessModes: ['ask', 'auto', 'full-access'],
      };
    case 'opencode':
      return {
        rewind: false,
        fork: false,
        rewindMode: 'none',
        forkMode: 'none',
        compact: 'journal-only',
        steering: 'queue',
        contextUsage: true,
        mcp: true,
        subagents: { supported: true, spawn: false, inspectTranscript: false },
        nativeCommands: true,
        supportedAccessModes: ['ask', 'auto'],
      };
    case 'cursor':
      return {
        rewind: false,
        fork: false,
        rewindMode: 'none',
        forkMode: 'none',
        compact: 'journal-only',
        steering: 'queue',
        contextUsage: true,
        mcp: true,
        subagents: { supported: true, spawn: false, inspectTranscript: false },
        nativeCommands: false,
        supportedAccessModes: ['ask', 'auto'],
      };
    default:
      return {
        rewind: false,
        fork: false,
        rewindMode: 'none',
        forkMode: 'none',
        compact: 'journal-only',
        steering: 'queue',
        contextUsage: false,
        mcp: true,
        subagents: { supported: true, spawn: false, inspectTranscript: false },
        nativeCommands: false,
        supportedAccessModes: ['ask'],
      };
  }
}

function resolveAcpLaunch(agent: string): (typeof ACP_LAUNCHES)[string] {
  const override = agent === 'antigravity' ? getAcpCommandOverride('agy') : null;
  if (override) {
    // Older Settings saved a bare path, even under a Windows user name with spaces.
    if (/agy_acp_server\.(exe|par)$/i.test(override)) {
      return { ...ACP_LAUNCHES.antigravity, command: override, args: [] };
    }
    const [command, ...args] = Array.from(override.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g),
      match => match[1] ?? match[2] ?? match[3]);
    if (command) return { ...ACP_LAUNCHES.antigravity, command, args };
  }
  const customCommand = agent.startsWith('acp:') ? agent.slice(4) : null;
  return ACP_LAUNCHES[agent] ?? (() => {
    const configured = customCommand ? getAcpCommandOverride(customCommand) ?? builtinAcpLauncher(customCommand)?.command ?? getDiscoveredAcpCommand(customCommand) ?? customCommand : agent;
    const [command = '', ...args] = Array.from(
      configured.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g),
      (match) => match[1] ?? match[2] ?? match[3],
    );
    return { command, args, label: customCommand ?? agent };
  })();
}


export async function probeLocalAcpModels(agent: string, cwd: string): Promise<StructuredModel[]> {
  const launch = resolveAcpLaunch(agent);
  const env = await accountEnvFor(agent, null);
  const session = await openAgentSession(launch.command, [...antigravityHomeArgs(launch.command, env), ...launch.args], cwd, { ...launch.env, ...env });
  try {
    const initialized = await withTimeout(initializeAcp(session, ACP_NO_CLIENT_TOOLS), 12_000, 'ACP model discovery could not initialize');
    const models = modelsFrom(initialized as unknown as Json);
    if (models.length) return models;
    const created = await withTimeout(createAcpNativeSession(session, cwd), 15_000, 'ACP model discovery could not open a session');
    return modelsFrom(created as Json);
  } finally {
    await session.close();
  }
}

function makeProvider(agent: string): StructuredChatProvider {
  const launchLabel = resolveAcpLaunch(agent).label;
  const stores = new StructuredStateStore();
  const sessions = new Map<number, { session: AcpSession; sessionId: string; cwd: string; modes?: string[]; permissions?: ReturnType<typeof permissionConfig>; modelConfigId?: string }>();
  const subagents = createAcpSubagentTracker(agent, launchLabel);
  const backgroundTasks = createAcpBackgroundTracker(agent, {
    tasks: (sessionId) => stores.get(sessionId)?.backgroundTasks ?? [],
    setTasks: (sessionId, tasks) => stores.update(sessionId, { backgroundTasks: tasks }),
    working: (sessionId) => stores.get(sessionId)?.status === 'working',
    check: (name, nativeId, pids) => invoke<BackgroundReport>('agent_background_status', { agent: name, nativeId, pids }),
  });
  const activeAssistantIds = new Map<number, string>();
  const activeReasoningIds = new Map<number, string>();
  const commandTimer = createCommandTimer();
  const permissionTools = new Map<string, string>();
  let segmentSequence = 0;
  /** The id each session's agent gave its reasoning-level option. */
  const effortIds = new Map<number, string>();
  const effortId = (sessionId: number) => effortIds.get(sessionId) ?? 'effort';
  function rememberEffortId(sessionId: number, record: Json): string | null {
    const option = effortOption(record);
    if (!option) return null;
    const id = configOptionId(option);
    if (id) effortIds.set(sessionId, id);
    return configOptionValue(option);
  }
  /** The options each pending permission request offered. */
  const permissionOptions = new Map<string, Json[]>();
  /** Extension questions (Grok, Cursor) waiting for the user. */
  const pendingAsks = new Map<string, { kind: AcpAskKind; questions: AcpAskQuestion[] }>();
  const askKey = (sessionId: number, requestId: string | number) => `${sessionId}:${requestId}`;
  /** Antigravity's question, held until its turn ends: the answer is the next message. */
  const textAsks = new Map<number, { requestId: string; toolCallId: string | null; questions: AcpAskQuestion[] }>();
  /** `elicitation/create` forms, and questions sent as permission requests. */
  const pendingForms = new Map<string, { form: Elicitation } | { permission: AskQuestion; options: Json[] }>();
  const formApproval = (requestId: string | number, questions: AskQuestion[]): StructuredApproval =>
    ({ requestId, kind: 'other', title: askTitle(questions), detail: null, questions });
  const askApproval = (requestId: string | number, kind: AcpAskKind | 'antigravity', questions: AcpAskQuestion[]): StructuredApproval => {
    const card = acpAskCard(kind, questions);
    return { requestId, kind: 'other', title: askTitle(card), detail: null, questions: card };
  };

  function applyConfigOptions(sessionId: number, value: unknown): void {
    const record = rec(value);
    if (!record || !Array.isArray(record.configOptions)) return;
    // A config update names the models and the active model's thought_level;
    // keep what the full list already learned for other models, while letting
    // the server's current thought_level (or its absence) govern the selected one.
    const known = new Map((stores.get(sessionId)?.models ?? []).map((model) => [model.id, model]));
    const selected = currentConfigValue(record, 'model');
    const thought = effortChoices(record);
    const effort = rememberEffortId(sessionId, record);
    const models = modelsFrom(record).map((model) => {
      const prev = known.get(model.id);
      if (selected && model.id === selected) {
        return {
          ...prev,
          ...model,
          efforts: thought.hasOption ? thought.efforts : [],
          defaultEffort: thought.hasOption ? (thought.current ?? model.defaultEffort ?? prev?.defaultEffort ?? null) : null,
          description: model.description ?? prev?.description ?? null,
        };
      }
      return model.efforts.length
        ? model
        : {
            ...prev,
            ...model,
            efforts: prev?.efforts ?? [],
            description: model.description ?? prev?.description ?? null,
            defaultEffort: model.defaultEffort ?? prev?.defaultEffort ?? null,
          };
    });
    const mode = currentConfigValue(record, 'mode');
    const permissions = permissionConfig(record);
    const runtime = sessions.get(sessionId);
    if (runtime) {
      runtime.permissions = permissions;
      const picker = configOptionsFrom(record).find((option) => option.category === 'model' || configOptionId(option)?.toLowerCase() === 'model');
      runtime.modelConfigId = picker ? configOptionId(picker) ?? undefined : undefined;
    }
    stores.update(sessionId, (state) => ({
      // ACP config_option_update replaces the complete list, so an empty
      // model select means the server currently exposes no model catalogue.
      models,
      model: selected && models.some((model) => model.id === selected)
        ? selected
        : state.model && models.some((model) => model.id === state.model) ? state.model : models[0]?.id ?? null,
      effort: thought.hasOption ? (effort ?? state.effort) : null,
      mode: mode ?? state.mode,
      availableAccessModes: permissionChoices(permissions?.choices ?? advertisedPermissionModes(runtime?.modes ?? [])),
    }));
  }

  type StartOptions = { access?: StructuredAccess; resumeId?: string | null; model?: string | null; effort?: string | null; accountId?: string | null; standaloneBrowser?: { ownerId: string; label?: string } };
  // Without the gate, two starts close together each spawned an agent and the
  // later `session/new` reply wrote its id onto the OTHER process — every
  // prompt then failed with "session not found". One gate per provider, like
  // its `sessions` map.
  const startGate = createStartGate();
  function start(sessionId: number, cwd: string, options: StartOptions = {}): Promise<void> {
    return startGate(sessionId, () => sessions.has(sessionId), () => startSession(sessionId, cwd, options));
  }

  async function startSession(sessionId: number, cwd: string, options: StartOptions): Promise<void> {
    if (sessions.has(sessionId)) return;
    const launch = resolveAcpLaunch(agent);
    stores.set(sessionId, initialStructuredState(options.access, stores.get(sessionId) ?? undefined));
    resetAutoCompact(sessionId);
    let stderr: ReturnType<typeof stderrTail> | null = null;
    let openedSession: AcpSession | null = null;
    let exited = false;
    try {
      const accountEnv = await accountEnvFor(agent, options.accountId);
      let mcpEnv: Record<string, string> = {};
      try {
        const { chatIdentityEnv, injectMcpConfigForAgent, BROWSER_STARTUP_TIMEOUT_MS, BROWSER_TOOL_TIMEOUT_MS } = await import('$lib/stores/mcpBridge');
        await injectMcpConfigForAgent(
          launch.command,
          cwd,
          options.standaloneBrowser ? { standaloneBrowser: options.standaloneBrowser } : undefined,
        );
        mcpEnv = {
          MCP_TIMEOUT: String(BROWSER_STARTUP_TIMEOUT_MS),
          MCP_TOOL_TIMEOUT: String(BROWSER_TOOL_TIMEOUT_MS),
          ...await chatIdentityEnv(sessionId),
        };
      } catch {
        // Best-effort: agent still starts if MCP config sync is unavailable.
      }
      const launchedAt = Date.now();
      const session = await openAgentSession(launch.command, [...antigravityHomeArgs(launch.command, accountEnv), ...launch.args], cwd, { ...mcpEnv, ...(launch.env ?? {}), ...accountEnv, ...await prepareStructuredVisuals(sessionId), ...aboutYouEnv() });
      openedSession = session;
      stderr = stderrTail(session);
      const tail = stderr;
      sessions.set(sessionId, { session, sessionId: '', cwd });
      await session.onNotification((notification) => onNotification(sessionId, notification));
      await session.onRequest((request) => onRequest(sessionId, request));
      // A turn a phone started has no reply here to end it, so the server says when it is over.
      let serverTurn = false;
      await session.onServerEvent?.((event) => {
        if (sessions.get(sessionId)?.session !== session) return;
        if (event.type === 'user') {
          if (event.briefed) paneContextDelivered(sessionId);
          serverTurn = true;
          activeAssistantIds.delete(sessionId);
          activeReasoningIds.delete(sessionId);
          textAsks.delete(sessionId);
          stores.upsert(sessionId, { id: event.id, kind: 'user', text: event.text });
          stores.update(sessionId, { status: 'working', error: null, approvals: [], stoppedTurn: null });
        } else if (event.type === 'answered') {
          permissionOptions.delete(String(event.requestId));
          pendingForms.delete(askKey(sessionId, event.requestId));
          pendingAsks.delete(askKey(sessionId, event.requestId));
          stores.update(sessionId, (state) => withoutApproval(state, event.requestId));
        } else if (event.type === 'idle' && serverTurn) {
          serverTurn = false;
          stores.update(sessionId, (state) => state.status !== 'working' ? {} : { status: 'ready', approvals: [], stoppedTurn: null, subagents: subagents.endTurn(sessionId, state.subagents, false) });
        }
      });
      await session.onExit(() => {
        exited = true;
        if (sessions.get(sessionId)?.session !== session) return;
        sessions.delete(sessionId);
        backgroundTasks.forget(sessionId);
        const reason = tail.text();
        stores.update(sessionId, (state) => {
          if (state.status === 'closed') return {};
          const error = reason ? `${launch.label} stopped: ${reason}` : state.error ?? `${launch.label} stopped.`;
          return {
            status: 'failed',
            error,
            // They ran under the agent, so they stopped with it.
            backgroundTasks: [],
            subagents: endOpenChildren(state.subagents, `${launch.label} stopped before this subagent finished.`),
            ...(state.status === 'working' ? { stoppedTurn: { reason: 'error', detail: error, at: Date.now() } } : {}),
          };
        });
      });
      const initialized = await withTimeout(initializeAcp(session, ELICITATION_AGENTS.has(agent) ? { ...ACP_NO_CLIENT_TOOLS, elicitation: { form: {} } } : ACP_NO_CLIENT_TOOLS), 60_000, `${launch.label} did not answer initialize`);
      const methods = initialized.authMethods.map((method) => str(rec(method)?.id)).filter((id): id is string => !!id);
      if (launch.authMethod && methods.includes(launch.authMethod)) {
        await withTimeout(authenticateAcp(session, launch.authMethod), 30_000, `${launch.label} did not finish signing in`);
      }
      let mcpServers: unknown[] = [];
      try {
        const { structuredAcpMcpServers } = await import('$lib/stores/mcpBridge');
        mcpServers = await structuredAcpMcpServers(
          cwd,
          initialized.agentCapabilities,
          { standaloneBrowser: options.standaloneBrowser, sessionId },
        );
      } catch {
        mcpServers = [];
      }
      const open = (servers: unknown[]) => withTimeout(
        options.resumeId
          ? session.request<Json>('session/load', { sessionId: options.resumeId, cwd, mcpServers: servers })
          : createAcpNativeSession(session, cwd, null, servers),
        90_000,
        `${launch.label} did not open a session`,
      );
      let created: unknown;
      let resumeId = options.resumeId ?? null;
      try {
        created = await open(mcpServers);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (exited) throw error;
        const needsAuth = /auth|sign.?in|log.?in|credential/i.test(message);
        if (resumeId) {
          if (!needsAuth && mcpServers.length > 0 && /invalid params|mcp/i.test(message)) {
            created = await open([]);
          } else {
            // An explicit resume must keep the native conversation and its owner.
            throw new Error(`Could not resume ${launch.label} session ${resumeId}: ${message}`);
          }
        } else if (!needsAuth && mcpServers.length > 0) {
          // Some ACP agents reject certain MCP server transports in session/new
          // even when they load the same servers from their config file on disk.
          try {
            created = await open([]);
          } catch {
            throw error;
          }
        } else {
          // An agent that wants sign-in first says so on session/new; sign in
          // with the method it offers that reuses its saved login, then retry.
          const fallback = launch.authMethod ?? methods[0];
          if (!fallback || !needsAuth) throw error;
          await withTimeout(authenticateAcp(session, fallback), 30_000, `${launch.label} did not finish signing in`);
          try {
            created = await open(mcpServers);
          } catch (retryError) {
            if (exited || mcpServers.length === 0) throw retryError;
            created = await open([]);
          }
        }
      }
      const createdRecord = created as Json;
      const nativeId = str(createdRecord.sessionId) ?? resumeId;
      if (!nativeId) throw new Error(`${launch.label} did not return a session id`);
      const runtime = sessions.get(sessionId);
      // This pane was closed or handed to another process while we waited: the
      // id belongs to OUR process only, so never write it onto someone else's.
      if (runtime?.session !== session) {
        await session.close().catch(() => undefined);
        return;
      }
      if (runtime) {
        runtime.sessionId = nativeId;
        backgroundTasks.opened(sessionId, nativeId, launchedAt);
        runtime.modes = advertisedModes(createdRecord);
        const picker = configOptionsFrom(createdRecord).find((option) => option.category === 'model' || configOptionId(option)?.toLowerCase() === 'model');
        runtime.modelConfigId = picker ? configOptionId(picker) ?? undefined : undefined;
        runtime.permissions = permissionConfig(createdRecord);
        stores.update(sessionId, {
          availableAccessModes: permissionChoices(runtime.permissions?.choices ?? advertisedPermissionModes(runtime.modes)),
        });
      }
      // Best effort: a mode the agent doesn't have must never stop the chat.
      await applyAccessMode(sessionId, stores.get(sessionId)?.access ?? 'ask');
      const models = modelsFrom(createdRecord).length ? modelsFrom(createdRecord) : modelsFrom(initialized);
      // Saved records created before v2 configOptions may still carry an
      // effort-suffixed id (e.g. `gemini-4-neon-high`); split it cleanly.
      let requestedModel = options.model ?? null;
      let requestedEffort = options.effort ?? null;
      if (requestedModel && !models.some((m) => m.id === requestedModel)) {
        const suffixed = requestedModel.match(/^(.+)-(minimal|low|medium|high|xhigh|max|ultra)$/i);
        if (suffixed && models.some((m) => m.id === suffixed[1])) {
          requestedModel = suffixed[1];
          requestedEffort = requestedEffort ?? suffixed[2].toLowerCase();
        }
      }
      const initialModel = currentConfigValue(createdRecord, 'model')
        ?? str(rec(createdRecord.models)?.currentModelId)
        ?? str(createdRecord.currentModelId)
        ?? models.find((model) => model.isDefault)?.id
        ?? models[0]?.id
        ?? null;
      const selected = (requestedModel && models.some((m) => m.id === requestedModel) ? requestedModel : null)
        ?? initialModel;
      const currentEffort = rememberEffortId(sessionId, createdRecord);
      stores.update(sessionId, {
        status: 'ready',
        error: null,
        models,
        model: selected,
        mode: currentConfigValue(createdRecord, 'mode') ?? stores.get(sessionId)?.mode ?? null,
        threadId: nativeId,
        effort: requestedEffort ?? currentEffort,
      });
      if (runtime) {
        const applyInitialEffort = () => {
          if (!requestedEffort) return;
          void runtime.session.request<Json>('session/set_config_option', {
            sessionId: runtime.sessionId,
            configId: effortId(sessionId),
            value: requestedEffort,
          }).then((result) => applyConfigOptions(sessionId, result)).catch(() => undefined);
        };
        if (requestedModel && selected === requestedModel && requestedModel !== initialModel) {
          void applyModelChange(sessionId, runtime, requestedModel).then(applyInitialEffort);
        } else if (requestedEffort && requestedEffort !== currentEffort) {
          applyInitialEffort();
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = stderr?.text();
      if (openedSession && sessions.get(sessionId)?.session === openedSession) {
        sessions.delete(sessionId);
        backgroundTasks.forget(sessionId);
        await openedSession.close().catch(() => undefined);
      }
      stores.update(sessionId, { status: 'failed', error: reason && !message.includes(reason) ? `${message}: ${reason}` : message });
    }
  }

  async function runPrompt(
    sessionId: number,
    runtime: { session: AcpSession; sessionId: string; cwd: string; modes?: string[] },
    promptText: string,
    imageBlocks: ReturnType<typeof acpImageBlocks>,
    onSent?: () => void,
  ): Promise<void> {
    // A typed message or resume supersedes a question card left from the last turn.
    textAsks.delete(sessionId);
    stores.update(sessionId, { status: 'working', error: null, approvals: [], stoppedTurn: null });
    try {
      const result = await promptAcpNativeSession(runtime.session, runtime.sessionId, promptText, imageBlocks);
      onSent?.();
      if (sessions.get(sessionId) !== runtime) return;
      const stopReason = result?.stopReason;
      // Grok sends no usage update; the conversation's size comes back with the turn.
      const total = rec(result?._meta)?.totalTokens;
      if (agent === 'grok' && typeof total === 'number' && total > 0) stores.update(sessionId, { contextUsed: total });
      const asked = stopReason === 'cancelled' ? undefined : textAsks.get(sessionId);
      if (!asked) textAsks.delete(sessionId);
      const stoppedTurn = stopReason === 'cancelled'
        ? { reason: 'interrupted' as const, detail: null, at: Date.now() }
        : stopReason && stopReason !== 'end_turn'
          ? {
              reason: (stopReason === 'max_tokens' || stopReason === 'max_turn_requests' ? 'max_tokens' : 'stopped') as 'max_tokens' | 'stopped',
              detail: stopReason.replace(/_/g, ' '),
              at: Date.now(),
            }
          : null;
      stores.update(sessionId, (state) => state.status !== 'working' ? {} : {
        status: 'ready',
        approvals: asked ? [askApproval(asked.requestId, 'antigravity', asked.questions)] : [],
        stoppedTurn,
        subagents: subagents.endTurn(sessionId, state.subagents, stopReason === 'cancelled'),
        ...(stopReason && stopReason !== 'end_turn' && stopReason !== 'cancelled'
          ? { error: `Turn stopped (${stopReason.replace(/_/g, ' ')}).` }
          : {}),
      });
      // Only after a turn that finished cleanly and is waiting on nothing.
      if (!asked && !stoppedTurn) compactIfDue(sessionId, runtime);
    } catch (error) {
      if (sessions.get(sessionId) !== runtime) return;
      const message = error instanceof Error ? error.message : String(error);
      stores.update(sessionId, (state) => state.status !== 'working' ? {} : {
        status: 'ready',
        approvals: [],
        error: message,
        stoppedTurn: { reason: 'error', detail: message, at: Date.now() },
        subagents: subagents.endTurn(sessionId, state.subagents, false),
      });
    }
  }

  function compactIfDue(sessionId: number, runtime: Parameters<typeof runPrompt>[1]): void {
    const state = stores.get(sessionId);
    if (!state || state.status !== 'ready' || state.approvals.length || !offersCompact(state.availableCommands)) return;
    if (!autoCompactDue(sessionId, state.contextUsed)) return;
    stores.upsert(sessionId, autoCompactNotice(sessionId, state.contextUsed!));
    // Marks the chat working at once, so a queued follow-up waits for it.
    void runPrompt(sessionId, runtime, '/compact', []);
  }

  async function send(sessionId: number, text: string, images: string[] = []): Promise<void> {
    const runtime = sessions.get(sessionId);
    if (!runtime || (!text.trim() && !images.length)) return;
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    const dataUrls = await imageDataUrlsFor(images);
    // Nothing readable and no text: say so instead of staying "working" forever.
    if (!text.trim() && !dataUrls.length) {
      stores.update(sessionId, { status: 'ready', error: 'Those attachments could not be read as images.' });
      return;
    }
    stores.upsert(sessionId, { id: `user-${Date.now()}`, kind: 'user', text, images: dataUrls.length ? dataUrls : undefined });
    const wire = paneWireText(sessionId, text);
    // ACP `session/prompt` stays open until the entire turn completes. Launch
    // it in the background after marking the session working so the composer
    // releases `sending` immediately and allows queuing follow-up messages
    // mid-turn (matching Codex, Claude, and Pi).
    void runPrompt(sessionId, runtime, wire.text, acpImageBlocks(dataUrls), () => wire.sent());
  }

  async function resumeTurn(sessionId: number): Promise<void> {
    const runtime = sessions.get(sessionId);
    if (!runtime) return;
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    void runPrompt(sessionId, runtime, RESUME_TURN_PROMPT, []);
  }

  async function interrupt(sessionId: number): Promise<void> {
    const runtime = sessions.get(sessionId);
    if (!runtime) return;
    // `session/cancel` is a notification in ACP: a request would wait forever.
    try { await runtime.session.notify('session/cancel', { sessionId: runtime.sessionId }); } catch { /* already idle */ }
  }

  async function applyModelChange(
    sessionId: number,
    runtime: { session: AcpSession; sessionId: string; modelConfigId?: string },
    model: string,
  ): Promise<void> {
    // Prefer ACP v2 `session/set_config_option` when the server advertised a
    // `model` config option (e.g. Antigravity), so it returns fresh
    // `configOptions` including the new model's `thought_level` options.
    if (runtime.modelConfigId) {
      try {
        const result = await runtime.session.request<Json>('session/set_config_option', {
          sessionId: runtime.sessionId,
          configId: runtime.modelConfigId,
          value: model,
        });
        applyConfigOptions(sessionId, result);
        return;
      } catch {
        // Fall through to legacy `session/set_model`.
      }
    }
    try {
      const result = await setAcpSessionModel(runtime.session, runtime.sessionId, model);
      applyConfigOptions(sessionId, result);
    } catch {
      try {
        const result = await runtime.session.request<Json>('session/set_config_option', {
          sessionId: runtime.sessionId,
          configId: runtime.modelConfigId ?? 'model',
          value: model,
        });
        applyConfigOptions(sessionId, result);
      } catch {
        // Best-effort: local selection already updated.
      }
    }
  }

  function setModel(sessionId: number, model: string): void {
    stores.update(sessionId, { model });
    const runtime = sessions.get(sessionId);
    if (runtime) void applyModelChange(sessionId, runtime, model);
  }

  function setEffort(sessionId: number, effort: string): void {
    stores.update(sessionId, { effort });
    const runtime = sessions.get(sessionId);
    if (runtime) void runtime.session.request<Json>('session/set_config_option', { sessionId: runtime.sessionId, configId: effortId(sessionId), value: effort })
      .then((result) => applyConfigOptions(sessionId, result)).catch(() => undefined);
  }

  function setAccess(sessionId: number, access: StructuredAccess): void {
    stores.update(sessionId, { access });
    void applyAccessMode(sessionId, access);
  }

  /**
   * Put the agent in the permission mode matching `access`, only if it
   * advertises one. Most ACP agents have no such mode (OpenCode's modes are
   * build/plan personas, Cursor's agent/plan/ask, Grok has none): for them
   * access is enforced by how Spacron answers their permission requests
   * (`onRequest`). Never throws.
   */
  async function applyAccessMode(sessionId: number, access: StructuredAccess): Promise<void> {
    const runtime = sessions.get(sessionId);
    if (!runtime) return;
    if (runtime.permissions) {
      const { id, choices } = runtime.permissions;
      const value = choices[access];
      if (!value) return;
      try {
        const result = await runtime.session.request<Json>('session/set_config_option', {
          sessionId: runtime.sessionId, configId: id, value,
        });
        applyConfigOptions(sessionId, result);
      } catch {
        // The client still handles permission requests when the server refuses.
      }
      return;
    }
    const discovered = advertisedPermissionModes(runtime.modes ?? []);
    const modeId = discovered ? discovered[access] : permissionModeFor(runtime.modes ?? [], access, agent);
    if (!modeId) return;
    try {
      const result = await setAcpSessionMode(runtime.session, runtime.sessionId, modeId);
      applyConfigOptions(sessionId, result);
    } catch {
      // The agent refused; permission answers still follow `access`.
    }
  }

  async function answerApproval(sessionId: number, requestId: string | number, decision: 'accept' | 'acceptForSession' | 'decline', optionId?: string, answers?: AskAnswer[]): Promise<void> {
    const runtime = sessions.get(sessionId);
    const late = textAsks.get(sessionId);
    if (late && late.requestId === requestId) {
      textAsks.delete(sessionId);
      stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
      // Not awaited: it settles only when the whole next turn does. Send
      // straight through `runPrompt` without inserting a redundant user bubble
      // repeating the question text (the answered receipt shows the choice,
      // matching Codex's question-card flow).
      if (decision !== 'decline' && runtime && allAnswered(acpAskCard('antigravity', late.questions), answers)) {
        const reply = askReplyText(late.questions, answers);
        if (reply) {
          activeAssistantIds.delete(sessionId);
          activeReasoningIds.delete(sessionId);
          void runPrompt(sessionId, runtime, reply, []);
        }
      }
      return;
    }
    const form = pendingForms.get(askKey(sessionId, requestId));
    if (form) {
      pendingForms.delete(askKey(sessionId, requestId));
      stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
      if ('form' in form) {
        const complete = decision !== 'decline' && allAnswered(form.form.questions, answers);
        await runtime?.session.respond(requestId, complete ? elicitationAccept(form.form, answers!) : ELICITATION_DECLINE);
      } else {
        const chosen = decision !== 'decline' && allAnswered([form.permission], answers) ? answers![0].optionIds[0] : undefined;
        await runtime?.session.respond(requestId, permissionOutcome(form.options, chosen ? 'accept' : 'decline', chosen));
      }
      return;
    }
    const ask = pendingAsks.get(askKey(sessionId, requestId));
    if (ask) {
      pendingAsks.delete(askKey(sessionId, requestId));
      stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
      const complete = decision !== 'decline' && allAnswered(acpAskCard(ask.kind, ask.questions), answers);
      await runtime?.session.respond(requestId, complete ? acpAskAnswer(ask.kind, ask.questions, answers!) : acpAskSkip(ask.kind));
      return;
    }
    stores.update(sessionId, (state) => ({ approvals: state.approvals.filter((approval) => approval.requestId !== requestId) }));
    if (!runtime) return;
    await runtime.session.respond(requestId, permissionOutcome(permissionOptions.get(String(requestId)) ?? [], decision, optionId));
    permissionOptions.delete(String(requestId));
    const approvedTool = permissionTools.get(askKey(sessionId, requestId));
    permissionTools.delete(askKey(sessionId, requestId));
    if (approvedTool) commandTimer.restart(sessionId, approvedTool);
  }

  async function close(sessionId: number): Promise<void> {
    const runtime = sessions.get(sessionId);
    sessions.delete(sessionId);
    activeAssistantIds.delete(sessionId);
    activeReasoningIds.delete(sessionId);
    textAsks.delete(sessionId);
    effortIds.delete(sessionId);
    subagents.forget(sessionId);
    backgroundTasks.forget(sessionId);
    commandTimer.forget(sessionId);
    stores.delete(sessionId);
    await runtime?.session.close().catch(() => undefined);
  }

  function onRequest(sessionId: number, request: AcpServerRequest): void {
    const params = request.params ?? {};
    if (request.method === 'elicitation/create') {
      const form = parseElicitation(params);
      if (!form) {
        void sessions.get(sessionId)?.session.respond(request.requestId, ELICITATION_DECLINE);
        return;
      }
      pendingForms.set(askKey(sessionId, request.requestId), { form });
      stores.update(sessionId, (state) => ({ approvals: [...state.approvals, formApproval(request.requestId, form.questions)] }));
      return;
    }
    if (request.method.includes('permission') || request.method.includes('request_permission')) {
      const toolCall = rec(params.toolCall);
      const options = (Array.isArray(params.options) ? params.options : []).map(rec).filter((option): option is Json => option !== null);
      const access = stores.get(sessionId)?.access ?? 'ask';
      const autoAnswer = get(chatAutoAnswerInline);
      const offered = approvalOptions(options);
      // A question dressed as a permission request: no access level may answer it.
      if (isPermissionQuestion(offered)) {
        const permission = permissionQuestion(str(toolCall?.title) ?? 'The agent has a question', offered);
        pendingForms.set(askKey(sessionId, request.requestId), { permission, options });
        stores.update(sessionId, (state) => ({ approvals: [...state.approvals, formApproval(request.requestId, [permission])] }));
        return;
      }
      const toolKind = str(toolCall?.kind);
      // A side chat answering a question may read, and nothing else.
      if (sideQuestionLocked(sessionId) && !questionAllowsKind(toolKind)) {
        void sessions.get(sessionId)?.session.respond(request.requestId, permissionOutcome(options, 'decline')).catch(() => undefined);
        return;
      }
      const outcome = agent === 'antigravity'
        ? acpApprovalDecision(
            access === 'ask' ? 'supervised' : access,
            toolKind ?? undefined,
            offered.map(({ id, label, kind }) => ({ id, label, kind: kind ?? undefined })),
            { toolCallId: str(toolCall?.toolCallId) ?? undefined },
          )
        : null;
      if (outcome || (agent !== 'antigravity' && autoApproves(access, toolKind, autoAnswer))
        || (toolKind !== 'execute' && autoAllowsDesktopTool(str(toolCall?.title) ?? ''))) {
        void sessions.get(sessionId)?.session.respond(request.requestId, permissionOutcome(options, 'accept', outcome?.option.id)).catch(() => undefined);
        return;
      }
      permissionOptions.set(String(request.requestId), options);
      const askedTool = str(toolCall?.toolCallId);
      if (askedTool) permissionTools.set(askKey(sessionId, request.requestId), askedTool);
      stores.update(sessionId, (state) => ({ approvals: [...state.approvals, { requestId: request.requestId, kind: 'other', title: str(toolCall?.title) ?? 'Allow this agent action?', detail: str(params.title) ?? str(params.description) ?? str(params.command) ?? str(toolCall?.kind), ...(offered.length ? { options: offered } : {}) }] }));
    } else {
      const kind = askKindFor(request.method);
      const parsed = kind ? parseAcpQuestions(kind, params) : null;
      if (kind && parsed) {
        // Cursor titles the whole request; it stands in for a missing question header.
        const questions = parsed.questions.map((q) => ({ ...q, header: q.header ?? parsed.title }));
        pendingAsks.set(askKey(sessionId, request.requestId), { kind, questions });
        stores.update(sessionId, (state) => ({ approvals: [...state.approvals, askApproval(request.requestId, kind, questions)] }));
        return;
      }
      if (request.method === 'cursor/task') trackCursorTask(sessionId, params);
      void sessions.get(sessionId)?.session.respond(request.requestId, {}, { code: -32601, message: `Spacron cannot answer ${request.method}` });
    }
  }

  /** Returns true for an update that belongs to a subagent, not to this chat. */
  function trackSubagents(sessionId: number, update: Json): boolean {
    const state = stores.get(sessionId);
    if (!state) return false;
    // A child starts only during a turn, so replayed history raises none.
    const { children, consumed } = subagents.observe(sessionId, update, state.subagents, state.status === 'working');
    if (children !== state.subagents) stores.update(sessionId, { subagents: children });
    return consumed;
  }

  /** Cursor's docs describe `cursor/task`, sent when one of its subagents finishes. */
  function trackCursorTask(sessionId: number, params: Json): void {
    trackSubagents(sessionId, {
      sessionUpdate: 'tool_call_update', toolCallId: params.toolCallId, status: 'completed',
      rawInput: { description: params.description, prompt: params.prompt, model: params.model, subagentType: str(params.subagentType) ?? 'subagent' },
    });
  }

  function onNotification(sessionId: number, notification: Json): void {
    const params = rec(notification.params) ?? notification;
    const update = rec(params.update) ?? params;
    if (notification.method === 'cursor/task') {
      trackCursorTask(sessionId, params);
      return;
    }
    if (trackSubagents(sessionId, update)) return;
    backgroundTasks.observe(sessionId, update);
    applyConfigOptions(sessionId, update);
    if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
      const availableCommands = update.availableCommands.flatMap((entry) => {
        const command = rec(entry);
        const name = str(command?.name)?.trim();
        return name ? [{ name: '/' + name.replace(/^\//, ''), description: str(command?.description) ?? '' }] : [];
      });
      stores.update(sessionId, { availableCommands });
      return;
    }

    // Only during a turn, so replayed history never raises an old question.
    const workingTurn = stores.get(sessionId)?.status === 'working';
    if (agent === 'antigravity' && workingTurn) {
      const questions = parseAntigravityAsk(update);
      if (questions) {
        const toolCallId = str(update.toolCallId);
        textAsks.set(sessionId, { requestId: `ask-${toolCallId ?? ++segmentSequence}`, toolCallId, questions });
        // Hide the raw `ask_question` tool row — the AskCard itself represents
        // the question, matching Codex's `requestUserInput`.
        return;
      }
    }
    // The agent's own slash commands, for the chat's `/` menu.
    const published = acpCommandsFrom(notification);
    const cwd = sessions.get(sessionId)?.cwd;
    if (published && cwd) setAgentCommands(agent, cwd, published);
    const kind = String(update.sessionUpdate ?? update.type ?? '').toLowerCase().replace(/[-\s]/g, '_');
    const isAssistantChunk = kind === 'agent_message_chunk' || kind === 'assistant_message_chunk' || kind === 'text_delta' || kind === 'message_chunk';
    const isReasoningChunk = kind === 'agent_thought_chunk' || kind === 'assistant_thought_chunk' || kind === 'thought_chunk' || kind === 'reasoning_chunk';
    // After Antigravity calls `ask_question`, its ACP server also echoes the
    // same questions as plain assistant text and a tool_call_update. Suppress
    // both so the user sees the questions ONLY in the AskCard (like Codex).
    if (agent === 'antigravity' && workingTurn) {
      const activeAsk = textAsks.get(sessionId);
      if (activeAsk) {
        const updateToolId = str(update.toolCallId);
        if (
          isAssistantChunk
          || update.name === 'ask_question'
          || (activeAsk.toolCallId && updateToolId === activeAsk.toolCallId)
        ) {
          return;
        }
      }
    }
    // A reply after tools is a new message, even when the provider reuses its
    // transport id. Appending it to earlier commentary moves the answer above
    // the tools and makes the activity appear to arrive after the final reply.
    const toolCallId = str(update.toolCallId);
    const existingTool = kind === 'tool_call_update' && toolCallId
      && stores.get(sessionId)?.items.some((entry) => entry.id === toolCallId && entry.kind === 'tool');
    if (isAssistantChunk) activeReasoningIds.delete(sessionId);
    else if (isReasoningChunk || (!existingTool && (kind.includes('tool_call') || kind.includes('tool_result'))) || kind.includes('user_message')) {
      activeAssistantIds.delete(sessionId);
      if (!isReasoningChunk) activeReasoningIds.delete(sessionId);
    }
    const fallbackId = isAssistantChunk
      ? (activeAssistantIds.get(sessionId) ?? `acp-${sessionId}-assistant-${++segmentSequence}`)
      : isReasoningChunk
        ? (activeReasoningIds.get(sessionId) ?? `acp-${sessionId}-reasoning-${++segmentSequence}`)
        : `acp-${sessionId}-event-${++segmentSequence}`;
    if (isAssistantChunk && fallbackId) activeAssistantIds.set(sessionId, fallbackId);
    if (isReasoningChunk && fallbackId) activeReasoningIds.set(sessionId, fallbackId);
    const item = chatItemForAcpUpdate(agent, notification, fallbackId);
    if (item) {
      if ((isAssistantChunk || isReasoningChunk) && (item.kind === 'assistant' || item.kind === 'reasoning')) stores.append(sessionId, fallbackId!, item.kind, item.text);
      else {
        if (item.kind === 'tool' && item.toolData) {
          const previous = stores.get(sessionId)?.items.find((entry) => entry.id === item.id);
          item.toolData = { ...rec(previous?.toolData), ...rec(item.toolData) };
        }
        if (item.kind === 'tool') {
          if (item.toolStatus === 'running') {
            if (rec(item.toolData)?.acpKind === 'execute') commandTimer.start(sessionId, item.id);
          } else if (item.toolStatus) {
            const durationMs = commandTimer.finish(sessionId, item.id);
            if (durationMs) item.durationMs = durationMs;
          }
        }
        stores.upsert(sessionId, item);
      }
    }
    // A session update can be tool progress or replayed history. The prompt
    // request owns the working state and its result settles the turn.
    if (kind.includes('usage')) {
      const usage = rec(update.usage) ?? update;
      const num = (...vals: unknown[]): number | null => {
        for (const v of vals) if (typeof v === 'number' && Number.isFinite(v)) return v;
        return null;
      };
      const used = num(usage.used, usage.totalTokens, usage.inputTokens);
      // ACP's `usage_update` calls the window `size`.
      const window = num(usage.size, usage.contextWindow, usage.modelContextWindow);
      const costRec = rec(usage.cost) ?? rec(update.cost);
      const cost = costRec && typeof costRec.amount === 'number' && Number.isFinite(costRec.amount) && typeof costRec.currency === 'string'
        ? { amount: costRec.amount, currency: costRec.currency }
        : null;
      const inputTokens = num(usage.inputTokens, usage.input_tokens);
      const cachedTokens = num(usage.cachedReadTokens, usage.cachedInputTokens, usage.cacheReadTokens, usage.cache_read_input_tokens);
      const cacheWriteTokens = num(usage.cacheWriteTokens, usage.cacheCreationTokens, usage.cache_creation_input_tokens);
      const outputTokens = num(usage.outputTokens, usage.output_tokens);
      const reasoningTokens = num(usage.thoughtTokens, usage.reasoningTokens, usage.reasoningOutputTokens, usage.reasoning_tokens);
      const hasStats = inputTokens != null || cachedTokens != null || cacheWriteTokens != null || outputTokens != null || reasoningTokens != null || cost != null;
      const rawCats = Array.isArray(usage.categories) ? usage.categories : Array.isArray(usage.breakdown) ? usage.breakdown : null;
      const breakdown = rawCats
        ? rawCats.flatMap((entry) => {
            const c = rec(entry);
            return c && typeof c.name === 'string' && typeof c.tokens === 'number' && c.tokens > 0 && (c.kind == null || c.kind === 'used')
              ? [{ name: c.name, tokens: c.tokens }]
              : [];
          })
        : null;
      stores.update(sessionId, (s) => ({
        contextUsed: used,
        contextWindow: window,
        ...(breakdown && breakdown.length ? { contextBreakdown: breakdown } : {}),
        ...(hasStats
          ? {
              contextStats: {
                ...(s.contextStats ?? {}),
                ...(inputTokens != null ? { inputTokens } : {}),
                ...(inputTokens != null && outputTokens != null ? {
                  sessionUsage: { input: inputTokens, cached: cachedTokens ?? 0, output: outputTokens },
                } : {}),
                ...(cachedTokens != null ? { cachedTokens } : {}),
                ...(cacheWriteTokens != null ? { cacheWriteTokens } : {}),
                ...(outputTokens != null ? { outputTokens } : {}),
                ...(reasoningTokens != null ? { reasoningTokens } : {}),
                ...(cost ? { cost } : {}),
              } satisfies ContextTokenStats,
            }
          : {}),
      }));
    }
    if (kind.includes('error')) stores.update(sessionId, { error: textFrom(update.error ?? update.message ?? update) || 'The agent reported an error.' });
  }

  return {
    agent,
    label: launchLabel,
    capabilities: capabilitiesForAgent(agent),
    get: stores.get.bind(stores),
    subscribe: stores.subscribe.bind(stores),
    start,
    send,
    resumeTurn,
    interrupt,
    setModel,
    setEffort,
    setAccess,
    answerApproval,
    close,
    models: (sessionId) => stores.get(sessionId)?.models ?? [],
    processId: (sessionId) => sessions.get(sessionId)?.session.id ?? null,
    conversationId: (sessionId) => stores.get(sessionId)?.threadId ?? null,
    subagents: (sessionId) => stores.get(sessionId)?.subagents ?? [],
  };
}

export function createAcpProvider(agent: string): StructuredChatProvider {
  return makeProvider(agent);
}

export const acpProvider = createAcpProvider('opencode');
