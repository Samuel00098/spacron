// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import TasksTabHeader from './TasksTabHeader';

describe('TasksTabHeader project selector', () => {
  it('renders project selector and fires onProjectChange when another project is chosen', () => {
    const onProjectChange = vi.fn();
    const { getByRole, getByText } = render(
      <TasksTabHeader
        activeTab="board"
        onTabChange={vi.fn()}
        projects={[
          { id: 'proj-a', name: 'Alpha' },
          { id: 'proj-b', name: 'Beta' },
        ]}
        selectedProjectId="proj-a"
        onProjectChange={onProjectChange}
        issuesCount={2}
        issueProvider="repo"
        onIssueProviderChange={vi.fn()}
        prsCount={1}
        repoInfo={null}
        onRefresh={vi.fn()}
        onOpenNewIssue={vi.fn()}
        onOpenNewPR={vi.fn()}
      />,
    );

    const trigger = getByRole('button', { name: 'Project for tasks' });
    expect(trigger.textContent).toContain('Alpha');
    fireEvent.click(trigger);
    fireEvent.click(getByText('Beta'));
    expect(onProjectChange).toHaveBeenCalledWith('proj-b');
  });
});
