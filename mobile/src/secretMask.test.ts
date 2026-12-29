import { describe, expect, it } from 'vitest';
import {
  buildSecretCommand,
  formatSubagentElapsed,
  formatTokenCount,
  isSecretCommand,
  isValidSecretName,
  maskSecretDraft,
  normalizeCustomModelSlug,
} from './secretMask';

describe('secretMask', () => {
  it('masks /secret NAME=VALUE commands with optional notes', () => {
    expect(isSecretCommand('/secret API_KEY=sk-1234567890abcd')).toBe(true);
    expect(isSecretCommand('hello /secret')).toBe(false);
    expect(maskSecretDraft('/secret API_KEY=sk-1234567890abcd use for tests')).toBe('/secret API_KEY=••••abcd use for tests');
    expect(maskSecretDraft('/secret SHORT=1234')).toBe('/secret SHORT=••••');
    expect(maskSecretDraft('/secret TOKEN sk-abcdefghij run script')).toBe('/secret TOKEN=••••ghij run script');
    expect(maskSecretDraft('/secret QUOTED="my secret value 9999" check env')).toBe('/secret QUOTED=••••9999 check env');
    expect(maskSecretDraft('normal message')).toBe('normal message');
  });

  it('validates names and builds /secret commands safely', () => {
    expect(isValidSecretName('OPENAI_API_KEY')).toBe(true);
    expect(isValidSecretName('123BAD')).toBe(false);
    expect(buildSecretCommand('STRIPE_KEY', 'sk_test_9999', 'for checkout')).toBe('/secret STRIPE_KEY=sk_test_9999 for checkout');
    expect(buildSecretCommand('MY_SECRET', 'has spaces')).toBe('/secret MY_SECRET="has spaces"');
  });

  it('validates custom model slugs like the desktop', () => {
    expect(normalizeCustomModelSlug('claude-opus-4-7[1m]')).toBe('claude-opus-4-7[1m]');
    expect(normalizeCustomModelSlug('openrouter/anthropic/claude-sonnet-4.6')).toBe('openrouter/anthropic/claude-sonnet-4.6');
    expect(normalizeCustomModelSlug('ollama/qwen3:32b')).toBe('ollama/qwen3:32b');
    expect(normalizeCustomModelSlug('default')).toBeNull();
    expect(normalizeCustomModelSlug('bad slug with spaces')).toBeNull();
    expect(normalizeCustomModelSlug('bad;cmd')).toBeNull();
  });

  it('formats token counts and subagent elapsed durations', () => {
    expect(formatTokenCount(850)).toBe('850');
    expect(formatTokenCount(142_300)).toBe('142k');
    expect(formatTokenCount(1_250_000)).toBe('1.3M');
    expect(formatSubagentElapsed(10_000, 52_000)).toBe('42s');
    expect(formatSubagentElapsed(10_000, 202_000)).toBe('3m 12s');
    expect(formatSubagentElapsed(0)).toBeNull();
  });
});
