import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const h = vi.hoisted(() => ({
  sessions: null as any,
  enabled: null as any,
  live: null as any,
  emit: null as null | ((pane: number) => void),
  usage: vi.fn(),
  switchAccount: vi.fn(),
  send: vi.fn(),
}));

vi.mock('$lib/stores/chatViewSettings', async (original) => {
  const { writable } = await import('$lib/stores/storeCompat');
  h.enabled = writable(false);
  return { ...await original<object>(), chatUsageAutoSwitchAccount: h.enabled };
});
vi.mock('$lib/stores/agentAccounts', () => ({ fetchAccountUsage: h.usage }));
vi.mock('./registry', () => ({ structuredChatProvider: () => ({ get: () => h.live }), sendStructuredChat: h.send }));
vi.mock('./usage-continue', () => ({ CONTINUE_PROMPT: 'continue' }));
vi.mock('./session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  h.sessions = writable({});
  return {
    structuredSessions: h.sessions,
    findPaneForRecord: () => 1,
    recordForPane: () => ({ id: 'c1' }),
    subscribeStructuredEvents: (fn: (pane: number) => void) => { h.emit = fn; return () => {}; },
    switchStructuredAccount: h.switchAccount,
    updateStandaloneStructuredRecord: (id: string, patch: object) => h.sessions.update((all: any) => ({ ...all, [id]: { ...all[id], ...patch } })),
  };
});

import { startUsageAccountSwitch } from './usage-account-switch';
import { get } from '$lib/stores/storeCompat';

const LIMIT = `Claude AI usage limit reached|${Math.floor(NOW / 1000) + 1800}`;
const user = { id: 'u1', kind: 'user', text: 'Build it' };
const row = (id: string, label: string, percent: number) => ({
  provider: 'claude', accountId: id, label, active: id === 'default', distinctLogin: true,
  usage: { command: 'claude', status: 'ok', windows: [{ label: '5h', usedPercent: percent, resetsAt: null }] },
});

describe('usage-account-switch', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.enabled.set(true);
    h.sessions.set({ c1: { id: 'c1', provider: 'claude', accountId: null, continuedLimitId: null } });
    h.usage.mockReset().mockResolvedValue([row('default', 'Main', 40), row('two', 'Second', 10)]);
    h.switchAccount.mockReset().mockResolvedValue(true);
    h.send.mockReset();
    stop = startUsageAccountSwitch();
  });
  afterEach(() => { stop(); vi.useRealTimers(); });

  async function turn(text: string, kind = 'notice') {
    h.live = { status: 'working', items: [user] };
    h.emit!(1);
    h.live = { status: 'ready', items: [user, { id: 'l1', kind, text }] };
    h.emit!(1);
    await vi.advanceTimersByTimeAsync(0);
  }

  it('moves to another account once and carries on', async () => {
    await turn(LIMIT);
    h.emit!(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.switchAccount).toHaveBeenCalledOnce();
    expect(h.switchAccount.mock.calls[0][1].id).toBe('two');
    expect(h.send).toHaveBeenCalledWith('claude', 1, 'continue');
    expect(get(h.sessions as any)).toMatchObject({ c1: { continuedLimitId: 'l1' } });
  });

  it('does nothing unless it is turned on', async () => {
    h.enabled.set(false);
    await turn(LIMIT);
    expect(h.usage).not.toHaveBeenCalled();
  });

  it('leaves a chat that ended on a limit before the app started', async () => {
    h.live = { status: 'ready', items: [user, { id: 'l1', kind: 'notice', text: LIMIT }] };
    h.emit!(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.usage).not.toHaveBeenCalled();
  });

  it('ignores an answer that only talks about rate limits', async () => {
    await turn('I added a rate limit to the login endpoint.', 'assistant');
    expect(h.switchAccount).not.toHaveBeenCalled();
  });

  it('stays when no other account has usage left', async () => {
    h.usage.mockResolvedValue([row('default', 'Main', 100), row('two', 'Second', 100)]);
    await turn(LIMIT);
    expect(h.switchAccount).not.toHaveBeenCalled();
  });

  it('leaves the chat alone when the user wrote in the meantime', async () => {
    h.usage.mockImplementation(async () => {
      h.live = { status: 'working', items: [...h.live.items, { id: 'u2', kind: 'user', text: 'Never mind' }] };
      return [row('default', 'Main', 40), row('two', 'Second', 10)];
    });
    await turn(LIMIT);
    expect(h.switchAccount).not.toHaveBeenCalled();
  });
});
