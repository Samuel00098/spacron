// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { BackgroundTasks } from './BackgroundTasks';

describe('BackgroundTasks', () => {
  it('renders a terminal View button in front of each background task and calls onViewInTerminal', () => {
    const onViewInTerminal = vi.fn();
    const tasks = [
      { id: 'b1', description: 'Run dev server', outputFile: '/tmp/b1.output' },
      { id: 'b2', description: 'Watch unit tests', outputFile: '/tmp/b2.output' },
    ];

    const { getAllByRole, container } = render(
      <BackgroundTasks tasks={tasks} onViewInTerminal={onViewInTerminal} />,
    );

    const buttons = getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('aria-label')).toBe('View Run dev server in terminal');

    // Verify the button sits in front of the task description inside each row.
    const rows = container.querySelectorAll('.tcr-background-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].firstElementChild).toBe(buttons[0]);
    expect(rows[0].lastElementChild?.textContent).toBe('Run dev server');

    fireEvent.click(buttons[1]);
    expect(onViewInTerminal).toHaveBeenCalledWith(tasks[1]);
  });

  it('renders nothing when there are no background tasks', () => {
    const { container } = render(<BackgroundTasks tasks={[]} onViewInTerminal={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
