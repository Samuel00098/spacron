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
