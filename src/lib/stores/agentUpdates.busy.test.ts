import { expect, it, vi } from 'vitest';
import { get } from './storeCompat';
import { showToast } from './notification';
import { agentUpdates, installAgentUpdate, isAgentUpdating, startAgentUpdateChecks } from './agentUpdates';

const live = vi.hoisted(() => ({ desktop: false, detected: [] as { command: string; launchAlias: string; installed: boolean }[], status: 'working', install: vi.fn(async (_cmd: string): Promise<unknown> => ({to:'2'})) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: live.install }));
vi.mock('$lib/utils/tauri', () => ({ isTauriRuntime: () => live.desktop }));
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

it('says when a checked agent was already up to date, and when the check failed', async () => {
  live.status = 'ready';
  const cursor = { command: 'cursor-agent', installed: '1', latest: null, updateAvailable: false, checkOnIdle: true };
  agentUpdates.set({ byCommand: { 'cursor-agent': cursor }, updating: [], checking: false, lastCheckedAt: 1 } as never);
  live.install.mockReset().mockResolvedValueOnce({ from: '1', to: '1' });
  await installAgentUpdate('cursor-agent');
  expect(get(agentUpdates).results?.['cursor-agent']).toMatchObject({ outcome: 'current', version: '1' });
  expect(vi.mocked(showToast).mock.lastCall?.[0]).toContain('already up to date');
  live.install.mockRejectedValueOnce(new Error('offline'));
  await installAgentUpdate('cursor-agent');
  expect(get(agentUpdates).results?.['cursor-agent']).toMatchObject({ outcome: 'failed' });
});
