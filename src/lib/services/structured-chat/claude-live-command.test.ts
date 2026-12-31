import { expect, it, vi } from 'vitest';

vi.mock('$lib/services/acp-transport', () => ({ openAgentSession: vi.fn(), stderrTail: vi.fn(), withTimeout: vi.fn() }));

import { chatItemsForClaude, claudeCommandUpdate } from './claude-session';

// Frames recorded from Claude Code 2.1.358.
const base = { type: 'system', task_id: 'b0mypn1mo', tool_use_id: 'toolu_1', session_id: 'conv-1' };

it('links a running command to its output, then reports its time', () => {
  expect(claudeCommandUpdate({ ...base, subtype: 'task_started', task_type: 'local_bash', is_backgrounded: false }))
    .toEqual({ id: 'toolu_1', patch: { liveTask: { conversationId: 'conv-1', taskId: 'b0mypn1mo' } } });
  expect(claudeCommandUpdate({ ...base, subtype: 'task_notification', status: 'failed', output_file: '', duration_ms: 8367 }))
    .toEqual({ id: 'toolu_1', patch: { durationMs: 8367 } });
  expect(claudeCommandUpdate({ ...base, subtype: 'task_started', task_type: 'local_agent' })).toBeNull();
});

it('reads the exit code of a failed command only', () => {
  const result = (content: string, is_error: boolean) => chatItemsForClaude({
    type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content, is_error }] },
  })[0];
  expect(result('Exit code 3\nline 1', true)).toMatchObject({ toolStatus: 'error', exitCode: 3 });
  expect(result('Exit code 3', false).exitCode).toBeUndefined();
});
