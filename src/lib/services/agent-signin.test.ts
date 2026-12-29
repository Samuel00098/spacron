import { describe, it, expect, vi } from 'vitest';
import { supportsChatSignIn, shouldOfferSignIn, runAgentSignIn } from './agent-signin';
import type { DetectedAgent } from '$lib/stores/usage';

const mocks = vi.hoisted(() => ({ startProviderLogin: vi.fn(), signInCodex: vi.fn(), showToast: vi.fn() }));
vi.mock('./provider-login', () => mocks);
vi.mock('./codex-signin', () => mocks);
vi.mock('$lib/stores/notification', () => mocks);

function detected(overrides: Partial<DetectedAgent> = {}): DetectedAgent {
  return {
    provider: 'test',
    command: 'test',
    name: 'Test',
    installed: true,
    signedIn: false,
    detectsSignIn: true,
    supportsUsage: false,
    ...overrides,
  };
}

describe('shouldOfferSignIn', () => {
  it('offers sign-in only when credentials are known to be missing', () => {
    // installed + sign-in detectable + not signed in — the one true case.
    expect(shouldOfferSignIn(detected())).toBe(true);
  });

  it('never offers sign-in for an agent that is not installed', () => {
    expect(shouldOfferSignIn(detected({ installed: false }))).toBe(false);
    expect(shouldOfferSignIn(detected({ installed: false, signedIn: false }))).toBe(false);
  });

  it('never offers sign-in once signed in', () => {
    expect(shouldOfferSignIn(detected({ signedIn: true }))).toBe(false);
    expect(shouldOfferSignIn(detected({ installed: true, signedIn: true }))).toBe(false);
  });

  it('never offers sign-in for keychain CLIs whose state is unknown', () => {
    // `detectsSignIn: false` means "unknown", not "signed out" — running the
    // CLI might just start an already-signed-in tool. The badge tooltip covers
    // this case instead of a one-click action.
    expect(shouldOfferSignIn(detected({ detectsSignIn: false }))).toBe(false);
    expect(shouldOfferSignIn(detected({ detectsSignIn: false, signedIn: false }))).toBe(false);
    expect(shouldOfferSignIn(detected({ detectsSignIn: false, signedIn: true }))).toBe(false);
  });

  it('requires all three conditions together — no partial states', () => {
    expect(shouldOfferSignIn(detected({ installed: false, detectsSignIn: true, signedIn: false }))).toBe(false);
    expect(shouldOfferSignIn(detected({ installed: true, detectsSignIn: false, signedIn: false }))).toBe(false);
    expect(shouldOfferSignIn(detected({ installed: true, detectsSignIn: true, signedIn: true }))).toBe(false);
  });

  it('is false when no detection data is available', () => {
    expect(shouldOfferSignIn(undefined)).toBe(false);
  });
});

describe('runAgentSignIn', () => {
  it.each(['claude', 'gemini', 'grok', 'droid', 'opencode', 'cursor-agent', 'copilot', 'agy', 'cody', 'amp', 'kimi'])('routes %s to provider login', async command => {
    const opts = { command, name: command, accountId: 'work' };
    await runAgentSignIn(opts);
    expect(mocks.startProviderLogin).toHaveBeenLastCalledWith(opts);
  });

  it('uses Codex browser authorization', async () => {
    await runAgentSignIn({ command: 'codex', name: 'Codex' });
    expect(mocks.signInCodex).toHaveBeenCalledOnce();
  });
});

it('routes supported local chats to login without opening a different account or host', () => {
  for (const command of ['codex','claude','opencode','cody','grok','copilot','cursor-agent','agy','amp','kimi','gemini','droid']) {
    expect(supportsChatSignIn(command, false, 'work', 'work')).toBe(true);
    expect(supportsChatSignIn(command, true, 'work', 'work')).toBe(false);
  }
  expect(supportsChatSignIn('codex', false, 'work', 'default')).toBe(false);
  expect(supportsChatSignIn('custom', false, 'work', 'work')).toBe(false);
});
