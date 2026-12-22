// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import ProjectsScopePopover from './ProjectsScopePopover';

describe('ProjectsScopePopover', () => {
  it('renders No Project row with inline action and opens structured project options tray', () => {
    const onSelectScope = vi.fn();
    const onOpenProjectWorkspace = vi.fn();
    const onClose = vi.fn();

    render(
      <ProjectsScopePopover
        open
        position={{ left: 20, top: 60 }}
        anchorRef={createRef<HTMLButtonElement>()}
        projects={[
          {
            workspaceId: 'ws-1',
            projectId: 'proj-1',
            name: 'gridfall',
            path: '/work/gridfall',
            icon: null,
            isActive: true,
            isPinned: false,
            chatCount: 2,
          },
        ]}
        hiddenProjects={[]}
        noProjectChatCount={1}
        selectedScopes={[]}
        groupByProject={false}
        onClose={onClose}
        onSelectScope={onSelectScope}
        onToggleGroupByProject={vi.fn()}
        onNewProjectChat={vi.fn()}
        onNewNoProjectChat={vi.fn()}
        onOpenProjectWorkspace={onOpenProjectWorkspace}
        onTogglePinProject={vi.fn()}
        onRenameProject={vi.fn()}
        onCreateWorktree={vi.fn()}
        onCopyPath={vi.fn()}
        onHideProject={vi.fn()}
        onUnhideProject={vi.fn()}
        onUnhideAllProjects={vi.fn()}
        onRemoveProject={vi.fn()}
        onChooseSource={vi.fn()}
      />,
    );

    // No Project row and its '+' button share the same horizontal `.projects-scope-item-main` container.
    const noProjectBtn = document.querySelector<HTMLButtonElement>('button[aria-label="New No Project chat"]');
    expect(noProjectBtn?.closest('.projects-scope-item-main')?.textContent).toContain('No Project');

    // Opening the options menu renders the structured vertical action tray.
    const optionsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Options for gridfall"]');
    expect(optionsBtn).not.toBeNull();
    fireEvent.click(optionsBtn!);

    const tray = document.querySelector('.projects-scope-action-tray');
    expect(tray).not.toBeNull();
    const openWs = Array.from(tray!.querySelectorAll('button')).find((b) => b.textContent?.includes('Open workspace'));
    expect(openWs).toBeDefined();
    fireEvent.click(openWs!);
    expect(onOpenProjectWorkspace).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });
});
