import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('$lib/stores/agentAccounts', () => ({ accountEnvFor: vi.fn(async () => ({})) }));
vi.mock('./visuals', () => ({ prepareStructuredVisuals: vi.fn(async () => ({})) }));

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { accessPolicy, chatItemFor, codexProvider, patchText } from './codex-session';
import { latestTodos } from '$lib/services/terminal-chat-rich';

it('starts the thread and first turn with the chosen model even if the catalog omits it', async () => {
  vi.mocked(listen).mockResolvedValue(() => {});
  const responses: Record<string, unknown> = {
    'model/list': { data: [{ id: 'gpt-default', isDefault: true }] },
    'thread/start': { thread: { id: 'thread-1' } },
    'turn/start': { turn: { id: 'turn-1' } },
  };
  const requests: Array<{ method: string; params: unknown }> = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'codex_app_server_launch') return { command: 'codex', args: [], env: {} };
    if (command === 'acp_start') return { id: 1 };
    if (command === 'acp_request' && args && 'method' in args && typeof args.method === 'string') {
      requests.push({ method: args.method, params: 'params' in args ? args.params : undefined });
      return { result: responses[args.method] ?? {} };
    }
  });

  const model = 'gpt-6.2-astra';
  await codexProvider.start(123, '/repo', { model, effort: 'high' });
  expect(codexProvider.get(123)).toMatchObject({ status: 'ready', model, effort: 'high' });
  await codexProvider.send(123, 'Review this change');
  expect(requests).toEqual(expect.arrayContaining([
    { method: 'thread/start', params: expect.objectContaining({ model }) },
    { method: 'turn/start', params: expect.objectContaining({ model, effort: 'high' }) },
  ]));
  await codexProvider.close(123);
});

// Event order from a live run of codex-cli 0.172.0.
it('keeps a command that outlives its turn listed until Codex reports it finished', async () => {
  let notify: (event: { payload: unknown }) => void = () => {};
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    if (String(name).includes('notification')) notify = handler as typeof notify;
    return () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'codex_app_server_launch') return { command: 'codex', args: [], env: {} };
    if (command === 'acp_start') return { id: 2 };
    if (command === 'acp_request') return { result: args && 'method' in args && args.method === 'thread/start' ? { thread: { id: 't' } } : {} };
  });
  await codexProvider.start(124, '/repo', {});
  const send = (method: string, params: unknown) => notify({ payload: { method, params } });
  const command = { type: 'commandExecution', id: 'c1', command: 'npm run dev', source: 'unifiedExecStartup', status: 'inProgress' };

  send('turn/started', { turn: { id: 'turn-1' } });
  send('item/started', { item: command });
  send('turn/completed', { turn: { status: 'completed' } });
  expect(codexProvider.get(124)).toMatchObject({ status: 'ready', backgroundTasks: [{ id: 'c1', description: 'npm run dev' }] });

  send('item/completed', { item: { ...command, status: 'completed', exitCode: 0 } });
  expect(codexProvider.get(124)?.backgroundTasks).toEqual([]);

  const update = { type: 'agentMessage', id: 'progress-1', phase: 'commentary', text: '' };
  send('item/started', { item: update });
  send('item/agentMessage/delta', { itemId: update.id, delta: 'I’m here.' });
  expect(codexProvider.get(124)?.items.find((item) => item.id === update.id)).toMatchObject({ kind: 'progress', text: 'I’m here.' });
  send('item/completed', { item: { ...update, phase: undefined } });
  send('item/agentMessage/delta', { itemId: 'final-1', delta: 'Hello!' });
  send('item/completed', { item: { type: 'agentMessage', id: 'final-1', phase: 'final_answer', text: 'Hello!' } });
  expect(codexProvider.get(124)?.items.filter((item) => item.kind === 'assistant')).toMatchObject([{ id: 'final-1', text: 'Hello!' }]);
  await codexProvider.close(124);
});

it('captures Codex plans from both turn/plan/updated and codex/event/plan_update with camelCase inProgress status', async () => {
  let notify: (event: { payload: unknown }) => void = () => {};
  vi.mocked(listen).mockImplementation(async (name, handler) => {
    if (String(name).includes('notification')) notify = handler as typeof notify;
    return () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'codex_app_server_launch') return { command: 'codex', args: [], env: {} };
    if (command === 'acp_start') return { id: 3 };
    if (command === 'acp_request') return { result: args && 'method' in args && args.method === 'thread/start' ? { thread: { id: 't-plan' } } : {} };
  });
  await codexProvider.start(125, '/repo', {});
  const send = (method: string, params: unknown) => notify({ payload: { method, params } });

  send('turn/started', { turn: { id: 'turn-1' } });
  send('turn/plan/updated', {
    turnId: 'turn-1',
    plan: [
      { step: 'Inspect files', status: 'completed' },
      { step: 'Apply fix', status: 'inProgress' },
      { step: 'Run tests', status: 'pending' },
    ],
  });
  expect(latestTodos(codexProvider.get(125)?.items ?? [])).toEqual([
    { text: 'Inspect files', status: 'completed' },
    { text: 'Apply fix', status: 'in_progress' },
    { text: 'Run tests', status: 'pending' },
  ]);

  send('codex/event/plan_update', {
    msg: {
      plan: [
        { step: 'Inspect files', status: 'completed' },
        { step: 'Apply fix', status: 'completed' },
        { step: 'Run tests', status: 'in_progress' },
      ],
    },
  });
  expect(latestTodos(codexProvider.get(125)?.items ?? [])).toEqual([
    { text: 'Inspect files', status: 'completed' },
    { text: 'Apply fix', status: 'completed' },
    { text: 'Run tests', status: 'in_progress' },
  ]);
  await codexProvider.close(125);
});

// Item shapes from `codex app-server generate-ts` (0.171) and a live run.
describe('Codex thread items in the chat', () => {
  it('shows messages, reasoning and failed turns', () => {
    expect(chatItemFor({
      type: 'userMessage', id: 'u1', clientId: null,
      content: [{ type: 'text', text: 'reply with the single word pong', text_elements: [] }],
    })).toEqual({ id: 'u1', kind: 'user', text: 'reply with the single word pong' });
    expect(chatItemFor({
      type: 'userMessage', id: 'u2',
      content: [{ type: 'text', text: 'look' }, { type: 'localImage', path: '/tmp/screenshot.png' }],
    })).toEqual({ id: 'u2', kind: 'user', text: 'look', images: ['/tmp/screenshot.png'] });
    expect(chatItemFor({ type: 'agentMessage', id: 'a1', text: 'pong', phase: null })).toEqual({ id: 'a1', kind: 'assistant', text: 'pong' });
    expect(chatItemFor({ type: 'reasoning', id: 'r1', summary: ['Thinking', 'More'], content: [] })?.text).toBe('Thinking\n\nMore');
    expect(chatItemFor({ type: 'hookPrompt', id: 'h1', fragments: [] })).toBeNull();
  });

  it('shows a command as a run the tool rows understand', () => {
    const item = chatItemFor({ type: 'commandExecution', id: 'c1', command: 'rg TODO src', status: 'completed', exitCode: 0, aggregatedOutput: 'a.ts:1' })!;
    expect(item.toolStatus).toBe('done');
    expect(item.toolName).toBe('shell');
    const failed = chatItemFor({ type: 'commandExecution', id: 'c2', command: 'npm test', status: 'completed', exitCode: 1 })!;
    expect(failed.toolStatus).toBe('error');
    expect(chatItemFor({ type: 'commandExecution', id: 'c3', command: 'npm test', status: 'inProgress' })!.toolStatus).toBe('running');
  });

  it('shows a file change with its diff', () => {
    const changes = [
      { path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n' },
      { path: 'src/b.ts', kind: { type: 'add' }, diff: 'one\ntwo\n' },
    ];
    expect(patchText(changes)).toContain('*** Update File: src/a.ts');
    const item = chatItemFor({ type: 'fileChange', id: 'f1', changes, status: 'completed' })!;
    expect(item.toolInput).toContain('*** Update File: src/a.ts');
    expect(item.toolInput).toContain('*** Add File: src/b.ts');
  });

  it('runs each access level under the matching approval policy and sandbox', () => {
    expect(accessPolicy('ask', 'C:\\w')).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['C:\\w'] } });
    expect(accessPolicy('auto', 'C:\\w')).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'workspaceWrite' } });
    expect(accessPolicy('full-access', 'C:\\w')).toEqual({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } });
    // Outside a project, asking also covers writes in the chat's own folder.
    expect(accessPolicy('ask', 'C:\\w', true)).toEqual({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } });
    // A side chat answering a question reads only, whatever its access.
    expect(accessPolicy('full-access', 'C:\\w', false, true)).toEqual({ approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } });
    expect(accessPolicy('auto', 'C:\\w', true)).toMatchObject({ sandboxPolicy: { type: 'workspaceWrite' } });
  });
});

describe('rewinding a Codex chat', () => {
  const user = (id: string) => ({ type: 'userMessage', id, content: [] });
  async function start(pane: number) {
    const requests: Array<{ method: string; params: any }> = [];
    const responses: Record<string, unknown> = {
      'model/list': { data: [{ id: 'gpt-default', isDefault: true }] },
      'thread/start': { thread: { id: 'thread-1' } },
      'turn/start': { turn: { id: 'turn-9' } },
      'thread/read': { thread: { turns: [{ id: 't1', items: [user('u1')] }, { id: 't2', items: [user('u2'), user('steered')] }] } },
      'thread/fork': { thread: { id: 'thread-2' } },
    };
    vi.mocked(listen).mockResolvedValue(() => {});
    vi.mocked(invoke).mockImplementation(async (command, args: any) => {
      if (command === 'codex_app_server_launch') return { command: 'codex', args: [], env: {} };
      if (command === 'acp_start') return { id: 1 };
      if (command === 'acp_request') {
        requests.push({ method: args.method, params: args.params });
        return { result: responses[args.method] ?? {} };
      }
    });
    await codexProvider.start(pane, '/repo');
    return requests;
  }

  it('forks from before the prompt, and sends the edit there with its image', async () => {
    const requests = await start(201);
    expect(await codexProvider.rewind!(201, { turnId: 'u2' })).toBe(true);
    expect(requests.at(-1)).toMatchObject({ method: 'thread/fork', params: { threadId: 'thread-1', beforeTurnId: 't2' } });
    await codexProvider.send(201, 'Edited', ['data:image/png;base64,AA', 'C:/shot.png']);
    const turn = requests.find((request) => request.method === 'turn/start')!;
    expect(turn.params.threadId).toBe('thread-2');
    expect(turn.params.input.slice(1)).toEqual([
      { type: 'image', url: 'data:image/png;base64,AA' },
      { type: 'localImage', path: 'C:/shot.png' },
    ]);
  });

  it.each(['u1', 'steered', 'unknown'])('leaves the thread alone for %s, which needs a restart', async (turnId) => {
    const requests = await start(202);
    expect(await codexProvider.rewind!(202, { turnId })).toBe(false);
    expect(requests.some((request) => request.method === 'thread/fork')).toBe(false);
    expect(codexProvider.get(202)?.threadId).toBe('thread-1');
    await codexProvider.close(202);
  });

  it('forks through the last message of a turn, leaving this chat on its own thread', async () => {
    const requests = await start(203);
    expect(await codexProvider.forkThrough!(203, 'u1')).toBe('thread-2');
    expect(requests.at(-1)).toMatchObject({ method: 'thread/fork', params: { threadId: 'thread-1', beforeTurnId: 't2' } });
    expect(codexProvider.get(203)?.threadId).toBe('thread-1');
    requests.length = 0;
    // Mid-turn, the newest turn, and unknown messages have no cut to make.
    for (const id of ['u2', 'steered', 'unknown']) expect(await codexProvider.forkThrough!(203, id)).toBeNull();
    expect(requests.some((request) => request.method === 'thread/fork')).toBe(false);
    await codexProvider.close(203);
  });
});
