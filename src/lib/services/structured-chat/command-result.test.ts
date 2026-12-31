import { expect, it } from 'vitest';
import { chatItemForAcpUpdate } from './acp-session';
import { createCommandTimer } from './command-result';
import { chatItemForPi } from './pi-session';

const update = (fields: Record<string, unknown>) => chatItemForAcpUpdate('acp', { params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', ...fields } } })!;
const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

// Trimmed from what each CLI sent for one command that exits with 3, 2026-12-31.
it.each([
  ['grok', { content: text('line 8\n'), rawOutput: { type: 'Bash', exit_code: 3 } }],
  ['opencode', { content: text('line 8\n'), rawOutput: { metadata: { status: 'completed', exit: 3 } } }],
  ['copilot', { content: text('line 8\n'), rawOutput: { contents: [{ type: 'shell_exit', shellId: '0', exitCode: 3 }] } }],
  ['antigravity', { rawOutput: { output: 'Command exited with code 3.\n\nCommand output:\nline 8\n' } }],
])('marks a %s command that exited badly as failed', (_agent, fields) => {
  const item = update({ status: 'completed', ...fields });
  expect(item).toMatchObject({ toolStatus: 'error', exitCode: 3 });
  expect(item.toolOutput).toContain('line 8');
});

it('streams output, ignores the exit code until the end, and keeps what is shown', () => {
  const running = update({ status: 'in_progress', content: text('line 1\n'), rawOutput: { exit_code: 0 } });
  expect(running).toMatchObject({ toolStatus: 'running', toolOutput: 'line 1\n' });
  expect(running).not.toHaveProperty('exitCode');
  expect(update({ status: 'in_progress' })).not.toHaveProperty('toolOutput');
  expect(update({ status: 'completed', content: text('ok'), rawOutput: { exit_code: 0 } })).toMatchObject({ toolStatus: 'done', exitCode: 0 });
});

it("streams Pi's partial results and reads its exit code", () => {
  const content = (value: string) => ({ content: [{ type: 'text', text: value }] });
  expect(chatItemForPi({ type: 'tool_execution_update', toolCallId: 'p1', toolName: 'bash', partialResult: content('line 1') })).toMatchObject({ toolStatus: 'running', toolOutput: 'line 1' });
  expect(chatItemForPi({ type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', isError: true, result: content('line 1\n\nCommand exited with code 3') })).toMatchObject({ toolStatus: 'error', exitCode: 3 });
});

it('times a command without the wait for approval, and skips replayed history', () => {
  let now = 0;
  const timer = createCommandTimer(() => now);
  timer.start(1, 'a');
  now = 60_000; timer.restart(1, 'a');
  now = 68_000; timer.start(1, 'a');
  expect(timer.finish(1, 'a')).toBe(8_000);
  timer.start(1, 'b');
  expect(timer.finish(1, 'b')).toBeUndefined();
});
