import { expect, it, vi } from 'vitest';
import { get } from './storeCompat';
import { showToast } from './notification';
import { agentAutoUpdateOnIdle } from './settings';
import {
  __resetIdleAutoUpdateForTests,
  agentUpdates,
  installAgentUpdate,
  isAgentUpdating,
  runIdleAutoUpdateSweep,
  startAgentUpdateChecks,
} from './agentUpdates';

const live = vi.hoisted(() => ({
  desktop: false,
  detected: [] as { command: string; launchAlias: string; installed: boolean }[],
  status: 'working',
  install: vi.fn(async (_cmd: string): Promise<unknown> => ({ to: '2' })),
  refreshedModels: vi.fn(async (_cmd: string) => []),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: live.install }));
vi.mock('$lib/utils/tauri', () => ({ isTauriRuntime: () => live.desktop }));
vi.mock('$lib/services/live-agent-models', () => ({
  refreshUpdatedAgentModels: live.refreshedModels,
}));
vi.mock('$lib/services/antigravity-runtime', () => ({
  getAntigravityRuntimeStatus: async () => null,
  syncAntigravityLauncher: vi.fn(),
}));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/usage', () => ({ usageState: store({detected:live.detected}) }));
vi.mock('$lib/stores/terminal', () => ({ sessions: store([]) }));
vi.mock('$lib/stores/agentTurnState', () => ({ agentTurnStates: store({}) }));
vi.mock('$lib/services/bots/bots', () => ({bots:store([]), botHostState:store({}), LOCAL_HOST:'local', runsFor:vi.fn()}));
vi.mock('$lib/services/structured-chat/panes', () => ({
  structuredChatPanes:store({}), structuredChatPreset:() => null, commandForStructuredAgent:(id:string) => id,
}));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  structuredSessions:store({chat:{id:'chat',provider:'codex'}}), findPaneForRecord:() => -7,
}));
vi.mock('$lib/services/structured-chat/registry', () => ({
  getStructuredChat:() => ({status:live.status,approvals:[]}),
}));

function store(value: unknown) {
  return {subscribe(fn:(value:unknown) => void) { fn(value); return () => {}; }};
}

it('waits for a virtual chat with no running terminal and installs only once', async () => {
  vi.useFakeTimers();
  try {
    const codex = {command:'codex',package:'codex',installed:'1',latest:'2',updateAvailable:true};
    agentUpdates.set({byCommand:{codex}, updating:[], checking:false,lastCheckedAt:1});
    await installAgentUpdate('codex');
    await installAgentUpdate('codex');
    expect(get(agentUpdates).waiting).toEqual(['codex']);
    await vi.advanceTimersByTimeAsync(2100);
    expect(live.install).not.toHaveBeenCalled();
    live.status = 'ready';
    await vi.advanceTimersByTimeAsync(4100);
    expect(live.install).toHaveBeenCalledExactlyOnceWith('agent_update_install',{command:'codex'});
    expect(get(agentUpdates).waiting).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('checks at startup, on reconnect and every two minutes, without installing a runtime until requested', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  live.desktop = true;
  live.status = 'ready';
  let installed = false;
  live.install.mockClear().mockImplementation(async cmd => {
    if (cmd === 'agent_updates_check') {
      return [{ command: 'antigravity-runtime', installed: installed ? '2' : '1', latest: '2', updateAvailable: !installed }];
    }
    installed = true;
    return { from: '1', to: '2' };
  });
  const stop = startAgentUpdateChecks();
  try {
    await vi.advanceTimersByTimeAsync(21_000);
    expect(live.install).toHaveBeenCalledWith('agent_updates_check', { commands: [] });
    expect(get(agentUpdates).byCommand['antigravity-runtime'].updateAvailable).toBe(true);
    const calls = live.install.mock.calls.length;
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(live.install.mock.calls.length).toBe(calls + 1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(live.install.mock.calls.length).toBe(calls + 2);
    expect(live.install.mock.calls.every(([cmd]) => cmd === 'agent_updates_check')).toBe(true);
    await installAgentUpdate('antigravity-runtime');
    expect(live.install).toHaveBeenCalledWith('agent_update_install', { command: 'antigravity-runtime' });
    expect(get(agentUpdates).byCommand['antigravity-runtime'].updateAvailable).toBe(false);
  } finally {
    stop();
    live.desktop = false;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('recognises the MiniMax launch alias while the canonical entry updates', () => {
  const before = get(agentUpdates);
  live.detected.push({ command: 'minimax', launchAlias: 'mmx', installed: true });
  try {
    agentUpdates.set({ ...before, updating: ['minimax'] });
    expect(isAgentUpdating('mmx')).toBe(true);
    expect(isAgentUpdating('minimax')).toBe(true);
  } finally {
    live.detected.pop();
    agentUpdates.set(before);
  }
});

it('installs only an agent that has an update, and says so when it was already current', async () => {
  live.status = 'ready';
  const cursor = { command: 'cursor-agent', installed: '1', latest: '1', updateAvailable: false };
  agentUpdates.set({ byCommand: { 'cursor-agent': cursor }, updating: [], checking: false, lastCheckedAt: 1 } as never);
  live.install.mockReset().mockResolvedValueOnce({ from: '1', to: '1' });
  await installAgentUpdate('cursor-agent');
  expect(live.install).not.toHaveBeenCalled();
  const newer = { ...cursor, latest: '2', updateAvailable: true };
  agentUpdates.set({ byCommand: { 'cursor-agent': newer }, updating: [], checking: false, lastCheckedAt: 1 } as never);
  await installAgentUpdate('cursor-agent');
  expect(vi.mocked(showToast).mock.lastCall?.[0]).toContain('already up to date');
});

it('auto-updates idle CLIs, skips busy ones silently, refreshes models, and avoids retrying failed versions', async () => {
  __resetIdleAutoUpdateForTests();
  live.desktop = true;
  live.refreshedModels.mockClear();
  agentAutoUpdateOnIdle.set(true);
  const codex = { command: 'codex', package: '@openai/codex', installed: '1.0.0', latest: '1.1.0', updateAvailable: true };
  try {
    // Busy chat -> skipped silently with no waiting queue.
    live.status = 'working';
    agentUpdates.set({ byCommand: { codex }, updating: [], checking: false, lastCheckedAt: 1 });
    live.install.mockReset();
    const skipped = await runIdleAutoUpdateSweep();
    expect(skipped).toEqual([]);
    expect(live.install).not.toHaveBeenCalled();
    expect(get(agentUpdates).waiting ?? []).toEqual([]);

    // Idle -> installs automatically, records lastAutoUpdated, and refreshes model catalogue.
    live.status = 'ready';
    live.install.mockReset().mockImplementation(async (cmd) => {
      if (cmd === 'agent_update_install') return { package: '@openai/codex', from: '1.0.0', to: '1.1.0' };
      return [{ ...codex, installed: '1.1.0', updateAvailable: false }];
    });
    const updated = await runIdleAutoUpdateSweep();
    expect(updated).toEqual(['codex']);
    expect(live.install).toHaveBeenCalledWith('agent_update_install', { command: 'codex' });
    expect(get(agentUpdates).lastAutoUpdated).toMatchObject({ command: 'codex', from: '1.0.0', to: '1.1.0' });
    await vi.waitFor(() => {
      expect(live.refreshedModels).toHaveBeenCalledWith('codex');
    });

    // Failed automatic install -> does not spin-retry the exact same broken version.
    const broken = { command: 'codex', package: '@openai/codex', installed: '1.1.0', latest: '1.2.0', updateAvailable: true };
    agentUpdates.set({ byCommand: { codex: broken }, updating: [], checking: false, lastCheckedAt: 1 });
    live.install.mockReset().mockImplementation(async (cmd) => {
      if (cmd === 'agent_update_install') throw new Error('registry 500');
      return [broken];
    });
    expect(await runIdleAutoUpdateSweep()).toEqual([]);
    const installAttempts = live.install.mock.calls.filter(([cmd]) => cmd === 'agent_update_install').length;
    expect(installAttempts).toBe(1);
    expect(await runIdleAutoUpdateSweep()).toEqual([]);
    const installAttemptsAfter = live.install.mock.calls.filter(([cmd]) => cmd === 'agent_update_install').length;
    expect(installAttemptsAfter).toBe(1);
  } finally {
    agentAutoUpdateOnIdle.set(false);
    live.desktop = false;
    __resetIdleAutoUpdateForTests();
  }
});
