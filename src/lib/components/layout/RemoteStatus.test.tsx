// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => {
  function makeStore<T>(initial: T) {
    let val = initial;
    const subs = new Set<(v: T) => void>();
    return {
      subscribe(fn: (v: T) => void) {
        fn(val);
        subs.add(fn);
        return () => {
          subs.delete(fn);
        };
      },
      set(next: T) {
        val = next;
        for (const fn of subs) fn(val);
      },
    };
  }
  return {
    activeConnection: makeStore<{ id: string; name: string; url: string; token: string } | null>(null),
    connectionStatus: makeStore<'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error'>('disconnected'),
    openSettings: vi.fn(),
  };
});

vi.mock('$lib/stores/remoteWorkspace', () => ({
  activeConnection: mocks.activeConnection,
  connectionStatus: mocks.connectionStatus,
}));
vi.mock('$lib/stores/layout', () => ({
  openSettings: mocks.openSettings,
}));

import RemoteStatus from './RemoteStatus';

describe('RemoteStatus title-bar indicator', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mocks.activeConnection.set(null);
    mocks.connectionStatus.set('disconnected');
    mocks.openSettings.mockReset();
  });

  it('stays hidden in Local mode', () => {
    const { container } = render(<RemoteStatus />);
    expect(container.firstChild).toBeNull();
  });

  it('shows a clickable remote pill when connected and opens Environments & access settings', () => {
    render(<RemoteStatus />);

    act(() => {
      mocks.activeConnection.set({
        id: 'conn-1',
        name: 'my-vps',
        url: 'ws://100.64.10.2:9000/pty',
        token: 'secret',
      });
      mocks.connectionStatus.set('connected');
    });

    const btn = screen.getByRole('button', { name: /my-vps/i });
    expect(btn.textContent).toContain('my-vps');

    fireEvent.click(btn);
    expect(mocks.openSettings).toHaveBeenCalledWith('environments');
  });
});
