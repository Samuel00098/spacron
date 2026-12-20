import { beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({
  open: vi.fn(), create: vi.fn(), accountEnv: vi.fn(),
}));
vi.mock('$lib/services/acp-transport', () => ({
  ACP_NO_CLIENT_TOOLS: {},
  openAgentSession: transport.open,
  createAcpNativeSession: transport.create,
  initializeAcp: vi.fn(async () => ({ authMethods: [] })),
  authenticateAcp: vi.fn(), promptAcpNativeSession: vi.fn(),
  setAcpSessionMode: vi.fn(), setAcpSessionModel: vi.fn(),
  stderrTail: () => ({ text: () => '' }),
  withTimeout: (promise: Promise<unknown>) => promise,
}));
vi.mock('$lib/stores/agentAccounts', () => ({ accountEnvFor: transport.accountEnv }));
vi.mock('./visuals', () => ({ prepareStructuredVisuals: async () => ({}) }));
vi.mock('$lib/stores/settings', () => ({
  chatAutoAnswerInline: { subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
  chatFollowUpSuggestions: { subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
}));

import { createAcpProvider, probeLocalAcpModels } from './acp-session';
import { setAcpSessionMode } from '$lib/services/acp-transport';
import type { AcpServerRequest } from '$lib/services/acp-transport';
import { piProvider } from './pi-session';

function session() {
  let raw: (line: string) => void = () => {};
  return {
    request: vi.fn(async (_method: string, _params: unknown) => ({ sessionId: 'saved-session' })),
    onNotification: vi.fn(async (_listener: (notification: Record<string, unknown>) => void) => {}),
    onRequest: vi.fn(async (_listener: (request: AcpServerRequest) => void) => {}),
    onExit: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
    onRawLine: vi.fn(async (listener: (line: string) => void) => { raw = listener; }),
    writeRaw: vi.fn(async (line: string) => {
      const frame = JSON.parse(line);
      queueMicrotask(() => raw(JSON.stringify({ type: 'response', id: frame.id, success: true,
        data: frame.type === 'get_state' ? { sessionId: 'saved-session' } : { models: [] } })));
    }),
    close: vi.fn(async () => {}),
  };
}

describe('history resumes the native conversation under its owner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transport.create.mockResolvedValue({ sessionId: 'new-session' });
    transport.accountEnv.mockResolvedValue({ ACCOUNT_HOME: '/accounts/original' });
  });

  it.each(['opencode', 'grok', 'antigravity', 'cursor', 'copilot', 'omp'])('%s loads the saved ACP id and explicit account', async (agent) => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider(agent);
    await provider.start(1, '/repo', { resumeId: 'saved-session', accountId: 'original' });
    expect(transport.accountEnv).toHaveBeenCalledWith(agent, 'original');
    expect(transport.open.mock.calls[0][3]).toMatchObject({ ACCOUNT_HOME: '/accounts/original' });
    expect(rpc.request).toHaveBeenCalledWith('session/load', { sessionId: 'saved-session', cwd: '/repo', mcpServers: [] });
    expect(transport.create).not.toHaveBeenCalled();
    expect(provider.get(1)).toMatchObject({ status: 'ready', threadId: 'saved-session' });
    await provider.close(1);
  });

  it('Pi joins a second start on the same pane instead of spawning a rival CLI', async () => {
    transport.open.mockResolvedValueOnce(session());
    await Promise.all([piProvider.start(23, '/repo'), piProvider.start(23, '/repo')]);
    expect(transport.open).toHaveBeenCalledTimes(1);
    expect(piProvider.get(23)?.status).toBe('ready');
    await piProvider.close(23);
  });

  it('joins a second start on the same pane instead of spawning a rival agent', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    transport.create.mockResolvedValueOnce({ sessionId: 'ses_only' });
    const provider = createAcpProvider('opencode');
    await Promise.all([provider.start(21, '/repo'), provider.start(21, '/repo')]);
    expect(transport.open).toHaveBeenCalledTimes(1);
    expect(transport.create).toHaveBeenCalledTimes(1);
    expect(provider.get(21)).toMatchObject({ status: 'ready', threadId: 'ses_only' });
    await provider.close(21);
  });

  it('does not write a session id onto a pane closed while it was opening', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    let answer!: (value: { sessionId: string }) => void;
    transport.create.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const provider = createAcpProvider('opencode');
    const pending = provider.start(22, '/repo');
    await vi.waitFor(() => expect(transport.create).toHaveBeenCalled());
    await provider.close(22);
    answer({ sessionId: 'ses_late' });
    await pending;
    expect(provider.get(22)?.threadId ?? null).toBeNull();
    expect(rpc.close).toHaveBeenCalled();
  });

  it('uses the Copilot permission selector and receives commands advertised during startup', async () => {
    const rpc = session();
    rpc.request.mockImplementation(async (method) => {
      if (method === 'session/load') {
        const notify = rpc.onNotification.mock.calls[0][0];
        notify({ params: { update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'context', description: 'Show context' }] } } });
      }
      return { sessionId: 'saved-session', configOptions: [{ id: 'allow_all', category: 'permissions', options: [{ value: 'off' }, { value: 'auto' }, { value: 'on' }] }] };
    });
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('copilot');
    await provider.start(10, '/repo', { resumeId: 'saved-session', access: 'auto' });
    expect(rpc.request).toHaveBeenCalledWith('session/set_config_option', { sessionId: 'saved-session', configId: 'allow_all', value: 'auto' });
    expect(provider.get(10)?.availableCommands).toEqual([{ name: '/context', description: 'Show context' }]);
    await provider.close(10);
  });

  it('opens a registered ACP command through the shared structured adapter', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('acp:example-agent --acp "two words"');
    await provider.start(11, '/repo', { resumeId: 'saved-session' });
    expect(transport.open).toHaveBeenCalledWith('example-agent', ['--acp', 'two words'], '/repo', expect.any(Object));
    expect(provider.get(11)?.status).toBe('ready');
    await provider.close(11);
  });

  it('discovers a registered agent’s legacy permission modes and refreshes the selector from config updates', async () => {
    const rpc = session();
    const modes = { availableModes: ['default', 'acceptEdits', 'plan'].map((id) => ({ id })) };
    const response = { sessionId: 'saved-session', modes };
    rpc.request.mockResolvedValue(response);
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('acp:example-agent --acp');
    await provider.start(11, '/repo', { resumeId: 'saved-session', access: 'auto' });
    expect(provider.get(11)?.availableAccessModes).toEqual(['ask', 'auto']);
    expect(setAcpSessionMode).toHaveBeenCalledWith(rpc, 'saved-session', 'acceptEdits');

    const notify = rpc.onNotification.mock.calls[0][0];
    notify({ params: { update: { sessionUpdate: 'config_option_update', configOptions: [{
      id: 'approval_mode',
      options: [{ name: 'Approval', options: [{ value: 'prompt', name: 'Ask' }, { value: 'unattended', name: 'Full access' }] }],
    }] } } });
    expect(provider.get(11)?.availableAccessModes).toEqual(['ask', 'full-access']);
    provider.setAccess(11, 'full-access');
    expect(rpc.request).toHaveBeenCalledWith('session/set_config_option', {
      sessionId: 'saved-session', configId: 'approval_mode', value: 'unattended',
    });
    await provider.close(11);
  });

  it('reads the local ACP model catalog without starting a turn', async () => {
    const rpc = session();
    transport.open.mockResolvedValueOnce(rpc);
    transport.create.mockResolvedValueOnce({
      sessionId: 'model-catalog',
      configOptions: [{ id: 'model', category: 'model', options: [{ value: 'model-a', name: 'Model A' }] }],
    });
    expect(await probeLocalAcpModels('acp:kilo', '/repo')).toEqual([
      expect.objectContaining({ id: 'model-a', label: 'Model A' }),
    ]);
    expect(transport.open).toHaveBeenCalledWith('kilo', ['acp'], '/repo', expect.any(Object));
    expect(rpc.request).not.toHaveBeenCalled();
    expect(rpc.close).toHaveBeenCalledOnce();
  });

  it('reports a failed ACP resume without creating a replacement session', async () => {
    const rpc = session();
    rpc.request.mockRejectedValue(new Error('Session not found'));
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('cursor');
    await provider.start(2, '/repo', { resumeId: 'missing-session', accountId: 'original' });
    expect(provider.get(2)).toMatchObject({ status: 'failed', error: expect.stringContaining('Could not resume Cursor') });
    expect(transport.create).not.toHaveBeenCalled();
    await provider.close(2);
  });

  it.each(['antigravity', 'opencode', 'grok', 'cursor', 'copilot', 'omp'])('%s keeps the final reply after its tools, even with reused stream ids', async (agent) => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider(agent);
    await provider.start(9, '/repo');
    const notify = rpc.onNotification.mock.calls[0][0];
    const update = (sessionUpdate: string, text: string) => notify({ params: { update: { sessionUpdate,
      id: 'reused-provider-message-id', content: { type: 'text', text } } } });
    update('agent_message_chunk', 'Checking ');
    update('agent_message_chunk', 'the files.');
    notify({ params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read file', rawInput: {} } } });
    update('agent_message_chunk', 'The work ');
    notify({ params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed', content: { type: 'text', text: 'File read' } } } });
    update('agent_message_chunk', 'is complete.');
    const items = provider.get(9)!.items;
    expect(items.map((item) => item.kind)).toEqual(['assistant', 'tool', 'assistant']);
    expect(items[0].text).toBe('Checking the files.');
    expect(items[1]).toMatchObject({ toolStatus: 'done', toolOutput: 'File read' });
    expect(items[2].text).toBe('The work is complete.');
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    await provider.close(9);
  });

  it('keeps replayed conversation replies beside their own user turns', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('antigravity');
    await provider.start(10, '/repo', { resumeId: 'saved-session' });
    const notify = rpc.onNotification.mock.calls[0][0];
    for (const [sessionUpdate, text] of [
      ['user_message_chunk', 'First question'], ['agent_message_chunk', 'First answer'],
      ['user_message_chunk', 'Second question'], ['agent_message_chunk', 'Second answer'],
    ]) notify({ params: { update: { sessionUpdate, content: { type: 'text', text } } } });
    expect(provider.get(10)!.items.map((item) => [item.kind, item.text])).toEqual([
      ['user', 'First question'], ['assistant', 'First answer'], ['user', 'Second question'], ['assistant', 'Second answer'],
    ]);
    await provider.close(10);
  });

  it('asks in Antigravity Auto and keeps fixed choices explicit in Full access', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('antigravity');
    await provider.start(11, '/repo', { access: 'auto' });
    const request = rpc.onRequest.mock.calls[0][0];
    const options = [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }];
    request({ requestId: 1, method: 'session/request_permission', params: { toolCall: { kind: 'edit' }, options } });
    expect(rpc.respond).not.toHaveBeenCalled();
    expect(provider.get(11)?.approvals[0]?.requestId).toBe(1);
    await provider.answerApproval(11, 1, 'accept', 'once');
    expect(rpc.respond).toHaveBeenCalledWith(1, { outcome: { outcome: 'selected', optionId: 'once' } });

    provider.setAccess(11, 'full-access');
    request({ requestId: 2, method: 'session/request_permission', params: { toolCall: { kind: 'execute' }, options } });
    expect(rpc.respond).toHaveBeenCalledWith(2, { outcome: { outcome: 'selected', optionId: 'once' } });
    request({ requestId: 3, method: 'session/request_permission', params: { toolCall: { toolCallId: 'interaction_3' }, options } });
    expect(rpc.respond).toHaveBeenCalledTimes(2);
    expect(provider.get(11)?.approvals[0]?.requestId).toBe(3);
    await provider.close(11);
  });

  it('Pi opens the requested session at launch and keeps its native identity', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    await piProvider.start(3, '/repo', { resumeId: 'saved-session', accountId: 'default' });
    expect(transport.accountEnv).toHaveBeenCalledWith('pi', 'default');
    expect(transport.open).toHaveBeenCalledWith('pi', ['--mode', 'rpc', '--session', 'saved-session'], '/repo', expect.any(Object));
    expect(piProvider.get(3)).toMatchObject({ status: 'ready', threadId: 'saved-session' });
    expect(piProvider.conversationId?.(3)).toBe('saved-session');
    await piProvider.close(3);
  });

  it('Pi withholds an unsaved session id until a message is persisted, streams turns without duplication, and recovers cleanly on exit', async () => {
    let raw: (line: string) => void = () => {};
    let exit: () => void = () => {};
    const freshRpc = {
      request: vi.fn(),
      onNotification: vi.fn(async () => {}),
      onRequest: vi.fn(async () => {}),
      onExit: vi.fn(async (listener: () => void) => { exit = listener; }),
      respond: vi.fn(async () => {}),
      onRawLine: vi.fn(async (listener: (line: string) => void) => { raw = listener; }),
      writeRaw: vi.fn(async (line: string) => {
        const frame = JSON.parse(line);
        if (frame.type === 'get_state') {
          queueMicrotask(() => raw(JSON.stringify({
            type: 'response',
            id: frame.id,
            command: 'get_state',
            success: true,
            data: { sessionId: 'fresh-pi-id', messageCount: 0, thinkingLevel: 'medium' },
          })));
        } else if (frame.type === 'get_available_models') {
          queueMicrotask(() => raw(JSON.stringify({
            type: 'response',
            id: frame.id,
            command: 'get_available_models',
            success: true,
            data: { models: [{ id: 'kimi', name: 'Kimi', provider: 'openrouter', reasoning: true }] },
          })));
        } else if (frame.type === 'get_commands' || frame.type === 'get_session_stats') {
          queueMicrotask(() => raw(JSON.stringify({ type: 'response', id: frame.id, command: frame.type, success: true, data: {} })));
        }
      }),
      close: vi.fn(async () => {}),
    };
    transport.open.mockResolvedValueOnce(freshRpc);
    await piProvider.start(31, '/repo');
    // Unsaved session (messageCount === 0) must not expose threadId before a message is persisted.
    expect(piProvider.get(31)).toMatchObject({ status: 'ready', threadId: null, effort: 'medium' });
    expect(piProvider.get(31)?.models[0]?.efforts).toEqual(['off', 'minimal', 'low', 'medium', 'high']);

    // Send a prompt and feed a realistic Pi 1.8 turn with user echo, thinking, tool call, text stream, and settle.
    await piProvider.send(31, 'list files');
    raw(JSON.stringify({ type: 'agent_start' }));
    raw(JSON.stringify({ type: 'message_start', message: { role: 'user', content: 'list files' } }));
    raw(JSON.stringify({ type: 'message_end', message: { role: 'user', content: 'list files' } }));
    // Persisted on disk now -> threadId is published, and status stays working!
    expect(piProvider.get(31)?.threadId).toBe('fresh-pi-id');
    expect(piProvider.get(31)?.status).toBe('working');

    raw(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Checking...' } }));
    raw(JSON.stringify({ type: 'tool_execution_start', toolCallId: 'call_9', toolName: 'ls', args: { path: '.' } }));
    raw(JSON.stringify({ type: 'tool_execution_end', toolCallId: 'call_9', toolName: 'ls', result: { content: [{ type: 'text', text: 'a.ts' }] }, isError: false }));
    raw(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Found ' } }));
    raw(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'a.ts.' } }));
    raw(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: 'Found a.ts.' } }));
    raw(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Found a.ts.' }], stopReason: 'stop' } }));
    raw(JSON.stringify({ type: 'turn_end' }));
    expect(piProvider.get(31)?.status).toBe('working');
    raw(JSON.stringify({ type: 'agent_settled', aborted: false }));

    const settled = piProvider.get(31);
    expect(settled?.status).toBe('ready');
    expect(settled?.items.filter((i) => i.kind === 'assistant').map((i) => i.text)).toEqual(['Found a.ts.']);
    expect(settled?.items.filter((i) => i.kind === 'reasoning').map((i) => i.text)).toEqual(['Checking...']);
    expect(settled?.items.filter((i) => i.kind === 'tool')).toEqual([
      expect.objectContaining({ id: 'call_9', toolName: 'ls', toolInput: '{"path":"."}', toolOutput: 'a.ts', toolStatus: 'done' }),
    ]);

    // Prompt rejection stops working immediately instead of spinning forever.
    await piProvider.send(31, 'fail me');
    expect(piProvider.get(31)?.status).toBe('working');
    raw(JSON.stringify({ type: 'response', command: 'prompt', success: false, error: 'Provider key missing' }));
    expect(piProvider.get(31)).toMatchObject({ status: 'ready', error: 'Provider key missing' });

    // Process crash frees the runtime so a reconnect start() succeeds immediately.
    exit();
    expect(piProvider.get(31)?.status).toBe('failed');

    // Simulate a fast startup crash (e.g. missing session) rejecting get_state immediately without waiting on timeout.
    const crashRpc = {
      request: vi.fn(),
      onNotification: vi.fn(async () => {}),
      onRequest: vi.fn(async () => {}),
      onExit: vi.fn(async (listener: () => void) => { exit = listener; }),
      respond: vi.fn(async () => {}),
      onRawLine: vi.fn(async () => {}),
      writeRaw: vi.fn(async () => { queueMicrotask(() => exit()); }),
      close: vi.fn(async () => {}),
    };
    transport.open.mockResolvedValueOnce(crashRpc);
    await piProvider.start(31, '/repo', { resumeId: 'missing-id' });
    expect(piProvider.get(31)?.status).toBe('failed');

    // A subsequent fresh reconnect on the same paneId succeeds cleanly.
    const recoveredRpc = session();
    transport.open.mockResolvedValueOnce(recoveredRpc);
    await piProvider.start(31, '/repo');
    expect(piProvider.get(31)?.status).toBe('ready');
    await piProvider.close(31);
  });

  it('Antigravity suppresses duplicate ask_question tool rows and fallback question prose so it matches Codex', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const provider = createAcpProvider('antigravity');
    await provider.start(12, '/repo');
    const notify = rpc.onNotification.mock.calls[0][0];

    // Send a prompt to enter working state, then emit ask_question + its
    // tool update + Antigravity's fallback assistant text echo before settling.
    const { promptAcpNativeSession } = await import('$lib/services/acp-transport');
    vi.mocked(promptAcpNativeSession).mockImplementationOnce(async () => {
      notify({
        params: {
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'ask-1',
            name: 'ask_question',
            rawInput: {
              questions: [
                { question: 'Which workspace?', options: ['New isolated worktree', 'Main checkout'] },
              ],
            },
          },
        },
      });
      notify({ params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'ask-1', status: 'completed', content: { type: 'text', text: 'asked' } } } });
      notify({ params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Which workspace?\n1. New isolated worktree\n2. Main checkout' } } } });
      return { stopReason: 'end_turn' };
    });

    await provider.send(12, 'Delegate to Grok');
    await Promise.resolve();
    const state = provider.get(12)!;
    // Question appears ONLY in the AskCard (approvals), not duplicated as a tool row or assistant prose.
    expect(state.approvals).toHaveLength(1);
    expect(state.approvals[0].questions?.[0].text).toBe('Which workspace?');
    expect(state.items.filter((i) => i.kind === 'tool')).toHaveLength(0);
    expect(state.items.filter((i) => i.kind === 'assistant')).toHaveLength(0);
    await provider.close(12);
  });

  it('Antigravity updates thought_level via session/set_config_option and clears effort when switching to a model without thought_level', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    transport.create.mockResolvedValueOnce({
      sessionId: 'agy-effort-1',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
            { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: 'high',
          options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
        },
      ],
    });
    rpc.request.mockImplementation(async (method: string, rawParams: unknown) => {
      const params = (rawParams ?? {}) as Record<string, unknown>;
      if (method === 'session/set_config_option' && params.configId === 'thought_level') {
        return {
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' }] },
            { id: 'thought_level', category: 'thought_level', currentValue: params.value, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
          ],
        } as any;
      }
      if (method === 'session/set_config_option' && params.configId === 'model' && params.value === 'claude-opus-5-5') {
        return {
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'claude-opus-5-5', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' }] },
            { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
          ],
        } as any;
      }
      if (method === 'session/set_config_option' && params.configId === 'model' && params.value === 'gemini-pro-orchestrator-neon') {
        return {
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-pro-orchestrator-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' }] },
          ],
        } as any;
      }
      return { sessionId: 'agy-effort-1' };
    });

    const provider = createAcpProvider('antigravity');
    await provider.start(14, '/repo');
    expect(provider.get(14)).toMatchObject({ model: 'gemini-4-neon', effort: 'high' });
    expect(provider.get(14)?.models.find((m) => m.id === 'gemini-4-neon')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh']);

    provider.setEffort(14, 'medium');
    await vi.waitFor(() => expect(provider.get(14)?.effort).toBe('medium'));
    expect(rpc.request).toHaveBeenCalledWith('session/set_config_option', {
      sessionId: 'agy-effort-1',
      configId: 'thought_level',
      value: 'medium',
    });

    provider.setModel(14, 'claude-opus-5-5');
    await vi.waitFor(() => expect(provider.get(14)?.models.find((m) => m.id === 'claude-opus-5-5')?.efforts).toEqual(['low', 'medium', 'high']));

    provider.setModel(14, 'gemini-pro-orchestrator-neon');
    await vi.waitFor(() => expect(provider.get(14)?.effort).toBeNull());
    expect(provider.get(14)?.models.find((m) => m.id === 'gemini-pro-orchestrator-neon')?.efforts).toEqual([]);
    await provider.close(14);
  });

  it('Antigravity send() resolves while the turn is still running so follow-up messages can be queued mid-turn', async () => {
    const rpc = session();
    transport.open.mockResolvedValue(rpc);
    const { promptAcpNativeSession } = await import('$lib/services/acp-transport');
    let resolveTurn!: (value: { stopReason: string }) => void;
    vi.mocked(promptAcpNativeSession).mockImplementationOnce(() => new Promise((resolve) => { resolveTurn = resolve; }));

    const provider = createAcpProvider('antigravity');
    await provider.start(15, '/repo');

    // Must resolve before the ACP turn finishes so composer `sending` clears.
    await provider.send(15, 'First message');
    expect(provider.get(15)?.error).toBeNull();
    expect(provider.get(15)?.status).toBe('working');

    resolveTurn({ stopReason: 'end_turn' });
    await vi.waitFor(() => expect(provider.get(15)?.status).toBe('ready'));
    await provider.close(15);
  });
});
