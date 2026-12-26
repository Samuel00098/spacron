import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_POLL_MS, createAcpBackgroundTracker, type BackgroundReport } from './acp-background-tasks';
import type { StructuredBackgroundTask } from './codex-session';

const NOW = Date.parse('2026-12-26T13:00:00.500Z');
const nothing: BackgroundReport = { running: [], finishedShells: [], endedPids: [] };

function setup(agent: string, open = true) {
  const chat = { tasks: [] as StructuredBackgroundTask[], working: true };
  const check = vi.fn(async (_agent: string, _id: string, _pids: number[]) => nothing);
  const tracker = createAcpBackgroundTracker(agent, {
    tasks: () => chat.tasks,
    setTasks: (_id, tasks) => { chat.tasks = tasks; },
    working: () => chat.working,
    check,
  });
  if (open) tracker.opened(1, 'native', NOW);
  return { chat, check, tracker, poll: () => vi.advanceTimersByTimeAsync(BACKGROUND_POLL_MS) };
}

const call = (extra: object) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', ...extra });
const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe('Grok', () => {
  const started = { sessionUpdate: 'task_backgrounded', tool_call_id: 'c1', task_id: 't1', command: 'npm test', description: 'Run tests', output_file: 'C:\\a b\\call-1.log' };

  it('adds and ends a task from its own messages', () => {
    const { chat, tracker, check } = setup('grok');
    tracker.observe(1, started);
    expect(chat.tasks).toEqual([{ id: 't1', description: 'Run tests', command: 'npm test', outputFile: 'C:\\a b\\call-1.log' }]);
    tracker.observe(1, { sessionUpdate: 'task_completed', task_snapshot: { task_id: 't1', exit_code: 0 } });
    expect(chat.tasks).toEqual([]);
    expect(check).not.toHaveBeenCalled();
  });

  it('keeps only running tasks from the full list', () => {
    const { chat, tracker } = setup('grok');
    tracker.observe(1, started);
    tracker.observe(1, { sessionUpdate: 'background_tasks', tasks: [{ task_id: 't1', status: 'failed' }, { task_id: 't2', status: 'running', command: 'sleep 5' }] });
    expect(chat.tasks.map((task) => task.id)).toEqual(['t2']);
  });

  it('ignores replayed history', () => {
    const { chat, tracker } = setup('grok', false);
    tracker.observe(1, started);
    expect(chat.tasks).toEqual([]);
  });
});

describe('OpenCode', () => {
  const result = 'Command moved to the background (shell ID: sh_28de).\nPID: 38680\nOutput is streaming to: C:\\Users\\A B\\opencode\\shell\\h\\sh_28de.out';

  it('ends a task when its process is gone', async () => {
    const { chat, check, tracker, poll } = setup('opencode');
    tracker.observe(1, { ...call({ status: 'in_progress', rawInput: { command: 'npm run dev', background: true } }) });
    tracker.observe(1, call({ status: 'completed', content: [...text(result), ...text('You will be notified')] }));
    expect(chat.tasks).toEqual([{ id: 'sh_28de', description: 'npm run dev', command: 'npm run dev', outputFile: 'C:\\Users\\A B\\opencode\\shell\\h\\sh_28de.out' }]);
    chat.working = false;
    await poll();
    expect(check).toHaveBeenLastCalledWith('opencode', 'native', [38680]);
    expect(chat.tasks).toHaveLength(1);
    check.mockResolvedValue({ ...nothing, endedPids: [38680] });
    await poll();
    expect(chat.tasks).toEqual([]);
    await poll();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('leaves an ordinary command alone', () => {
    const { chat, tracker } = setup('opencode');
    tracker.observe(1, call({ status: 'completed', content: text('done') }));
    expect(chat.tasks).toEqual([]);
  });
});

describe('Copilot', () => {
  const begin = (tracker: ReturnType<typeof setup>['tracker']) => {
    tracker.observe(1, { sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'pending', rawInput: { command: 'curl x', description: 'Download', mode: 'async' } });
    tracker.observe(1, call({ status: 'completed', content: text('<command started in background with shellId: 21>') }));
  };

  it('ends on its log, but not on an older shell with the same number', async () => {
    const { chat, check, tracker, poll } = setup('copilot');
    begin(tracker);
    expect(chat.tasks).toEqual([{ id: 'c1', description: 'Download', command: 'curl x' }]);
    check.mockResolvedValue({ ...nothing, finishedShells: [{ shellId: '21', at: '2026-12-25T13:00:00Z' }] });
    await poll();
    expect(chat.tasks).toHaveLength(1);
    check.mockResolvedValue({ ...nothing, finishedShells: [{ shellId: '21', at: '2026-12-26T13:00:02Z' }] });
    await poll();
    expect(chat.tasks).toEqual([]);
  });

  it('ends when it reads a finished shell', () => {
    const { chat, tracker } = setup('copilot');
    begin(tracker);
    tracker.observe(1, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed', rawInput: { shellId: '21', delay: 5 }, content: text('ok\n<shellId: 21 completed with exit code 0>') });
    expect(chat.tasks).toEqual([]);
  });
});

describe('Antigravity', () => {
  const running = (startedAt: string) => ({ ...nothing, running: [{ id: 'native/task-4', command: 'npm test', outputFile: 'C:/t/task-4.log', startedAt }] });

  it('follows its log while tasks are left, then stops', async () => {
    const { chat, check, tracker, poll } = setup('antigravity');
    await poll();
    expect(check).not.toHaveBeenCalled();
    check.mockResolvedValue(running('2026-12-26T13:00:00Z'));
    tracker.observe(1, call({ status: 'in_progress' }));
    await poll();
    expect(chat.tasks).toEqual([{ id: 'native/task-4', description: 'npm test', command: 'npm test', outputFile: 'C:/t/task-4.log' }]);
    chat.working = false;
    check.mockResolvedValue(nothing);
    await poll();
    expect(chat.tasks).toEqual([]);
    await poll();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('leaves out a command from before this chat was opened', async () => {
    const { chat, check, tracker, poll } = setup('antigravity');
    check.mockResolvedValue(running('2026-12-26T12:59:00Z'));
    tracker.observe(1, call({}));
    await poll();
    expect(chat.tasks).toEqual([]);
  });

  it('stops asking once the chat is closed', async () => {
    const { check, tracker, poll } = setup('antigravity');
    tracker.observe(1, call({}));
    tracker.forget(1);
    await poll();
    expect(check).not.toHaveBeenCalled();
  });
});

describe('Cursor', () => {
  it('lists only the commands this chat ran', async () => {
    const { chat, check, tracker, poll } = setup('cursor');
    const row = { outputFile: 'C:/p/terminals/7.txt', startedAt: '2026-12-26T13:00:01Z' };
    check.mockResolvedValue({ ...nothing, running: [
      { ...row, id: 'cursor-7', command: 'npm run dev', title: 'Start the app' },
      { ...row, id: 'cursor-8', command: 'from another chat' },
    ] });
    tracker.observe(1, { sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'pending', rawInput: { command: 'npm run dev' } });
    await poll();
    expect(chat.tasks).toEqual([{ id: 'cursor-7', description: 'Start the app', command: 'npm run dev', outputFile: 'C:/p/terminals/7.txt' }]);
    chat.working = false;
    check.mockResolvedValue(nothing);
    await poll();
    expect(chat.tasks).toEqual([]);
  });
});

describe('PID tracking', () => {
  it.each([
    ['kimi', 'task_id: t1\npid: 42\ndescription: Build\nstatus: running\nautomatic_notification: true'],
    ['kimi', 'task_id: t1\npid: 42\ndescription: Build\nstatus: running\ndetached_by_user: true\nautomatic_notification: true'],
    ['hermes', 'terminal result\n- **output:** Background process started\n- **session_id:** t1\n- **pid:** 42'],
    ['hermes', 'terminal result\n- **status:** yielded_to_background\n- **session_id:** t1\n- **pid:** 42'],
  ])('tracks %s until the process exits', async (agent, result) => {
    const { tracker, chat, check, poll } = setup(agent);
    tracker.observe(1, call({ content: text(agent === 'kimi' ? '{"command":"make"}' : '$ make') }));
    tracker.observe(1, call({ status: 'completed', ...(agent === 'kimi' ? { rawOutput: result } : { content: text(result) }) }));
    expect(chat.tasks).toMatchObject([{ id: 't1', command: 'make' }]);
    check.mockResolvedValueOnce({ ...nothing, endedPids: [42] });
    await poll();
    expect(check).toHaveBeenCalledWith(agent, 'native', [42]);
    expect(chat.tasks).toEqual([]);
  });
});

it.each(['completed', 'failed', 'cancelled'])('removes an OMP job when %s', (state) => {
  const { tracker, chat } = setup('omp');
  const output = (state: string) => ({ details: { async: { state, jobId: 'j1', type: 'bash' } } });
  tracker.observe(1, call({ status: 'in_progress', rawOutput: output('running'), content: text('$ make') }));
  expect(chat.tasks).toEqual([]);
  tracker.observe(1, call({ status: 'completed', rawOutput: output('running') }));
  expect(chat.tasks).toMatchObject([{ id: 'j1', command: 'make' }]);
  tracker.observe(1, call({ status: state === 'completed' ? state : 'failed', rawOutput: output(state) }));
  expect(chat.tasks).toEqual([]);
});
