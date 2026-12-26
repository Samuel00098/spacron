// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const order: string[] = [];
const listeners = new Map<string, (raw: unknown) => void>();
const focusMock = vi.fn();
const readyMock = vi.fn();
const reportStateMock = vi.fn();
const initAgentPillMock = vi.fn();
const setExternalThemeColorsMock = vi.fn();
const recoverDashAfterCrashMock = vi.fn();
const agentPillEnabledSetMock = vi.fn();

vi.mock('$lib/platform/bridge', () => ({
  getElectronBridge: () => ({
    listen: (channel: string, cb: (raw: unknown) => void) => {
      listeners.set(channel, cb);
      return () => { listeners.delete(channel); };
    },
    pill: { focus: focusMock },
    dash: {
      ready: readyMock,
      reportState: reportStateMock,
    },
  }),
}));

vi.mock('$lib/services/ai-keychain', () => ({ initApiKeyCache: vi.fn(async () => {}) }));
vi.mock('$lib/stores/agentAccounts', () => ({ refreshAccounts: vi.fn(async () => {}) }));
vi.mock('$lib/stores/customProviders', () => ({ loadCustomProviders: vi.fn(async () => {}) }));
vi.mock('$lib/stores/computerUse', () => ({ initComputerUseForDash: vi.fn() }));
vi.mock('$lib/services/structured-chat/session-store', () => ({ startSessionStore: vi.fn() }));
vi.mock('$lib/services/computer-agent-access', () => ({ getComputerAgentAccess: () => ({ access: 'ask' }) }));
vi.mock('$lib/services/computer-agent', () => ({ computerAgentPicks: { update: vi.fn() } }));
vi.mock('$lib/services/live-voice-session', () => ({
  createLiveVoiceController: () => ({
    subscribe: vi.fn(),
    getScreenView: () => null,
    setAgentState: vi.fn(),
  }),
}));
vi.mock('$lib/services/dash-host', () => ({ dashHost: { showError: vi.fn() } }));
vi.mock('$lib/services/dash-host-engine', () => ({
  dashVoiceHistorySink: {},
  initDashEngineHost: vi.fn(),
}));
vi.mock('$lib/services/agent-pill', () => ({
  agentPillEnabled: { set: (...args: unknown[]) => { order.push(`setEnabled:${String(args[0])}`); agentPillEnabledSetMock(...args); } },
  initAgentPill: (opts?: { onStateChange?: (state: unknown) => void }) => {
    order.push('initAgentPill');
    initAgentPillMock(opts);
  },
  pillAgentState: { subscribe: vi.fn() },
  recoverDashAfterCrash: (...args: unknown[]) => { order.push('recover'); recoverDashAfterCrashMock(...args); },
  runPillTask: vi.fn(async () => {}),
  screenVoice: { set: vi.fn() },
  setExternalThemeColors: (...args: unknown[]) => { order.push('setTheme'); setExternalThemeColorsMock(...args); },
}));

import { bootDashEngine } from './dash-boot';

describe('bootDashEngine', () => {
  beforeEach(() => {
    order.length = 0;
    listeners.clear();
    focusMock.mockReset();
    readyMock.mockReset();
    reportStateMock.mockReset();
    initAgentPillMock.mockReset();
    setExternalThemeColorsMock.mockReset();
    recoverDashAfterCrashMock.mockReset();
    agentPillEnabledSetMock.mockReset();
  });

  it('adopts bootstrap enabled state before initAgentPill so the first click opens and focuses the pill', async () => {
    let resolveReady!: (value: unknown) => void;
    readyMock.mockImplementation(() => {
      order.push('dash.ready');
      return new Promise((resolve) => { resolveReady = resolve; });
    });

    const boot = bootDashEngine();
    // Before dash.ready() resolves, initAgentPill must not have run (nor reported enabled: false).
    expect(initAgentPillMock).not.toHaveBeenCalled();
    expect(reportStateMock).not.toHaveBeenCalled();

    // A command arriving before bootstrap finishes is queued until after initAgentPill.
    listeners.get('dash:command')?.({ type: 'set-theme', theme: { bg: '#000', fg: '#fff' } });
    expect(setExternalThemeColorsMock).not.toHaveBeenCalled();

    resolveReady({ enabled: true, focus: true, recover: false, theme: { bg: '#111', fg: '#eee' } });
    await boot;

    expect(order).toEqual([
      'dash.ready',
      'setTheme',
      'setEnabled:true',
      'initAgentPill',
      'setTheme',
    ]);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(setExternalThemeColorsMock).toHaveBeenLastCalledWith({ bg: '#000', fg: '#fff' });
  });
});
