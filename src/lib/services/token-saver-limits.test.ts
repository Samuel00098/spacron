import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { tokenSaver } from '$lib/stores/tokenSaver';
import { diagnose, type DoctorSession } from './token-doctor';
import { tokenSaverEnv, tokenSaverFlags } from './token-limits';

describe('token saver limits', () => {
  afterEach(() => tokenSaver.set(false));

  it('changes nothing while off', () => {
    expect(tokenSaverEnv('claude')).toEqual({});
    expect(tokenSaverFlags('codex')).toBe('');
  });

  it('gives each CLI only its own settings', () => {
    tokenSaver.set(true);
    expect(tokenSaverEnv('claude --continue').BASH_MAX_OUTPUT_LENGTH).toBe('12000');
    expect(tokenSaverEnv('codex')).toEqual({});
    expect(tokenSaverFlags('codex')).toContain(' -c tool_output_token_limit=6000');
    expect(tokenSaverFlags('grok')).toBe('');
  });
});

describe('token doctor', () => {
  const calm: DoctorSession = {
    id: 's', agent: 'claude', project: 'p', model: 'claude-sonnet-5-5', effort: '', lastActiveMs: 0, replies: 3,
    totalTokens: 1000, cachedTokens: 0, outputTokens: 10, startContext: 10_000, peakContext: 20_000, bigOutputs: 0, toolOutputChars: 0,
  };

  it('says nothing about a cheap session', () => {
    expect(diagnose(calm)).toEqual([]);
  });

  it('names each cause', () => {
    const found = diagnose({ ...calm, startContext: 61_000, replies: 90, bigOutputs: 5, model: 'claude-opus-5-5', effort: 'high' });
    expect(found).toHaveLength(5);
    expect(found[0]).toContain('61k');
  });
});
