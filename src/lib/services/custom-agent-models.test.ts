import { describe, expect, it } from 'vitest';
import {
  addCustomAgentModel,
  customModelsForAgent,
  hasCustomModel,
  mergeCustomAgentModels,
  normalizeAgentCommandKey,
  normalizeCustomModelSlug,
  removeCustomAgentModel,
} from './custom-agent-models';

describe('custom-agent-models', () => {
  it('validates safe model slugs and rejects invalid or reserved values', () => {
    expect(normalizeCustomModelSlug('  claude-opus-4-7[1m]  ')).toBe('claude-opus-4-7[1m]');
    expect(normalizeCustomModelSlug('openrouter/anthropic/claude-sonnet-4.6')).toBe('openrouter/anthropic/claude-sonnet-4.6');
    expect(normalizeCustomModelSlug('ollama/qwen3:32b')).toBe('ollama/qwen3:32b');
    expect(normalizeCustomModelSlug('default')).toBeNull();
    expect(normalizeCustomModelSlug('DEFAULT')).toBeNull();
    expect(normalizeCustomModelSlug('model with spaces')).toBeNull();
    expect(normalizeCustomModelSlug('bad;rm -rf')).toBeNull();
    expect(normalizeCustomModelSlug('')).toBeNull();
  });

  it('normalises aliases and supports add, update, lookup, and removal', () => {
    expect(normalizeAgentCommandKey('Antigravity')).toBe('agy');
    expect(normalizeAgentCommandKey('cursor')).toBe('cursor-agent');
    expect(normalizeAgentCommandKey('github-copilot')).toBe('copilot');

    const added = addCustomAgentModel({}, 'antigravity', 'gemini-5-preview', 'Gemini 5 Preview', 100);
    expect(added).not.toBeNull();
    expect(hasCustomModel(added!.next, 'agy', 'gemini-5-preview')).toBe(true);
    expect(customModelsForAgent(added!.next, 'agy')).toEqual([
      { id: 'gemini-5-preview', label: 'Gemini 5 Preview', addedAt: 100 },
    ]);

    const updated = addCustomAgentModel(added!.next, 'agy', 'gemini-5-preview', 'Gemini 5', 200);
    expect(customModelsForAgent(updated!.next, 'agy')).toEqual([
      { id: 'gemini-5-preview', label: 'Gemini 5', addedAt: 100 },
    ]);

    const removed = removeCustomAgentModel(updated!.next, 'agy', 'gemini-5-preview');
    expect(removed).toEqual({});
    expect(hasCustomModel(removed, 'agy', 'gemini-5-preview')).toBe(false);
  });

  it('merges custom models after live ones without duplicating live entries', () => {
    const merged = mergeCustomAgentModels(
      [
        { id: 'claude-opus-4-6', label: 'Opus 4.6', reasoningEfforts: ['high'] },
      ],
      [
        { id: 'claude-opus-4-6', label: 'Custom override', addedAt: 1 },
        { id: 'claude-opus-4-7[1m]', label: 'Opus 4.7 1M', addedAt: 2 },
      ],
    );
    expect(merged.map((m) => m.id)).toEqual(['claude-opus-4-6', 'claude-opus-4-7[1m]']);
    expect(merged[0].label).toBe('Opus 4.6');
    expect(merged[1]).toMatchObject({
      id: 'claude-opus-4-7[1m]',
      label: 'Opus 4.7 1M',
      description: 'Custom model',
    });
  });
});
