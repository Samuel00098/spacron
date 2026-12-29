import type { AgentProviderModel } from './agent-provider-catalogue';

export interface CustomAgentModel {
  id: string;
  label?: string;
  addedAt: number;
}

/** Custom model slugs saved per canonical agent command (e.g. `claude`, `codex`, `opencode`). */
export type CustomAgentModelsMap = Record<string, CustomAgentModel[]>;

const MAX_SLUG_LENGTH = 160;
const SAFE_MODEL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/;

/** Normalise an agent/provider identifier to the canonical CLI command key. */
export function normalizeAgentCommandKey(command: string): string {
  const trimmed = command.trim().toLowerCase();
  if (trimmed === 'antigravity') return 'agy';
  if (trimmed === 'cursor') return 'cursor-agent';
  if (trimmed === 'github-copilot') return 'copilot';
  return trimmed;
}

/**
 * Validate and normalise a user-entered model slug.
 * Allows standard provider/model slugs (`gpt-5.4-codex`, `claude-opus-4-7[1m]`,
 * `openrouter/anthropic/claude-sonnet-4.6`, `ollama/qwen3:32b`) while rejecting
 * whitespace, shell punctuation, and the reserved `'default'` sentinel.
 */
export function normalizeCustomModelSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SLUG_LENGTH) return null;
  if (trimmed.toLowerCase() === 'default') return null;
  if (!SAFE_MODEL_SLUG_RE.test(trimmed)) return null;
  return trimmed;
}

export function customModelsForAgent(
  map: CustomAgentModelsMap | null | undefined,
  command: string,
): CustomAgentModel[] {
  if (!map || typeof map !== 'object') return [];
  const key = normalizeAgentCommandKey(command);
  const entries = map[key];
  return Array.isArray(entries) ? entries.filter((e) => e && typeof e.id === 'string' && e.id.trim().length > 0) : [];
}

export function hasCustomModel(
  map: CustomAgentModelsMap | null | undefined,
  command: string,
  modelId: string | null | undefined,
): boolean {
  if (!modelId) return false;
  return customModelsForAgent(map, command).some((entry) => entry.id === modelId);
}

export function addCustomAgentModel(
  map: CustomAgentModelsMap | null | undefined,
  command: string,
  rawId: string,
  label?: string,
  now = Date.now(),
): { next: CustomAgentModelsMap; entry: CustomAgentModel } | null {
  const key = normalizeAgentCommandKey(command);
  const id = normalizeCustomModelSlug(rawId);
  if (!key || !id) return null;

  const existing = customModelsForAgent(map, key);
  const cleanLabel = label?.trim() || undefined;
  const match = existing.find((item) => item.id === id);
  if (match) {
    const updated: CustomAgentModel = cleanLabel ? { ...match, label: cleanLabel } : match;
    const nextList = existing.map((item) => (item.id === id ? updated : item));
    return {
      entry: updated,
      next: { ...(map ?? {}), [key]: nextList },
    };
  }

  const entry: CustomAgentModel = {
    id,
    ...(cleanLabel ? { label: cleanLabel } : {}),
    addedAt: now,
  };
  return {
    entry,
    next: { ...(map ?? {}), [key]: [...existing, entry] },
  };
}

export function removeCustomAgentModel(
  map: CustomAgentModelsMap | null | undefined,
  command: string,
  modelId: string,
): CustomAgentModelsMap {
  const key = normalizeAgentCommandKey(command);
  const existing = customModelsForAgent(map, key);
  const filtered = existing.filter((entry) => entry.id !== modelId);
  const next = { ...(map ?? {}) };
  if (filtered.length > 0) next[key] = filtered;
  else delete next[key];
  return next;
}

/**
 * Merge user-added custom models into a live/cached provider model list.
 * Live entries keep precedence when the same slug is reported by the CLI.
 */
export function mergeCustomAgentModels(
  models: readonly AgentProviderModel[],
  customEntries: readonly CustomAgentModel[],
): AgentProviderModel[] {
  if (!customEntries.length) return models.slice();
  const seen = new Set(models.map((entry) => entry.id));
  const merged = models.slice();
  for (const custom of customEntries) {
    if (seen.has(custom.id)) continue;
    seen.add(custom.id);
    merged.push({
      id: custom.id,
      label: custom.label?.trim() || custom.id,
      description: 'Custom model',
    });
  }
  return merged;
}
