// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNotificationStore, type Toast } from '$lib/stores/zustand/notification';
import Toasts from './Toasts';

const toast = (id: string): Toast => ({ id, type: 'info', message: id }) as Toast;
const show = (...ids: string[]) => act(() => useNotificationStore.setState({ toasts: ids.map(toast) }));

describe('Toasts', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('removes a dismissed toast even when the store changes during its exit', () => {
    vi.useFakeTimers();
    const { container } = render(<Toasts />);
    show('first');
    show();
    show('second');
    act(() => void vi.advanceTimersByTime(500));
    expect(container.querySelectorAll('.toast')).toHaveLength(1);
    expect(container.textContent).toContain('second');
  });
});
