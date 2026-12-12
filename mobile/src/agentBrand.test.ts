import { describe, expect, it } from 'vitest';
import { resolveAgentBrandKey } from './agentBrand';

describe('resolveAgentBrandKey', () => {
  it('resolves exact and stem-matched agent keys automatically from the catalog', () => {
    expect(resolveAgentBrandKey('mcode', 'MiniMax Code')).toBe('mcode');
    expect(resolveAgentBrandKey('grok', 'Grok')).toBe('grok');
    expect(resolveAgentBrandKey('opencode', 'OpenCode')).toBe('opencode');
    expect(resolveAgentBrandKey('cursor', 'Cursor')).toBe('cursor-agent');
    expect(resolveAgentBrandKey('codex', 'Codex')).toBe('codex');
    expect(resolveAgentBrandKey('claude', 'Claude Code')).toBe('claude');
    expect(resolveAgentBrandKey('copilot', 'GitHub Copilot')).toBe('copilot');
    expect(resolveAgentBrandKey('agy', 'Antigravity')).toBe('agy');
    expect(resolveAgentBrandKey('gemini', 'Gemini')).toBe('gemini');
    expect(resolveAgentBrandKey('kiro', 'Kiro')).toBe('kiro-cli');
  });

  it('matches by display name tokens when provider id differs', () => {
    expect(resolveAgentBrandKey('unknown-provider', 'GitHub Copilot')).toBe('copilot');
    expect(resolveAgentBrandKey('anthropic', 'Claude Code')).toBe('claude');
  });

  it('returns null cleanly for unknown brands', () => {
    expect(resolveAgentBrandKey('some-future-tool', 'Future Tool')).toBeNull();
  });
});
