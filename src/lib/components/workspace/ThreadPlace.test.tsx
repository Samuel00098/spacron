// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import ThreadPlace from './ThreadPlace';

const openBlankProjectThread = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/stores/defaultChat', () => ({ openBlankProjectThread }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ThreadPlace', () => {
  it('starts a new thread in the project when its name is clicked', () => {
    const view = render(<ThreadPlace name="spacron" projectId="p1" />);
    expect(view.container.textContent).toBe('spacron/');
    fireEvent.click(view.getByRole('button', { name: 'New thread in spacron' }));
    expect(openBlankProjectThread).toHaveBeenCalledWith('p1');
  });

  it('is plain text for a chat without a project', () => {
    const view = render(<ThreadPlace name="No Project" projectId={null} />);
    expect(view.container.textContent).toBe('No Project/');
    expect(view.queryByRole('button')).toBeNull();
  });
});
