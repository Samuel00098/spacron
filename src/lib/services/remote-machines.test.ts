// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const saved = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
});

import { remoteConnections } from '$lib/stores/remoteWorkspace';
import { describeMachine, machineStatuses, refreshMachines, sameMachineAs, watchMachines } from './remote-machines';

const conn = (id: string, url = `ws://${id}:9000/pty`) => ({ id, name: id.toUpperCase(), url, token: 't' });
const box = { id: 'm1', name: 'build-box', kind: 'cloud', os: 'linux', version: '1.0.0' };

beforeEach(() => {
  invoke.mockReset();
  saved.clear();
  machineStatuses.set({});
  remoteConnections.set([conn('a'), conn('b')]);
});

describe('refreshMachines', () => {
  it('shows one server as soon as it answers while another is still being asked', async () => {
    let answerB!: (v: unknown) => void;
    invoke.mockImplementation((_cmd, { id }) =>
      id === 'a' ? Promise.resolve({ state: 'online', machine: box }) : new Promise((r) => (answerB = r)),
    );
    const all = refreshMachines();
    await vi.waitFor(() => expect(get(machineStatuses).a.state).toBe('online'));
    expect(get(machineStatuses).b.state).toBe('checking');
    answerB({ state: 'unauthorized' });
    await all;
    expect(get(machineStatuses).b.state).toBe('unauthorized');
  });

  it('still knows an offline server from a previous run', async () => {
    invoke.mockResolvedValue({ state: 'online', machine: box });
    await refreshMachines();
    machineStatuses.set({}); // app restart
    invoke.mockResolvedValue({ state: 'offline' });
    await refreshMachines();
    const a = get(machineStatuses).a;
    expect(a.machine?.name).toBe('build-box');
    expect(describeMachine(a)).toMatch(/^Offline · build-box · Cloud server · Linux · last seen /);
  });

  it('forgets what it knew when the address is edited, and drops a late answer for the old one', async () => {
    let answer!: (v: unknown) => void;
    invoke.mockImplementation(() => new Promise((r) => (answer = r)));
    remoteConnections.set([conn('a')]);
    const old = refreshMachines();
    remoteConnections.set([conn('a', 'ws://moved:9000/pty')]);
    answer({ state: 'online', machine: box });
    await old;
    expect(get(machineStatuses).a.state).toBe('checking');
    invoke.mockResolvedValue({ state: 'offline' });
    await refreshMachines();
    expect(get(machineStatuses).a).toMatchObject({ state: 'offline', machine: null, lastSeen: null });
  });

  it('never passes the token to the frontend call', async () => {
    invoke.mockResolvedValue({ state: 'offline' });
    await refreshMachines();
    expect(invoke).toHaveBeenCalledWith('remote_machine_probe', { id: 'a', url: 'ws://a:9000/pty' });
  });
});

it('watches only until stopped', async () => {
  invoke.mockResolvedValue({ state: 'offline' });
  const stop = watchMachines();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  remoteConnections.set([conn('a'), conn('b'), conn('c')]);
  await vi.waitFor(() => expect(get(machineStatuses).c?.state).toBe('offline'));
  stop();
  const calls = invoke.mock.calls.length;
  window.dispatchEvent(new Event('focus'));
  expect(invoke).toHaveBeenCalledTimes(calls);
});

it('spots two saved addresses for one machine', async () => {
  invoke.mockResolvedValue({ state: 'online', machine: box });
  await refreshMachines();
  const list = get(remoteConnections);
  expect(sameMachineAs('a', get(machineStatuses), list)).toBe('B');
  invoke.mockResolvedValue({ state: 'online', machine: null });
  await refreshMachines();
  expect(sameMachineAs('a', get(machineStatuses), list)).toBeNull();
});

it('says an older server is online but needs an update', () => {
  expect(describeMachine({ state: 'online', url: '', machine: null, lastSeen: 1 })).toContain('update the server');
});
