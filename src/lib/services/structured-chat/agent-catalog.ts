import { getAgentPresetCatalog } from '$lib/stores/runs';
import { customAgents, getCustomAgents, getRemovedPresetAgents, removedPresetAgents } from '$lib/stores/customAgents';
import { acpDisabledCommands, acpExplicitCommands, acpRegistryEnabled, acpCommandOverrides, discoveredAcpCommands, getExplicitAcpCommands } from '$lib/stores/acpRegistry';
/**
 * Unified Agent -> Model -> Reasoning catalog for structured chats (standalone
 * and in-project). Reads live provider catalogs, persisted structured catalogs,
 * cached CLI probes, install status, and reasoning effort levels without booting
 * any CLI process upfront.
 */
import { useMemo } from 'react';
import { get } from '$lib/stores/storeCompat';
import { useStore } from '$lib/react/useStore';
import { haveAgentDetection, installedAgentCommands, usageState } from '$lib/stores/usage';
import { favouriteAgentCommands } from '$lib/stores/agentFavourites';
import { installDocsFor } from '$lib/services/agent-install';
import {
  freshLiveAgentProviderModels,
  loadLiveAgentProviderModels,
  peekLiveAgentProviderModels,
} from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import { reasoningLevelsFor } from '$lib/services/orchestrator/reasoning-levels';
import type { ChatReasoningEffort } from '$lib/types/chat';
import { cachedModelCatalog, rememberModelCatalog } from './model-catalog';
import { customAgentModels } from '$lib/stores/settings';
import { customModelsForAgent, mergeCustomAgentModels } from '$lib/services/custom-agent-models';
import { commandForStructuredAgent, structuredChatAgentFor, type StructuredChatAgent } from './panes';
import type { StructuredChatState, StructuredModel } from './provider';

export interface StructuredAgentDef {
  agent: StructuredChatAgent;
  command: string;
  name: string;
}

export interface StructuredAgentEntry extends StructuredAgentDef {
  installed: boolean;
  installDocs: { url: string; known: boolean };
}

export interface TerminalAgentEntry {
  command: string;
  name: string;
  installed: boolean;
  installDocs: { url: string; known: boolean };
  note?: string;
  isCustom?: boolean;
}

export const STRUCTURED_AGENT_DEFS: readonly StructuredAgentDef[] = [
  { agent: 'codex', command: 'codex', name: 'Codex' },
  { agent: 'claude', command: 'claude', name: 'Claude Code' },
  { agent: 'antigravity', command: 'agy', name: 'Antigravity' },
  { agent: 'opencode', command: 'opencode', name: 'OpenCode' },
  { agent: 'pi', command: 'pi', name: 'Pi AI Agent' },
  { agent: 'cursor', command: 'cursor-agent', name: 'Cursor' },
  { agent: 'hermes', command: 'hermes', name: 'Hermes Agent' },
  { agent: 'grok', command: 'grok', name: 'Grok' },
  { agent: 'copilot', command: 'copilot', name: 'GitHub Copilot' },
  { agent: 'kimi', command: 'kimi', name: 'Kimi' },
  { agent: 'omp', command: 'omp', name: 'OMP' },
];

const CLAUDE_FALLBACK_MODELS: AgentProviderModel[] = [
  {
    id: 'opus',
    label: 'Opus',
    description: 'Most capable, for complex work',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'sonnet',
    label: 'Sonnet',
    description: 'Fast and capable for everyday tasks',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
    isDefault: true,
  },
  {
    id: 'haiku',
    label: 'Haiku',
    description: 'Fastest, for quick answers',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
];

function reasoningProviderFor(agent: StructuredChatAgent): string {
  if (agent === 'codex') return 'chatgpt';
  if (agent === 'claude') return 'anthropic';
  return agent;
}

function enrichModelEfforts(agent: StructuredChatAgent, model: AgentProviderModel): AgentProviderModel {
  const existing = (model.reasoningEfforts ?? []).filter((effort) => effort !== 'default');
  if (existing.length > 0) {
    return { ...model, reasoningEfforts: existing };
  }
  // Antigravity declares each model's effort levels directly via ACP
  // `thought_level` or suffixed `agy models` variants; inferring OpenAI-style
  // levels would attach unsupported levels to fixed-effort models like
  // `gpt-oss-120b-medium`.
  if (agent === 'antigravity') return model;
  const inferred = reasoningLevelsFor(reasoningProviderFor(agent), model.id).filter((effort) => effort !== 'default');
  return inferred.length > 0 ? { ...model, reasoningEfforts: inferred } : model;
}

const ANTIGRAVITY_EFFORT_ORDER: readonly ChatReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const ANTIGRAVITY_EFFORT_SET = new Set<string>(ANTIGRAVITY_EFFORT_ORDER);

/**
 * `agy models` (and older cached ACP lists) emit one row per model+effort pair
 * (`gemini-4-neon-high` / `Gemini 4 Neon (High)`), while `agy acp` v2 exposes
 * base models (`gemini-4-neon`) plus a `thought_level` select. Collapse multi-
 * level suffixed families into base models with `reasoningEfforts` so the
 * structured picker shows reasoning levels before Antigravity boots too.
 */
export function collapseAntigravityEfforts(models: AgentProviderModel[]): AgentProviderModel[] {
  const familyVariants = new Map<string, { effort: ChatReasoningEffort; model: AgentProviderModel }[]>();
  const directIds = new Set(models.map((m) => m.id));

  for (const model of models) {
    if ((model.reasoningEfforts?.length ?? 0) > 0) continue;
    const match = model.id.match(/^(.+)-([a-z0-9]+)$/i);
    if (!match) continue;
    const [, base, rawLevel] = match;
    const effort = rawLevel.toLowerCase() as ChatReasoningEffort;
    if (!ANTIGRAVITY_EFFORT_SET.has(effort)) continue;
    const bucket = familyVariants.get(base) ?? [];
    bucket.push({ effort, model });
    familyVariants.set(base, bucket);
  }

  // Only collapse a family when it either has 2+ effort variants OR the base
  // id itself is already listed (legacy + v2 merged cache). Singletons like
  // `gpt-oss-120b-medium` stay intact.
  const collapsible = new Set<string>();
  for (const [base, variants] of familyVariants.entries()) {
    if (variants.length > 1 || directIds.has(base)) collapsible.add(base);
  }
  if (collapsible.size === 0) return models;

  const emittedBases = new Set<string>();
  const out: AgentProviderModel[] = [];

  for (const model of models) {
    const match = model.id.match(/^(.+)-([a-z0-9]+)$/i);
    const base = match && ANTIGRAVITY_EFFORT_SET.has(match[2].toLowerCase()) ? match[1] : null;
    const targetBase = collapsible.has(model.id) ? model.id : (base && collapsible.has(base) ? base : null);

    if (!targetBase) {
      out.push(model);
      continue;
    }
    if (emittedBases.has(targetBase)) continue;
    emittedBases.add(targetBase);

    const direct = models.find((m) => m.id === targetBase);
    const variants = familyVariants.get(targetBase) ?? [];
    const orderedEfforts = ANTIGRAVITY_EFFORT_ORDER.filter((level) => variants.some((v) => v.effort === level));
    const firstVariant = variants[0]?.model;
    const rawLabel = direct?.label ?? firstVariant?.label ?? targetBase;
    const cleanLabel = direct?.label ?? rawLabel.replace(/\s*\((?:minimal|low|medium|high|xhigh|max|ultra)\)\s*$/i, '').trim();
    const defaultEffort = direct?.defaultReasoningEffort
      ?? variants.find((v) => v.model.isDefault)?.effort
      ?? (orderedEfforts.includes('high') && firstVariant?.id.endsWith('-high') ? 'high' : orderedEfforts.includes('medium') ? 'medium' : orderedEfforts[0]);

    out.push({
      ...(firstVariant ?? direct ?? model),
      ...(direct ?? {}),
      id: targetBase,
      label: cleanLabel || targetBase,
      reasoningEfforts: direct?.reasoningEfforts?.length ? direct.reasoningEfforts : orderedEfforts,
      defaultReasoningEffort: defaultEffort,
      isDefault: Boolean(direct?.isDefault || variants.some((v) => v.model.isDefault)),
    });
  }

  return out;
}

function finalizeAgentModels(agent: StructuredChatAgent, list: AgentProviderModel[]): AgentProviderModel[] {
  const command = commandForStructuredAgent(agent);
  const custom = customModelsForAgent(get(customAgentModels), command);
  const collapsed = agent === 'antigravity' ? collapseAntigravityEfforts(list) : list;
  const merged = custom.length ? mergeCustomAgentModels(collapsed, custom) : collapsed;
  return merged.map((model) => enrichModelEfforts(agent, model));
}

function fromStructuredModel(agent: StructuredChatAgent, model: StructuredModel): AgentProviderModel {
  return enrichModelEfforts(agent, {
    id: model.id,
    label: model.label,
    description: model.description ?? undefined,
    reasoningEfforts: model.efforts as ChatReasoningEffort[],
    defaultReasoningEffort: model.defaultEffort as ChatReasoningEffort | undefined,
    supportsFast: model.supportsFast,
    isDefault: model.isDefault,
  });
}

/**
 * Return all 11 structured-chat agents sorted with installed agents first
 * (favourites pinned in order), followed by uninstalled agents with install
 * documentation links.
 */
export function getStructuredAgentEntries(opts?: {
  installedCommands?: Set<string>;
  detected?: boolean;
  favourites?: readonly string[];
}): StructuredAgentEntry[] {
  const usage = get(usageState);
  const detected = opts?.detected ?? haveAgentDetection(usage);
  const installedSet = opts?.installedCommands ?? installedAgentCommands(usage);
  const favourites = opts?.favourites ?? get(favouriteAgentCommands);

  const rankFavourite = (command: string): number => {
    const idx = favourites.indexOf(command.trim().toLowerCase());
    return idx === -1 ? favourites.length : idx;
  };

  const registered = new Map([...getAgentPresetCatalog(), ...getCustomAgents()].map((entry) => [entry.command, entry.name]));
  for (const command of getExplicitAcpCommands()) {
    if (!registered.has(command)) registered.set(command, command);
  }
  const custom = [...registered].flatMap(([command, name]) => {
    if (STRUCTURED_AGENT_DEFS.some((entry) => entry.command.toLowerCase() === command.toLowerCase())) return [];
    const agent = structuredChatAgentFor(command);
    return agent?.startsWith('acp:') ? [{ agent, command, name }] : [];
  });
  return [...STRUCTURED_AGENT_DEFS, ...custom]
    .map((def, index) => {
      const installed = !detected || installedSet.has(def.command.toLowerCase())
        || (def.agent === 'antigravity' && Boolean(get(acpCommandOverrides).agy));
      return {
        entry: {
          ...def,
          installed,
          installDocs: installDocsFor(def.command, def.name),
        },
        index,
      };
    })
    .sort((a, b) => {
      if (a.entry.installed !== b.entry.installed) return a.entry.installed ? -1 : 1;
      const favDiff = rankFavourite(a.entry.command) - rankFavourite(b.entry.command);
      return favDiff !== 0 ? favDiff : a.index - b.index;
    })
    .map((item) => item.entry);
}

/** Reactive hook returning the sorted structured agent catalog. */
export function useStructuredAgentCatalog(): StructuredAgentEntry[] {
  const usage = useStore(usageState);
  const favourites = useStore(favouriteAgentCommands);
  const registered = useStore(customAgents);
  const explicit = useStore(acpExplicitCommands);
  const disabled = useStore(acpDisabledCommands);
  const acpEnabled = useStore(acpRegistryEnabled);
  const discovered = useStore(discoveredAcpCommands);
  const overrides = useStore(acpCommandOverrides);
  return useMemo(() => {
    const installedCommands = installedAgentCommands(usage);
    const detected = haveAgentDetection(usage);
    return getStructuredAgentEntries({ installedCommands, detected, favourites });
  }, [usage, favourites, registered, explicit, disabled, acpEnabled, discovered, overrides]);
}

/**
 * Return all agents that do not have a structured-chat protocol (built-in CLI
 * presets + user-defined custom agents), sorted with installed & favourite
 * agents first. DeepSeek Harness (`dsh`) has no terminal UI and is omitted.
 */
export function getTerminalAgentEntries(opts?: {
  installedCommands?: Set<string>;
  detected?: boolean;
  favourites?: readonly string[];
}): TerminalAgentEntry[] {
  const usage = get(usageState);
  const detected = opts?.detected ?? haveAgentDetection(usage);
  const installedSet = opts?.installedCommands ?? installedAgentCommands(usage);
  const favourites = opts?.favourites ?? get(favouriteAgentCommands);
  const removed = new Set(getRemovedPresetAgents().map((c) => c.toLowerCase()));
  const structuredCommands = new Set(
    getStructuredAgentEntries({ installedCommands: installedSet, detected, favourites })
      .map((entry) => entry.command.toLowerCase()),
  );

  const rankFavourite = (command: string): number => {
    const idx = favourites.indexOf(command.trim().toLowerCase());
    return idx === -1 ? favourites.length : idx;
  };

  const seen = new Set<string>();
  const rows: TerminalAgentEntry[] = [];

  for (const preset of getAgentPresetCatalog()) {
    const key = preset.command.trim().toLowerCase();
    if (!key || key === 'dsh' || removed.has(key) || structuredCommands.has(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      command: preset.command,
      name: preset.name,
      note: preset.note,
      installed: !detected || installedSet.has(key),
      installDocs: installDocsFor(preset.command, preset.name),
    });
  }

  for (const agent of getCustomAgents()) {
    const key = agent.command.trim().toLowerCase();
    if (!key || structuredCommands.has(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      command: agent.command,
      name: agent.name,
      installed: true,
      isCustom: true,
      installDocs: installDocsFor(agent.command, agent.name),
    });
  }

  return rows
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      if (a.entry.installed !== b.entry.installed) return a.entry.installed ? -1 : 1;
      const favDiff = rankFavourite(a.entry.command) - rankFavourite(b.entry.command);
      return favDiff !== 0 ? favDiff : a.index - b.index;
    })
    .map((item) => item.entry);
}

/** Reactive hook returning the sorted terminal-only agent catalog. */
export function useTerminalAgentCatalog(): TerminalAgentEntry[] {
  const usage = useStore(usageState);
  const favourites = useStore(favouriteAgentCommands);
  const registered = useStore(customAgents);
  const removed = useStore(removedPresetAgents);
  const explicit = useStore(acpExplicitCommands);
  const disabled = useStore(acpDisabledCommands);
  const acpEnabled = useStore(acpRegistryEnabled);
  const discovered = useStore(discoveredAcpCommands);
  const overrides = useStore(acpCommandOverrides);
  return useMemo(() => {
    const installedCommands = installedAgentCommands(usage);
    const detected = haveAgentDetection(usage);
    return getTerminalAgentEntries({ installedCommands, detected, favourites });
  }, [usage, favourites, registered, removed, explicit, disabled, acpEnabled, discovered, overrides]);
}

/** Pick the best installed default structured agent for a fresh chat. */
export function pickDefaultStructuredAgent(): StructuredChatAgent {
  const entries = getStructuredAgentEntries();
  const favourites = get(favouriteAgentCommands);
  const favInstalled = entries.find((e) => e.installed && favourites.includes(e.command.toLowerCase()));
  if (favInstalled) return favInstalled.agent;
  const preferred = entries.find((e) => e.installed && (e.agent === 'claude' || e.agent === 'codex'));
  if (preferred) return preferred.agent;
  return entries.find((e) => e.installed)?.agent ?? 'claude';
}

/** Synchronously resolve the best-known model list + reasoning efforts for an agent. */
export function resolveStructuredAgentModels(
  agent: StructuredChatAgent,
  liveState?: StructuredChatState | null,
): AgentProviderModel[] {
  if (liveState?.models?.length) {
    return finalizeAgentModels(agent, liveState.models.map((model) => fromStructuredModel(agent, model)));
  }
  const cachedStructured = cachedModelCatalog(agent);
  if (cachedStructured?.length) {
    return finalizeAgentModels(agent, cachedStructured.map((model) => fromStructuredModel(agent, model)));
  }
  const command = commandForStructuredAgent(agent);
  const peeked = peekLiveAgentProviderModels(command);
  if (peeked?.length) {
    return finalizeAgentModels(agent, peeked);
  }
  if (agent === 'claude') {
    return finalizeAgentModels(agent, CLAUDE_FALLBACK_MODELS.map((model) => ({ ...model })));
  }
  const custom = customModelsForAgent(get(customAgentModels), command);
  return custom.length ? finalizeAgentModels(agent, []) : [];
}

const localModelProbes = new Map<string, Promise<AgentProviderModel[]>>();

async function loadLocalAcpModels(agent: StructuredChatAgent, force: boolean, cwd?: string | null): Promise<AgentProviderModel[]> {
  const known = cachedModelCatalog(agent);
  if (!force && known?.length) return known.map((model) => fromStructuredModel(agent, model));
  const running = localModelProbes.get(agent);
  if (running) return running;

  const probe = (async () => {
    try {
      const { probeLocalAcpModels } = await import('./acp-session');
      const directory = cwd && cwd !== '.' ? cwd : await (await import('@tauri-apps/api/path')).tempDir();
      const models = await probeLocalAcpModels(agent, directory);
      if (models.length) rememberModelCatalog(agent, models);
      return models.map((model) => fromStructuredModel(agent, model));
    } catch {
      return [];
    }
  })();
  localModelProbes.set(agent, probe);
  try {
    return await probe;
  } finally {
    localModelProbes.delete(agent);
  }
}

/** Trigger or force-refresh the model list offered by an installed agent. */
export async function loadStructuredAgentModels(
  agent: StructuredChatAgent,
  force = false,
  cwd?: string | null,
): Promise<AgentProviderModel[]> {
  if (agent.startsWith('acp:')) return loadLocalAcpModels(agent, force, cwd);
  if (!force) {
    const known = cachedModelCatalog(agent);
    if (known?.length) {
      return finalizeAgentModels(agent, known.map((model) => fromStructuredModel(agent, model)));
    }
  }
  const command = commandForStructuredAgent(agent);
  const list = force
    ? await freshLiveAgentProviderModels(command, true)
    : await loadLiveAgentProviderModels(command);
  return finalizeAgentModels(agent, list);
}

/** Synchronously peek any cached models for a terminal-only CLI agent. */
export function peekTerminalAgentModels(command: string): AgentProviderModel[] {
  return peekLiveAgentProviderModels(command) ?? [];
}

/** Load or force-refresh models for a terminal-only CLI agent. */
export async function loadTerminalAgentModels(
  command: string,
  force = false,
): Promise<AgentProviderModel[]> {
  const list = force
    ? await freshLiveAgentProviderModels(command, true)
    : await loadLiveAgentProviderModels(command);
  const custom = customModelsForAgent(get(customAgentModels), command);
  return custom.length ? mergeCustomAgentModels(list, custom) : list;
}
