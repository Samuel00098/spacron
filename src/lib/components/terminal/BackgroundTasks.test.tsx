// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';

const backendInvoke = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/backend', () => ({ backendInvoke }));

import { BackgroundTasks } from './BackgroundTasks';

describe('BackgroundTasks', () => {
  it('shows a live output panel when View is clicked and offers the terminal tab from it', async () => {
    backendInvoke.mockResolvedValue('server listening on 3000\n');
    const onViewInTerminal = vi.fn();
    const tasks = [
      { id: 'b1', description: 'Run dev server', outputFile: '/tmp/claude/x/b1.output' },
      { id: 'b2', description: 'Watch unit tests' },
    ];

    const { getAllByRole, getByText, container } = render(
      <BackgroundTasks
        tasks={tasks}
        onViewInTerminal={onViewInTerminal}
        outputFor={(task) => (task.id === 'b2' ? 'PASS 12 tests' : undefined)}
      />,
    );

    const buttons = getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(container.querySelector('.tcr-background-output')).toBeNull();

    fireEvent.click(buttons[0]);
    await waitFor(() => expect(getByText(/server listening on 3000/)).toBeTruthy());
    expect(backendInvoke).toHaveBeenCalledWith('fs_tail_task_output', { path: '/tmp/claude/x/b1.output' });

    fireEvent.click(getAllByRole('button')[1]);
    expect(onViewInTerminal).toHaveBeenCalledWith(tasks[0]);

    fireEvent.click(getAllByRole('button').find((b) => b.textContent === 'View')!);
    expect(getByText('PASS 12 tests')).toBeTruthy();
  });

  it('renders nothing when there are no background tasks', () => {
    const { container } = render(<BackgroundTasks tasks={[]} onViewInTerminal={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
