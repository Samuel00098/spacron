import { expect, it, vi } from 'vitest';
import { get } from './storeCompat';
import { agentUpdates, installAgentUpdate } from './agentUpdates';

const live = vi.hoisted(() => ({ status: 'working', install: vi.fn(async () => ({to:'2'})) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: live.install }));
vi.mock('$lib/utils/tauri', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/usage', () => ({ usageState: store({detected:[]}) }));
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
