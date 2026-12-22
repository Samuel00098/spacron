// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import WorkspaceToolsPopover from './WorkspaceToolsPopover';

describe('WorkspaceToolsPopover', () => {
  it('lists Tasks, Sketch, and Library, marks active tools, and invokes tool onClick', () => {
    const onClose = vi.fn();
    const onTasks = vi.fn();
    const onSketch = vi.fn();
    const onLibrary = vi.fn();

    const anchorRef = createRef<HTMLButtonElement>();
    const { rerender } = render(
      <>
        <button ref={anchorRef} type="button">Tools</button>
        <WorkspaceToolsPopover
          open={false}
          anchorRef={anchorRef}
          onClose={onClose}
          tools={[]}
        />
      </>,
    );

    vi.spyOn(anchorRef.current!, 'getBoundingClientRect').mockReturnValue({
      x: 200,
      y: 48,
      left: 200,
      top: 48,
      right: 228,
      bottom: 76,
      width: 28,
      height: 28,
      toJSON: () => ({}),
    });

    rerender(
      <>
        <button ref={anchorRef} type="button">Tools</button>
        <WorkspaceToolsPopover
          open
          anchorRef={anchorRef}
          onClose={onClose}
          tools={[
            { id: 'tasks', title: 'Tasks (Ctrl+Shift+T)', icon: <span />, active: true, onClick: onTasks },
            { id: 'sketch', title: 'Sketch', icon: <span />, active: false, onClick: onSketch },
            { id: 'library', title: 'Library', icon: <span />, active: false, onClick: onLibrary },
          ]}
        />
      </>,
    );

    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.workspace-tools-item'));
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Tasks');
    expect(items[0].getAttribute('aria-checked')).toBe('true');
    expect(items[1].textContent).toContain('Sketch');
    expect(items[2].textContent).toContain('Library');

    fireEvent.click(items[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSketch).toHaveBeenCalledTimes(1);
  });
});
