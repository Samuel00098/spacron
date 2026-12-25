import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ next: 0, start: vi.fn(async (_id: string) => 1), remove: vi.fn(async () => true as unknown), detach: vi.fn(async () => {}), patch: vi.fn(), create: vi.fn() }));
vi.mock('$lib/stores/computerUse', () => ({ computerUseSupported: async () => true }));
vi.mock('$lib/stores/agentAccounts', async () => ({
  accountsState: (await import('$lib/stores/storeCompat')).writable({ id: 'a' }),
  activeAccount: (state: { id: string }) => state, refreshAccounts: async () => {},
}));
vi.mock('$lib/services/structured-chat/session-store', async () => ({
  structuredSessions: (await import('$lib/stores/storeCompat')).writable({}),
  detachStructuredPaneForRecord: m.detach, updateStandaloneStructuredRecord: m.patch,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  createDraftStandaloneStructuredChat: m.create, ensureStandaloneRecordStarted: m.start, removeStandaloneStructuredChat: m.remove,
}));

const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
});

const claude = { provider: 'claude' as const, model: null, access: 'full-access' as const };
const codex = { provider: 'codex' as const, model: 'big', access: 'full-access' as const };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
let api: typeof import('./computer-agent-ready');
let sessions: { set: (value: object) => void; update: (run: (all: any) => object) => void };

async function load() {
  vi.resetModules();
  api = await import('./computer-agent-ready');
  sessions = (await import('$lib/services/structured-chat/session-store')).structuredSessions as never;
}

beforeEach(async () => {
  vi.clearAllMocks();
  stored.clear();
  m.next = 0;
  m.create.mockImplementation(() => {
    const id = `r${++m.next}`;
    sessions.update((all) => ({ ...all, [id]: {} }));
    return { id };
  });
  await load();
});

it('starts the picked agent once, and gives its chat to the first task', async () => {
  api.keepComputerAgentReady(claude);
  api.keepComputerAgentReady(claude);
  await settle();
  api.keepComputerAgentReady(claude);
  await settle();
  expect(m.create).toHaveBeenCalledTimes(1);
  expect(m.create).toHaveBeenCalledWith({ ...claude, effort: 'low', fromPill: true });
  expect(m.start).toHaveBeenCalledWith('r1', 'Computer agent');
  expect(api.takeReadyChat(codex)).toBeNull();
  expect(api.takeReadyChat(claude)).toBe('r1');
  expect(api.takeReadyChat(claude)).toBeNull();
});

it('turns on fast mode only when it was picked', async () => {
  api.createComputerAgentChat(claude);
  expect(m.patch).not.toHaveBeenCalled();
  api.createComputerAgentChat({ ...claude, fast: true });
  expect(m.patch).toHaveBeenCalledWith('r2', { fast: true });
});

it('uses the thinking level that was picked', async () => {
  for (const thinking of ['high', 'agent']) api.createComputerAgentChat({ ...claude, thinking });
  api.createComputerAgentChat({ ...claude, provider: 'gemini' as never, thinking: 'high' });
  expect(m.create.mock.calls.map(([chat]) => chat.effort)).toEqual(['high', null, null]);
  expect(m.create.mock.calls[0][0]).not.toHaveProperty('thinking');
});

it('starts Antigravity and OpenCode on quick thinking, and leaves agents without a level alone', () => {
  for (const provider of ['antigravity', 'opencode', 'copilot']) api.createComputerAgentChat({ ...claude, provider: provider as never });
  expect(m.create.mock.calls.map(([chat]) => chat.effort)).toEqual(['low', 'low', null]);
});

it('replaces it when another agent is picked, and stops it when it is not wanted', async () => {
  api.keepComputerAgentReady(claude);
  await settle();
  api.keepComputerAgentReady(codex);
  await settle();
  expect(m.remove).toHaveBeenCalledWith('r1');
  expect(m.start).toHaveBeenLastCalledWith('r2', 'Computer agent');
  api.keepComputerAgentReady(null);
  await settle();
  expect(m.detach).toHaveBeenCalledWith('r2');
  api.keepComputerAgentReady(codex);
  await settle();
  expect(m.create).toHaveBeenCalledTimes(2);
  expect(m.start).toHaveBeenCalledTimes(3);
});

it('starts another pick at once, without waiting for the first to load', async () => {
  const { get } = await import('$lib/stores/storeCompat');
  let loaded = () => {};
  m.start.mockImplementationOnce(() => new Promise((resolve) => { loaded = () => resolve(1); }));
  m.remove.mockReturnValueOnce(new Promise(() => {}));
  api.keepComputerAgentReady(claude);
  await settle();
  expect(get(api.computerAgentLoading)).toBe(true);
  api.keepComputerAgentReady(codex);
  await settle();
  expect(m.start).toHaveBeenLastCalledWith('r2', 'Computer agent');
  expect(get(api.computerAgentLoading)).toBe(false);
  loaded();
  await settle();
  expect(api.takeReadyChat(codex)).toBe('r2');
});

it('uses the empty chat again after a restart, without resuming it', async () => {
  api.keepComputerAgentReady(claude);
  await settle();
  await load();
  sessions.set({ r1: {} });
  api.keepComputerAgentReady(claude);
  await settle();
  expect(m.create).toHaveBeenCalledTimes(1);
  expect(m.patch).toHaveBeenCalledWith('r1', { nativeSessionId: null });
});

it('does not keep retrying an agent that will not start, but leaves its chat for the task', async () => {
  m.start.mockRejectedValueOnce(new Error('not signed in'));
  api.keepComputerAgentReady(claude);
  await settle();
  api.keepComputerAgentReady(claude);
  await settle();
  expect(m.start).toHaveBeenCalledTimes(1);
  expect(api.takeReadyChat(claude)).toBe('r1');
});
