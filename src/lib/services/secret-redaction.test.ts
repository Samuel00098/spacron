import { describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock('$lib/utils/tauri', () => ({
  isTauriRuntime: () => true,
}));

import {
  buildSecretAgentPrompt,
  maskSecretValue,
  parseSecretCommand,
  redactSecrets,
  storeMaskedSecret,
} from './secret-redaction';

describe('secret-redaction', () => {
  it('redacts JWTs, AWS AKIA/ASIA keys, API keys, and Bearer tokens', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const input = [
      `token=${jwt}`,
      'aws1=AKIAIOSFODNN7EXAMPLE',
      'aws2=ASIAIOSFODNN7EXAMPLE',
      'gh=ghp_1234567890abcdefghij1234567890abcdef',
      'goog=AIzaSyD-1234567890abcdef1234567890abcde',
      'openai=sk-proj-1234567890abcdefghij1234567890',
      'auth: Bearer super_secret_bearer_token_1234567890',
    ].join('\n');
    const clean = redactSecrets(input);
    expect(clean).toContain('token=[REDACTED_JWT]');
    expect(clean).toContain('aws1=[REDACTED_AWS_KEY]');
    expect(clean).toContain('aws2=[REDACTED_AWS_KEY]');
    expect(clean).toContain('gh=[REDACTED_GITHUB_TOKEN]');
    expect(clean).toContain('goog=[REDACTED_GOOGLE_KEY]');
    expect(clean).toContain('openai=[REDACTED_API_KEY]');
    expect(clean).toContain('auth: Bearer [REDACTED_TOKEN]');
    expect(clean).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(clean).not.toContain('ASIAIOSFODNN7EXAMPLE');
    expect(clean).not.toContain('eyJhbGci');
  });

  it('parses /secret NAME=VALUE and /secret NAME VALUE with optional note', () => {
    expect(parseSecretCommand('STRIPE_KEY=sk_test_99999999 use for webhook')).toEqual({
      ok: true,
      name: 'STRIPE_KEY',
      value: 'sk_test_99999999',
      note: 'use for webhook',
    });
    expect(parseSecretCommand('API_TOKEN my-secret-token')).toEqual({
      ok: true,
      name: 'API_TOKEN',
      value: 'my-secret-token',
      note: undefined,
    });
    expect(parseSecretCommand('BAD-NAME=123').ok).toBe(false);
    expect(parseSecretCommand('').ok).toBe(false);
  });

  it('masks values and stores secrets via pasted_secret_save without leaking raw values in prompts', async () => {
    expect(maskSecretValue('short')).toBe('••••');
    expect(maskSecretValue('sk-live-1234567890abcd')).toBe('••••abcd');

    invokeMock.mockResolvedValueOnce('C:\\Users\\test\\AppData\\Local\\spacron\\pasted-keys\\API_KEY-abc.txt');
    const path = await storeMaskedSecret('API_KEY', 'super-secret-value');
    expect(invokeMock).toHaveBeenCalledWith('pasted_secret_save', {
      name: 'API_KEY',
      value: 'super-secret-value',
    });
    const prompt = buildSecretAgentPrompt('API_KEY', path, 'use for staging deploy');
    expect(prompt).toContain(path);
    expect(prompt).toContain('use for staging deploy');
    expect(prompt).not.toContain('super-secret-value');
  });
});
