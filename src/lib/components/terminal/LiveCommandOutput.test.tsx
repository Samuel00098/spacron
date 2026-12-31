// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const backendInvoke = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/backend', () => ({ backendInvoke }));

import { ToolLineRow } from './TerminalChatToolRun';

afterEach(cleanup);

const command = {
  id: 'toolu_1', kind: 'tool' as const, text: '', toolName: 'Bash', toolInput: 'npm test',
  liveTask: { conversationId: 'conv-1', taskId: 'b1' },
};

it('reads a running command only once its row is open, then shows how it ended', async () => {
  backendInvoke.mockImplementation(async (name: string) => (name === 'claude_task_output_path' ? '/tmp/claude/x/b1.output' : 'test 1 passed\n'));
  const { rerender } = render(<ToolLineRow live context={null} item={{ ...command, toolStatus: 'running' }} />);
  expect(backendInvoke).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(screen.getByText(/test 1 passed/)).toBeTruthy());
  expect(backendInvoke).toHaveBeenCalledWith('claude_task_output_path', { conversationId: 'conv-1', taskId: 'b1' });

  rerender(<ToolLineRow live context={null} item={{ ...command, toolStatus: 'error', toolOutput: 'all done', durationMs: 185_000, exitCode: 3 }} />);
  expect(screen.getByText('3m 5s')).toBeTruthy();
  expect(screen.getByText('Failed · exit 3')).toBeTruthy();
});

it('follows output the agent streams itself', () => {
  render(<ToolLineRow live context={null} item={{ ...command, liveTask: undefined, toolName: 'shell', toolStatus: 'running', toolOutput: 'codex line' }} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('codex line').className).toBe('tcr-background-output');
});
