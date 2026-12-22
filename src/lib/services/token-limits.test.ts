import { afterEach, describe, expect, it } from 'vitest';
import { tokenSaver } from '$lib/stores/tokenSaver';
import { autoCompactLimit, canAutoCompact, claudeAutoCompactLimit, tokenSaverArgs, tokenSaverEnv } from './token-limits';

afterEach(() => {
  tokenSaver.set(false);
  autoCompactLimit.set(0);
  claudeAutoCompactLimit.set(0);
});

describe('auto-compact size', () => {
  it('leaves the CLIs alone by default', () => {
    expect(tokenSaverEnv('claude')).toEqual({});
    expect(tokenSaverArgs('codex')).toEqual([]);
  });

  it('hands the chosen size to Claude Code and Codex', () => {
    autoCompactLimit.set(150_000);
    expect(tokenSaverEnv('claude')).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000' });
    expect(tokenSaverArgs('codex')).toEqual(['-c', 'model_auto_compact_token_limit=150000']);
  });

  it('lets Claude Code have its own size without changing Codex', () => {
    tokenSaver.set(true);
    autoCompactLimit.set(150_000);
    claudeAutoCompactLimit.set(300_000);
    expect(tokenSaverEnv('claude').CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('300000');
    expect(tokenSaverArgs('codex')).toContain('model_auto_compact_token_limit=150000');

    claudeAutoCompactLimit.set(0);
    expect(tokenSaverEnv('claude').CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('150000');
  });

  it("wins over Token saver's own size", () => {
    tokenSaver.set(true);
    autoCompactLimit.set(300_000);
    expect(tokenSaverEnv('claude').CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('300000');
    expect(tokenSaverArgs('codex').filter((arg) => arg.startsWith('model_auto_compact'))).toEqual(['model_auto_compact_token_limit=300000']);
  });

  it('is only for agents with the setting', () => {
    autoCompactLimit.set(150_000);
    expect(canAutoCompact('claude')).toBe(true);
    expect(canAutoCompact('codex')).toBe(true);
    expect(canAutoCompact('gemini')).toBe(false);
    expect(tokenSaverEnv('gemini')).toEqual({});
  });
});
