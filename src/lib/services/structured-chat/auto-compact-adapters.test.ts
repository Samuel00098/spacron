import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({ open: vi.fn(), prompt: vi.fn() }));
vi.mock('$lib/services/acp-transport', () => ({
  ACP_NO_CLIENT_TOOLS: {},
  openAgentSession: transport.open,
  createAcpNativeSession: vi.fn(async () => ({ sessionId: 'native' })),
  initializeAcp: vi.fn(async () => ({ authMethods: [] })),
  authenticateAcp: vi.fn(), promptAcpNativeSession: transport.prompt,
  setAcpSessionMode: vi.fn(), setAcpSessionModel: vi.fn(),
  stderrTail: () => ({ text: () => '' }),
  withTimeout: (promise: Promise<unknown>) => promise,
}));
vi.mock('$lib/stores/agentAccounts', () => ({ accountEnvFor: async () => ({}) }));
vi.mock('./visuals', () => ({ prepareStructuredVisuals: async () => ({}) }));

import { autoCompactLimit } from '$lib/services/token-limits';
import { createAcpProvider } from './acp-session';
import { piProvider } from './pi-session';

type Frame = Record<string, unknown>;

function session(piTokens = 0) {
  let raw: (line: string) => void = () => {};
  let notify: (frame: Frame) => void = () => {};
  const sent: string[] = [];
  const answer = (frame: Frame) => queueMicrotask(() => raw(JSON.stringify(frame)));
  return {
    sent,
    emit: (frame: Frame) => raw(JSON.stringify(frame)),
    update: (update: Frame) => notify({ method: 'session/update', params: { update } }),
    request: vi.fn(async () => ({ sessionId: 'native' })),
    notify: vi.fn(async () => {}),
    onNotification: vi.fn(async (listener: (frame: Frame) => void) => { notify = listener; }),
    onRequest: vi.fn(async () => {}),
    onExit: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
    onRawLine: vi.fn(async (listener: (line: string) => void) => { raw = listener; }),
    writeRaw: vi.fn(async (line: string) => {
      const frame = JSON.parse(line) as Frame;
      sent.push(String(frame.type));
      const data = frame.type === 'get_session_stats' ? { contextUsage: { tokens: piTokens, contextWindow: 200_000 } }
        : frame.type === 'compact' ? { estimatedTokensAfter: 30_000 }
        : { models: [] };
      answer({ type: 'response', id: frame.id, success: true, data });
    }),
    close: vi.fn(async () => {}),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const prompts = () => transport.prompt.mock.calls.map((call) => call[2] as string);

beforeEach(() => {
  transport.open.mockReset();
  transport.prompt.mockReset();
  autoCompactLimit.set(100_000);
});
afterEach(() => autoCompactLimit.set(0));

describe('ACP agents over the auto-compact size', () => {
  async function run(agent: string, sessionId: number, commands: string[], used: number) {
    const fake = session();
    transport.open.mockResolvedValue(fake);
    const provider = createAcpProvider(agent);
    await provider.start(sessionId, '/work');
    fake.update({ sessionUpdate: 'available_commands_update', availableCommands: commands.map((name) => ({ name })) });
    transport.prompt.mockImplementation(async (_session, _id, text: string) => {
      if (text !== '/compact') fake.update({ sessionUpdate: 'usage_update', used, size: 1_000_000 });
      return { stopReason: 'end_turn' };
    });
    await provider.send(sessionId, 'hello');
    await settle();
    await settle();
    return provider;
  }

  it('sends /compact once after the turn, with a note in the chat', async () => {
    const provider = await run('opencode', 901, ['compact'], 120_000);
    expect(prompts()).toEqual([expect.stringContaining('hello'), '/compact']);
    expect(provider.get(901)?.items.some((item) => item.kind === 'notice' && item.text.startsWith('Auto-compact'))).toBe(true);
    expect(provider.get(901)?.status).toBe('ready');
  });

  it('leaves an agent without the command, or under the size, alone', async () => {
    await run('opencode', 902, ['init'], 120_000);
    await run('opencode', 903, ['compact'], 50_000);
    expect(prompts()).not.toContain('/compact');
  });

  it("reads Grok's size from the finished turn", async () => {
    const fake = session();
    transport.open.mockResolvedValue(fake);
    const provider = createAcpProvider('grok');
    await provider.start(904, '/work');
    fake.update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] });
    transport.prompt.mockImplementation(async (_session, _id, text: string) => (
      { stopReason: 'end_turn', _meta: { totalTokens: text === '/compact' ? 0 : 130_000 } }
    ));
    await provider.send(904, 'hello');
    await settle();
    await settle();
    expect(prompts()).toContain('/compact');
    expect(provider.get(904)?.contextUsed).toBe(130_000);
  });
});

describe('Pi over the auto-compact size', () => {
  it('compacts once Pi has settled, not on earlier events', async () => {
    const fake = session(150_000);
    transport.open.mockResolvedValue(fake);
    await piProvider.start(905, '/work');
    await piProvider.send(905, 'hello');
    fake.emit({ type: 'turn_end' });
    await settle();
    await settle();
    expect(fake.sent).not.toContain('compact');
    fake.emit({ type: 'agent_settled' });
    await settle();
    await settle();
    await settle();
    expect(fake.sent.filter((type) => type === 'compact')).toHaveLength(1);
    expect(piProvider.get(905)).toMatchObject({ status: 'ready', contextUsed: 30_000 });
    await piProvider.close(905);
  });

  it('does not compact after a reply that failed', async () => {
    const fake = session(150_000);
    transport.open.mockResolvedValue(fake);
    await piProvider.start(907, '/work');
    await piProvider.send(907, 'hello');
    fake.emit({ type: 'message_end', message: { role: 'assistant', errorMessage: '402: no credits' } });
    fake.emit({ type: 'agent_settled' });
    await settle();
    await settle();
    expect(fake.sent).not.toContain('compact');
    await piProvider.close(907);
  });

  it('does not compact a run the user stopped', async () => {
    const fake = session(150_000);
    transport.open.mockResolvedValue(fake);
    await piProvider.start(906, '/work');
    await piProvider.send(906, 'hello');
    await piProvider.interrupt(906);
    fake.emit({ type: 'agent_settled' });
    await settle();
    await settle();
    expect(fake.sent).not.toContain('compact');
    await piProvider.close(906);
  });
});
