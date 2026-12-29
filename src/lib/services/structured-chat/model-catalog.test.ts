import { beforeEach, describe, expect, it } from 'vitest';
import type { StructuredChatState, StructuredModel } from './provider';
import {
  __resetModelCatalogForTests,
  cachedModelCatalog,
  claudeCatalogId,
  invalidateModelCatalog,
  modelCatalogNote,
  modelCatalogStatus,
  rememberModelCatalog,
  selectedModelIssue,
} from './model-catalog';

const model = (id: string, efforts: string[] = ['low', 'high']): StructuredModel => ({ id, label: id, description: null, efforts, defaultEffort: null, isDefault: false });

function state(patch: Partial<StructuredChatState>): StructuredChatState {
  return { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: null, approvals: [], subagents: [], contextUsed: null, contextWindow: null, ...patch };
}

describe('model catalog status', () => {
  it('matches Claude aliases without confusing versions or context windows', () => {
    expect(claudeCatalogId([model('opus')], 'claude-opus-4-6')).toBe('opus');
    expect(claudeCatalogId([model('claude-sonnet-4-6')], 'sonnet')).toBe('claude-sonnet-4-6');
    expect(claudeCatalogId([model('opus')], 'default')).toBeNull();
    expect(claudeCatalogId([model('opus')], 'claude-opus-4-6[1m]')).toBe('claude-opus-4-6[1m]');
    expect(claudeCatalogId([model('claude-opus-4-5')], 'claude-opus-4-6')).toBe('claude-opus-4-6');
  });

  beforeEach(() => __resetModelCatalogForTests());

  it('tells loading, loaded, empty and failed apart', () => {
    expect(modelCatalogStatus('codex', null).kind).toBe('loading');
    expect(modelCatalogStatus('codex', state({ status: 'starting' })).kind).toBe('loading');
    expect(modelCatalogStatus('codex', state({ models: [model('a')] })).kind).toBe('loaded');
    expect(modelCatalogStatus('codex', state({})).kind).toBe('empty');
    expect(modelCatalogStatus('codex', state({ status: 'failed', error: 'auth' }))).toEqual({ kind: 'failed', error: 'auth' });
  });

  it('never saves an empty list, and falls back to the last good one on failure', () => {
    rememberModelCatalog('codex', []);
    expect(cachedModelCatalog('codex')).toBeNull();
    rememberModelCatalog('codex', [model('a')]);
    const status = modelCatalogStatus('codex', state({ status: 'failed', error: 'offline' }));
    expect(status.kind).toBe('cached');
    expect(modelCatalogNote('Codex', status, null)).toContain('last list');
  });

  it('flags a model the account does not offer and an unsupported effort, while allowing custom models', () => {
    const status = modelCatalogStatus('codex', state({ models: [model('a', ['low'])] }));
    expect(selectedModelIssue(status, 'b', null)).toBe('unavailable');
    expect(selectedModelIssue(status, 'b', null, true)).toBeNull();
    expect(selectedModelIssue(status, 'a', 'high')).toBe('effort-unsupported');
    expect(selectedModelIssue(status, 'a', 'low')).toBeNull();
  });

  it('invalidates cached catalogs on demand', () => {
    rememberModelCatalog('codex', [model('a')]);
    rememberModelCatalog('claude', [model('b')]);
    invalidateModelCatalog('codex');
    expect(cachedModelCatalog('codex')).toBeNull();
    expect(cachedModelCatalog('claude')?.map((m) => m.id)).toEqual(['b']);
  });
});
