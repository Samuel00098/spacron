import { beforeEach, describe, expect, it, vi } from 'vitest';

const states = vi.hoisted(() => new Map<number, { model: string | null }>());

vi.mock('$lib/stores/terminal', () => ({ prepareSessionBrief: vi.fn(async () => null) }));
vi.mock('$lib/services/orchestrator/agent-charter', () => ({ buildAgentCharter: vi.fn(), buildProjectBriefMessage: vi.fn() }));
vi.mock('./codex-session', () => ({ codexProvider: { agent: 'codex', start: vi.fn(), send: vi.fn(), close: vi.fn(), setModel: vi.fn() } }));
vi.mock('./claude-session', () => ({ claudeProvider: { agent: 'claude', start: vi.fn(), send: vi.fn(), close: vi.fn(), setModel: vi.fn() } }));
vi.mock('./pi-session', () => ({ piProvider: { agent: 'pi', start: vi.fn(), send: vi.fn(), close: vi.fn(), setModel: vi.fn() } }));
vi.mock('./acp-session', () => ({ createAcpProvider: (agent: string) => ({ agent, start: vi.fn(), send: vi.fn(), close: vi.fn(), setModel: vi.fn() }) }));
vi.mock('./mcp-subagents', () => ({}));

import { registerStructuredChatProvider, setStructuredChatModel, startStructuredChat } from './registry';
import type { StructuredChatProvider } from './provider';

describe('last picked model', () => {
  const start = vi.fn(async (_id: number, _cwd: string, _options?: { model?: string | null }) => {});
  const startedModel = () => start.mock.lastCall?.[2]?.model ?? null;

  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) });
    states.clear();
    start.mockClear();
    registerStructuredChatProvider({
      agent: 'codex', get: (id: number) => states.get(id) ?? null, start, send: vi.fn(), close: vi.fn(), setModel: vi.fn(),
    } as unknown as StructuredChatProvider);
    // Picked in some other chat.
    setStructuredChatModel('codex', 1, 'other-chat-model');
  });

  it('is the starting model of a new conversation', async () => {
    await startStructuredChat('codex', 2, '/repo');
    expect(startedModel()).toBe('other-chat-model');
  });

  it('never replaces the model of a chat that already has one', async () => {
    await startStructuredChat('codex', 2, '/repo', { model: 'own-model' });
    expect(startedModel()).toBe('own-model');
    states.set(2, { model: 'own-model' });
    await startStructuredChat('codex', 2, '/repo');
    expect(startedModel()).toBe('own-model');
  });

  it('is not forced on a resumed conversation', async () => {
    await startStructuredChat('codex', 2, '/repo', { resumeId: 'thread' });
    expect(startedModel()).toBeNull();
  });
});
