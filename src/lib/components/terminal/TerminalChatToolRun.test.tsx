// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ToolRun } from './TerminalChatToolRun';

afterEach(cleanup);

it('shows only the activity summary until a compact tool run is opened', () => {
  render(<ToolRun live compact context={null} items={[{
    id: 'read',
    kind: 'tool',
    text: '',
    toolName: 'read',
    toolStatus: 'running',
    toolInput: JSON.stringify({ path: 'project-brief.md' }),
    toolOutput: 'Long tool output',
  }]} />);

  const summary = screen.getByRole('button', { name: 'Reading 1 file' });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByText('Long tool output')).toBeNull();

  fireEvent.click(summary);
  const [, tool] = screen.getAllByRole('button');
  fireEvent.click(tool);
  expect(screen.getByText('Long tool output')).toBeTruthy();
});

it('keeps the newest line of a live run at one height between tools', () => {
  const edit = (toolStatus: 'running' | 'done') => ({
    id: 'edit',
    kind: 'tool' as const,
    text: '',
    toolName: 'Edit',
    toolStatus,
    toolInput: 'a.ts',
    toolData: { file_path: 'C:/x/a.ts', old_string: 'before', new_string: 'after' },
  });
  const { container, rerender } = render(<ToolRun live context={null} items={[edit('running')]} />);
  const lines = () => container.querySelectorAll('.tcr-run-current .tcr-line:not(.open)').length;
  expect(lines()).toBe(1);

  rerender(<ToolRun live context={null} items={[edit('done')]} />);
  expect(lines()).toBe(1);

  rerender(<ToolRun live={false} context={null} items={[edit('done')]} />);
  expect(lines()).toBe(0);
});
