import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('$lib/stores/agentAccounts', () => ({ accountEnvFor: vi.fn(async () => ({})) }));
vi.mock('./visuals', () => ({ prepareStructuredVisuals: vi.fn(async () => ({})) }));

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createAcpSubagentTracker } from './acp-subagents';
import { codexProvider } from './codex-session';
import { applyCodexSubagentEvent } from './codex-subagents';
import { createAcpProvider } from './acp-session';
import type { StructuredSubagentSession } from './provider';

afterEach(() => vi.clearAllMocks());

/** Feeds updates to a tracker the way the ACP session does. */
function acp(agent: string) {
  const tracker = createAcpSubagentTracker(agent, agent);
  let children: StructuredSubagentSession[] = [];
  return {
    send(update: Record<string, unknown>, working = true) {
      const result = tracker.observe(1, update, children, working);
      children = result.children;
      return result.consumed;
    },
    endTurn(interrupted = false) { children = tracker.endTurn(1, children, interrupted); },
    get children() { return children; },
  };
}
const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];
const call = (rest: Record<string, unknown>) => ({ sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'pending', ...rest });
const update = (rest: Record<string, unknown>) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', ...rest });

// Event order from a live run of codex-cli 0.180.0.
describe("Codex's own subagents", () => {
  it('shows the child and keeps its events off the parent chat', async () => {
    let notify: (event: { payload: unknown }) => void = () => {};
    vi.mocked(listen).mockImplementation(async (name, handler) => {
      if (String(name).includes('notification')) notify = handler as typeof notify;
      return () => {};
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'codex_app_server_launch') return { command: 'codex', args: [], env: {} };
      if (command === 'acp_start') return { id: 3 };
      if (command === 'acp_request') return { result: args && 'method' in args && args.method === 'thread/start' ? { thread: { id: 'main' } } : {} };
    });
    await codexProvider.start(301, '/repo', {});
    const send = (method: string, params: unknown) => notify({ payload: { method, params } });
    const activity = (id: string, kind: string) => ({ type: 'subAgentActivity', id, kind, agentThreadId: 'child', agentPath: '/root/ping', model: kind === 'started' ? 'gpt-6.3-astra' : null });
    const chat = () => codexProvider.get(301)!;

    send('turn/started', { threadId: 'main', turn: { id: 't1' } });
    send('item/started', { threadId: 'main', item: activity('a1', 'started') });
    send('item/completed', { threadId: 'main', item: activity('a1', 'started') });
    expect(codexProvider.subagents!(301)).toMatchObject([{ id: 'child', name: 'ping', model: 'gpt-6.3-astra', status: 'running' }]);

    send('thread/tokenUsage/updated', { threadId: 'main', tokenUsage: { last: { totalTokens: 900 }, modelContextWindow: 1000 } });
    send('turn/started', { threadId: 'child', turn: { id: 't2' } });
    send('item/started', { threadId: 'child', item: { type: 'commandExecution', id: 'x', command: 'rg TODO', status: 'inProgress' } });
    send('item/agentMessage/delta', { threadId: 'child', itemId: 'm1', delta: 'pong' });
    send('item/completed', { threadId: 'child', item: { type: 'agentMessage', id: 'm1', text: 'pong', phase: 'final_answer' } });
    send('thread/tokenUsage/updated', { threadId: 'child', tokenUsage: { last: { totalTokens: 5 }, modelContextWindow: 1000 } });
    send('item/started', { threadId: 'main', item: activity('a2', 'completed') });
    send('turn/completed', { threadId: 'child', turn: { id: 't2', status: 'completed' } });

    expect(codexProvider.subagents!(301)).toMatchObject([{ status: 'completed', output: 'pong', log: [{ text: 'rg TODO' }] }]);
    expect(chat()).toMatchObject({ status: 'working', contextUsed: 900 });
    expect(chat().items).toEqual([]);

    send('item/completed', { threadId: 'main', item: { type: 'agentMessage', id: 'm2', text: 'done', phase: 'final_answer' } });
    send('turn/completed', { threadId: 'main', turn: { id: 't1', status: 'completed' } });
    expect(chat()).toMatchObject({ status: 'ready', items: [{ id: 'm2', text: 'done' }] });
    await codexProvider.close(301);
  });

  it('reads the other multi-agent mode, failures, and leaves unknown threads alone', () => {
    const spawned = applyCodexSubagentEvent(1, 'main', [], 'item/completed', { threadId: 'main', item: {
      type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['k'], prompt: 'Check quotas', agentsStates: { k: { status: 'running', message: null } },
    } });
    expect(spawned).toMatchObject({ consumed: false, children: [{ id: 'k', assignment: 'Check quotas', status: 'running' }] });
    const failed = applyCodexSubagentEvent(1, 'main', spawned.children, 'turn/completed', { threadId: 'k', turn: { status: 'failed', error: { message: 'No quota' } } });
    expect(failed).toMatchObject({ consumed: true, children: [{ status: 'failed', output: 'No quota' }] });
    expect(applyCodexSubagentEvent(1, 'main', spawned.children, 'turn/completed', { threadId: 'resumed' })).toEqual({ consumed: false, children: spawned.children });
  });
});

describe('subagents run by ACP agents', () => {
  // Updates from a live run of OpenCode.
  it('follows an OpenCode subagent that outlives its call, without claiming a result', () => {
    const chat = acp('opencode');
    chat.send(call({ name: 'subagent', title: 'subagent', kind: 'think', rawInput: {} }));
    chat.send(update({ status: 'in_progress', title: 'subagent', rawInput: { agent: 'general', description: 'River story', prompt: 'Write it' } }));
    chat.send(update({ status: 'completed', content: text('The subagent is working in the background'), rawOutput: { metadata: { sessionID: 's', status: 'running' } } }));
    expect(chat.children).toMatchObject([{ agent: 'opencode', name: 'general', assignment: 'River story', status: 'running' }]);
    expect(chat.children[0].output).toBeUndefined();
    chat.endTurn();
    expect(chat.children[0]).toMatchObject({ status: 'exited', exit: { detail: expect.stringContaining('did not report') } });
  });

  // Updates from a live run of Antigravity, whose call always returns at launch.
  it('does not take an Antigravity launch for a finished subagent', () => {
    const chat = acp('antigravity');
    const rawInput = { Prompt: 'Write a story', Role: 'Story Writer', TypeName: 'self' };
    chat.send(call({ name: 'invoke_subagent', title: 'Run invoke_subagent', status: 'in_progress', rawInput }));
    chat.send(update({ name: 'invoke_subagent', status: 'completed', rawInput }));
    expect(chat.children).toMatchObject([{ name: 'Story Writer', assignment: 'Write a story', status: 'running' }]);
  });

  // Updates from live runs of Copilot.
  it("reads Copilot's subagents and keeps their text off the parent chat", () => {
    const meta = (agentId: string) => ({ _meta: { 'github.com/copilot': { agentId } } });
    const rawInput = { description: 'Get one word', prompt: 'Reply pong', agent_type: 'explore', name: 'ponger', mode: 'sync' };
    const chat = acp('copilot');
    chat.send(call({ title: 'Get one word', rawInput }));
    expect(chat.send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'po' }, ...meta('k1') })).toBe(true);
    expect(chat.send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Mine' } })).toBe(false);
    chat.send(update({ status: 'completed', content: text('pong') }));
    expect(chat.children).toMatchObject([{ name: 'ponger', assignment: 'Get one word', status: 'completed', output: 'pong' }]);

    chat.send(call({ toolCallId: 'c2', title: 'River', rawInput: { ...rawInput, name: 'river', mode: 'background' } }));
    chat.send(update({ toolCallId: 'c2', status: 'completed', content: text('Agent started in background with agent_id: k2. You will be notified.') }));
    expect(chat.children[1].status).toBe('running');
    chat.send({ ...call({ toolCallId: 'c3', title: 'wc -w', rawInput: { command: 'wc -w', description: 'Count words' } }), ...meta('k2') });
    chat.send(update({ toolCallId: 'c4', status: 'completed', content: text('Agent is idle (waiting for messages). agent_id: k2, agent_type: explore, status: idle, total_turns: 1\n\n[Turn 0]\nThe river rose.') }));
    expect(chat.children[1]).toMatchObject({ name: 'river', status: 'completed', output: 'The river rose.', log: [{ text: 'Count words' }] });
    expect(chat.children).toHaveLength(2);
  });

  it('records a failed Copilot subagent', () => {
    const chat = acp('copilot');
    chat.send(call({ title: 'x', rawInput: { prompt: 'p', agent_type: 'explore' } }));
    chat.send(update({ status: 'failed', rawOutput: { message: 'Model not supported', code: 'failure' } }));
    expect(chat.children).toMatchObject([{ status: 'failed', output: 'Model not supported' }]);
  });

  // Shapes from each agent's source or docs; these agents were not run.
  it('reads Hermes and Kimi, which send no structured input', () => {
    const hermes = acp('hermes');
    hermes.send(call({ title: 'delegate_task: Check quotas', kind: 'execute', content: text('Delegating task:\nCheck quotas') }));
    hermes.send(update({ status: 'completed', content: text('Delegation results: 1 task') }));
    expect(hermes.children).toMatchObject([{ assignment: 'Check quotas', status: 'completed', output: 'Delegation results: 1 task' }]);

    const kimi = acp('kimi');
    kimi.send(call({ title: 'Agent', status: 'in_progress', content: text('') }));
    kimi.send(update({ title: 'Agent: Check', status: 'in_progress', content: text('{"description":"Check quo') }));
    kimi.send(update({ title: 'Agent: Check quotas', status: 'in_progress', content: text('{"description":"Check quotas","prompt":"p","subagent_type":"coder"}') }));
    kimi.send(update({ status: 'completed', content: text('{"name":"not an input"}') }));
    expect(kimi.children).toMatchObject([{ name: 'coder', assignment: 'Check quotas', status: 'completed' }]);
  });

  it('ignores other tools, replayed history, and cancels what the user stopped', () => {
    const chat = acp('opencode');
    chat.send(call({ name: 'bash', title: 'bash', rawInput: { command: 'ls' } }));
    chat.send(call({ name: 'spacron-mcp_spawn_agent', title: 'spacron-mcp_spawn_agent', rawInput: { prompt: 'x', agent: 'codex' } }));
    chat.send(call({ name: 'subagent', rawInput: { prompt: 'x' } }), false);
    expect(chat.children).toEqual([]);
    chat.send(call({ name: 'subagent', rawInput: { prompt: 'x' } }));
    chat.endTurn(true);
    expect(chat.children).toMatchObject([{ status: 'cancelled' }]);
  });

  it('reaches the chat state through the provider', async () => {
    let notify: (event: { payload: unknown }) => void = () => {};
    let finish: (value: unknown) => void = () => {};
    vi.mocked(listen).mockImplementation(async (name, handler) => {
      if (String(name).includes('notification')) notify = handler as typeof notify;
      return () => {};
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'acp_start') return { id: 4 };
      if (command !== 'acp_request' || !args || !('method' in args)) return undefined;
      if (args.method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } };
      if (args.method === 'session/new') return { result: { sessionId: 'S' } };
      if (args.method === 'session/prompt') return new Promise((resolve) => { finish = resolve; });
      return { result: {} };
    });
    const provider = createAcpProvider('copilot');
    await provider.start(302, '/repo', {});
    expect(provider.get(302)).toMatchObject({ status: 'ready' });
    await provider.send(302, 'go');
    const send = (value: unknown) => notify({ payload: { method: 'session/update', params: { sessionId: 'S', update: value } } });
    send(call({ title: 'One word', rawInput: { prompt: 'p', agent_type: 'explore', description: 'One word' } }));
    send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'child text' }, _meta: { 'github.com/copilot': { agentId: 'k' } } });
    expect(provider.subagents!(302)).toMatchObject([{ status: 'running', output: 'child text' }]);
    expect(provider.get(302)!.items.some((item) => item.kind === 'assistant')).toBe(false);
    finish({ result: { stopReason: 'end_turn' } });
    await vi.waitFor(() => expect(provider.get(302)!.status).toBe('ready'));
    expect(provider.subagents!(302)[0].status).toBe('exited');
    await provider.close(302);
  });
});
