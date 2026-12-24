// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
    remoteConnections: makeStore<
      { id: string; name: string; url: string; token: string; reconnectOnStartup?: boolean }[]
    >([]),
    activeConnection: makeStore<{ id: string; name: string; url: string; token: string } | null>(null),
    connectionStatus: makeStore<'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error'>('disconnected'),
    invoke: vi.fn(),
    addRemoteConnection: vi.fn(),
    connectRemote: vi.fn(),
    disconnectRemote: vi.fn(),
    removeRemoteConnection: vi.fn(),
    setReconnectOnStartup: vi.fn(),
    updateRemoteConnection: vi.fn(),
    getRemoteToken: vi.fn(async () => 'tok-123'),
    listServerDevices: vi.fn(async () => []),
    createServerDevice: vi.fn(async () => null),
    revokeServerDevice: vi.fn(async () => {}),
    activeServerPhoneUrl: vi.fn(() => null),
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('$lib/platform/bridge', () => ({ isElectronRuntime: () => true }));
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(async () => 'data:image/png;base64,FAKEQR') },
}));
vi.mock('$lib/stores/remoteWorkspace', () => ({
  remoteConnections: mocks.remoteConnections,
  activeConnection: mocks.activeConnection,
  connectionStatus: mocks.connectionStatus,
  connectRemote: mocks.connectRemote,
  disconnectRemote: mocks.disconnectRemote,
  addRemoteConnection: mocks.addRemoteConnection,
  updateRemoteConnection: mocks.updateRemoteConnection,
  removeRemoteConnection: mocks.removeRemoteConnection,
  setReconnectOnStartup: mocks.setReconnectOnStartup,
  getRemoteToken: mocks.getRemoteToken,
  hostLabel: (url: string) => {
    try {
      const u = new URL(url);
      return u.port ? `${u.hostname}:${u.port}` : u.hostname;
    } catch {
      return url;
    }
  },
}));
vi.mock('$lib/services/phone-server-link', () => ({
  activeServerPhoneUrl: mocks.activeServerPhoneUrl,
  createServerDevice: mocks.createServerDevice,
  listServerDevices: mocks.listServerDevices,
  revokeServerDevice: mocks.revokeServerDevice,
}));
vi.mock('$lib/components/layout/RemoteFolderPicker', () => ({ default: () => null }));
vi.mock('$lib/components/layout/RemoteSetupWizard', () => ({ default: () => null }));

import ConnectionsSettings from './ConnectionsSettings';
import { localMachine } from '$lib/services/remote-machines';

describe('ConnectionsSettings', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    localMachine.set(null);
    mocks.remoteConnections.set([
      { id: 'r1', name: 'dev-box', url: 'ws://100.80.1.5:9000/pty', token: 't1' },
    ]);
    mocks.activeConnection.set(null);
    mocks.connectionStatus.set('disconnected');
    mocks.invoke.mockReset();
    mocks.addRemoteConnection.mockReset();
    mocks.connectRemote.mockReset();
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'phone_link_status') {
        return {
          enabled: true,
          listening: true,
          port: 47821,
          hosts: ['100.80.1.2', '192.168.1.20'],
          fingerprint: 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55',
          error: null,
          devices: [
            {
              id: 'dev-1',
              name: 'iPhone 16',
              createdAt: 1700000000000,
              lastSeen: 1700000005000,
              connected: true,
              pushRegistered: true,
              alerts: {
                finished: true,
                needs_input: true,
                failed: true,
                quietHours: { enabled: false, start: '22:00', end: '07:00' },
              },
            },
          ],
        };
      }
      if (cmd === 'phone_link_pair') {
        return { v: 1, hosts: ['100.80.1.2'], port: 47821, fingerprint: 'AA:BB', token: 'tok', deviceId: 'dev-2', name: 'My phone' };
      }
      return null;
    });
  });

  it('renders Environments, Sharing & access, and Authorized devices together with Tailscale badges', async () => {
    render(<ConnectionsSettings />);

    expect(screen.getByText('Environments')).toBeTruthy();
    expect(screen.getByText('This computer')).toBeTruthy();
    expect(screen.getByText('dev-box')).toBeTruthy();
    expect(screen.getByText('Sharing & access')).toBeTruthy();
    expect(screen.getByText('Authorized devices')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getAllByText(/Tailscale · 100\.80\.1\.2/i).length).toBeGreaterThan(0);
    });
    expect(screen.getByText('iPhone 16')).toBeTruthy();
    expect(screen.getByText('1 device')).toBeTruthy();
  });

  it('adds a remote server through the inline form', async () => {
    render(<ConnectionsSettings />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add remote' }));
    // Only one Cancel button should be rendered (inside the form, not duplicated in the header)
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    fireEvent.change(screen.getByPlaceholderText('My VPS'), { target: { value: 'build-node' } });
    fireEvent.change(screen.getByPlaceholderText(/ws:\/\/100\.x\.y\.z:9000\/pty/i), {
      target: { value: 'ws://100.77.0.9:9000/pty' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Paste the token/i), {
      target: { value: 'super-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add remote' }));

    await waitFor(() => {
      expect(mocks.addRemoteConnection).toHaveBeenCalledWith({
        name: 'build-node',
        url: 'ws://100.77.0.9:9000/pty',
        token: 'super-secret',
      });
    });
  });

  it('reveals device alerts on demand and shows pairing QR code', async () => {
    render(<ConnectionsSettings />);

    await waitFor(() => {
      expect(screen.getByText('iPhone 16')).toBeTruthy();
    });

    // Alert rows start collapsed for a clean list
    expect(screen.queryByText('Quiet hours')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Alerts' }));
    expect(screen.getByText('Quiet hours')).toBeTruthy();

    // Generate pairing QR
    fireEvent.click(screen.getByRole('button', { name: 'Show pairing code' }));
    await waitFor(() => {
      expect(screen.getByAltText('Pairing QR code')).toBeTruthy();
    });
  });

  it('keeps Pair a phone visible with a friendly Retry callout on EADDRINUSE', async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'phone_link_status' || cmd === 'phone_link_set_enabled') {
        return {
          enabled: true,
          listening: false,
          port: 47821,
          hosts: ['100.74.45.67'],
          fingerprint: null,
          error: 'listen EADDRINUSE: address already in use 0.0.0.0:47821',
          devices: [],
        };
      }
      return null;
    });

    render(<ConnectionsSettings />);

    await waitFor(() => {
      expect(screen.getByText(/Port 47821 is already in use by another Spacron instance/i)).toBeTruthy();
    });

    const pairBtn = screen.getByRole('button', { name: 'Show pairing code' }) as HTMLButtonElement;
    expect(pairBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('phone_link_set_enabled', { enabled: true });
    });
  });

  it('shows the local computer name in front of This computer and saves an optional server-to-server address', async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'local_machine_info') {
        return { id: 'local-1', name: 'Studio-PC', kind: 'desktop', os: 'windows', version: '1' };
      }
      return null;
    });

    render(<ConnectionsSettings />);

    await waitFor(() => {
      expect(screen.getByText('Studio-PC · This computer')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '+ Add remote' }));
    fireEvent.change(screen.getByPlaceholderText('My VPS'), { target: { value: 'tunneled-box' } });
    fireEvent.change(screen.getByPlaceholderText(/ws:\/\/100\.x\.y\.z:9000\/pty/i), {
      target: { value: 'ws://127.0.0.1:9000/pty' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Paste the token/i), {
      target: { value: 'tok-abc' },
    });
    fireEvent.change(screen.getByPlaceholderText(/only needed if Server URL above is localhost/i), {
      target: { value: 'ws://100.88.1.2:9000/pty' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add remote' }));

    await waitFor(() => {
      expect(mocks.addRemoteConnection).toHaveBeenCalledWith({
        name: 'tunneled-box',
        url: 'ws://127.0.0.1:9000/pty',
        linkUrl: 'ws://100.88.1.2:9000/pty',
        token: 'tok-abc',
      });
    });
  });

  it('toggles the machine map from the Environments header and falls back to the bridge computer name', async () => {
    const prevBridge = (window as { __spacronBridge?: { computerName?: string } }).__spacronBridge;
    (window as { __spacronBridge?: { computerName?: string } }).__spacronBridge = { computerName: 'Workstation.local' };
    mocks.remoteConnections.set([]);
    try {
      render(<ConnectionsSettings />);
      expect(screen.getByText('Workstation · This computer')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /Show map/i }));
      expect(screen.getByText('Machine map')).toBeTruthy();
      expect(screen.getByText(/Add a remote server to get started/i)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /Hide map/i }));
      expect(screen.queryByText('Machine map')).toBeNull();
    } finally {
      (window as { __spacronBridge?: { computerName?: string } }).__spacronBridge = prevBridge;
    }
  });
});
