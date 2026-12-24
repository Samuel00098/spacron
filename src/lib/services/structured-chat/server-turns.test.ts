import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerChatEvent } from '$lib/services/acp-transport';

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
vi.mock('$lib/stores/agentAccounts', () => ({ accountEnvFor: vi.fn(async () => ({})) }));
vi.mock('./visuals', () => ({ prepareStructuredVisuals: async () => ({}) }));
vi.mock('$lib/stores/settings', () => ({
  chatAutoAnswerInline: { subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
  chatFollowUpSuggestions: { subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
}));

import { createAcpProvider } from './acp-session';

describe('a turn the server ran for a phone', () => {
  let emit: (event: ServerChatEvent) => void;
  const provider = createAcpProvider('opencode');
  beforeEach(async () => {
    transport.open.mockResolvedValue({
      id: 42,
      request: vi.fn(async () => ({})), onNotification: vi.fn(async () => {}), onRequest: vi.fn(async () => {}),
      onExit: vi.fn(async () => {}), onRawLine: vi.fn(async () => {}), respond: vi.fn(async () => {}), close: vi.fn(async () => {}),
      onServerEvent: vi.fn(async (handler: typeof emit) => { emit = handler; }),
    });
    await provider.start(1, '/repo');
  });

  it('shows the message, works until the server says it is over, and names its process', () => {
    emit({ type: 'user', id: 'user-1', text: 'From my phone' });
    expect(provider.get(1)).toMatchObject({ status: 'working' });
    expect(provider.get(1)?.items.at(-1)).toMatchObject({ id: 'user-1', kind: 'user', text: 'From my phone' });
    emit({ type: 'idle' });
    expect(provider.get(1)?.status).toBe('ready');
    expect(provider.processId?.(1)).toBe(42);
  });

  it('leaves a turn started here to its own reply', async () => {
    let finish!: (value: { stopReason: string }) => void;
    transport.prompt.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await provider.send(1, 'From here');
    emit({ type: 'idle' });
    expect(provider.get(1)?.status).toBe('working');
    finish({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(provider.get(1)?.status).toBe('ready'));
  });
});
