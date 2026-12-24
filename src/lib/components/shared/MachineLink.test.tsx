// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), handlers: {} as Record<string, (e: { payload: unknown }) => void> }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, fn: (e: { payload: unknown }) => void) => {
    mocks.handlers[name] = fn;
    return () => {};
  }),
}));
vi.mock('$lib/services/nudge', () => ({ playNudge: vi.fn() }));

import MachineLink from './MachineLink';
import LinkApprovalHost from './LinkApprovalHost';
import { initMachineLinks, linkApprovals, loadServerLinks, machineLinks, serverLinks } from '$lib/services/machine-links';
import { machineStatuses } from '$lib/services/remote-machines';
import { remoteConnections } from '$lib/stores/remoteWorkspace';

const conn = { id: 'c1', name: 'Box', url: 'ws://100.64.0.1:9000/pty', token: '' };
let links: unknown[];
let fail: string | null;

beforeEach(() => {
  links = [];
  fail = null;
  machineLinks.set({});
  linkApprovals.set([]);
  serverLinks.set({});
  machineStatuses.set({});
  remoteConnections.set([]);
  mocks.invoke.mockReset().mockImplementation(async (cmd: string, args: { access: string }) => {
    if (cmd === 'remote_link_list') return links;
    if (fail) throw fail;
    if (cmd === 'remote_link_remove') {
      links = [];
      return false;
    }
    links = [{ ...conn, access: args.access }];
  });
});
afterEach(cleanup);

const select = () => screen.getByRole('combobox') as HTMLSelectElement;

describe('MachineLink', () => {
  it('links, changes access, then unlinks and says the server was not told', async () => {
    render(<MachineLink conn={conn} />);
    expect(select().value).toBe('off');
    fireEvent.change(select(), { target: { value: 'ask' } });
    await waitFor(() => expect(select().value).toBe('ask'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_create', { id: 'c1', name: 'Box', url: conn.url, access: 'ask' });

    await waitFor(() => expect(select().disabled).toBe(false));
    fireEvent.change(select(), { target: { value: 'full' } });
    await waitFor(() => expect(select().value).toBe('full'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_set_access', { id: 'c1', access: 'full' });

    await waitFor(() => expect(select().disabled).toBe(false));
    fireEvent.change(select(), { target: { value: 'off' } });
    await screen.findByText(/could not be reached/);
    expect(select().value).toBe('off');
  });

  it('shows why linking failed and stays unlinked', async () => {
    fail = 'This server runs an older Spacron that cannot be linked.';
    render(<MachineLink conn={conn} />);
    fireEvent.change(select(), { target: { value: 'ask' } });
    expect((await screen.findByRole('alert')).textContent).toContain('older Spacron');
    expect(select().value).toBe('off');
  });
});

describe('LinkApprovalHost', () => {
  const request = (requestId: string) => ({ requestId, machine: 'Box', folder: 'shop', agent: 'Iris', handle: null, preset: 'claude', workspace: 'new_worktree', text: 'Fix the <b>tests</b>' });

  it('shows the task as plain text, answers it, and closes when the wait runs out', async () => {
    initMachineLinks();
    render(<LinkApprovalHost />);
    act(() => {
      mocks.handlers['link:approval-request']({ payload: request('r1') });
      mocks.handlers['link:approval-request']({ payload: request('r2') });
    });
    expect(screen.getByRole('alertdialog').textContent).toContain('Fix the <b>tests</b>');
    fireEvent.click(screen.getByText('Allow once'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_answer', { requestId: 'r1', allow: true });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    act(() => mocks.handlers['link:approval-closed']({ payload: { requestId: 'r2' } }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('links between two servers', () => {
  const other = { id: 'c2', name: 'Attic', url: 'ws://100.64.0.2:9000/pty', token: '' };
  const online = (c: typeof conn, id: string) => ({ state: 'online' as const, url: c.url, lastSeen: 1, machine: { id, name: id, kind: 'server', os: 'linux', version: '1' } });
  let held: { id: string; sourceId: string; sourceName: string; access: string }[];
  let requests: unknown[];
  let forgetFails: boolean;

  beforeEach(() => {
    held = [{ id: 'l9', sourceId: 'm9', sourceName: 'Old laptop', access: 'read' }];
    requests = [];
    forgetFails = false;
    remoteConnections.set([conn, other]);
    machineStatuses.set({ c1: online(conn, 'm1'), c2: online(other, 'm2') });
    mocks.invoke.mockImplementation(async (cmd: string, args: { cmd: string; access: string; args: { id: string; access: string } }) => {
      if (cmd === 'remote_link_list') return [{ ...conn, access: 'ask', linkId: 'mine' }];
      if (cmd === 'remote_link_servers') held.push({ id: 'l2', sourceId: 'm2', sourceName: 'Attic', access: args.access });
      if (cmd !== 'remote_link_server_call') return undefined;
      if (args.cmd === 'link_list') return { links: [{ id: 'mine', sourceId: 'pc', sourceName: 'My PC', access: 'ask' }, ...held], requests };
      if (args.cmd === 'link_revoke') held = held.filter((l) => l.id !== args.args.id);
      if (args.cmd === 'link_forget' && forgetFails) throw 'offline';
    });
  });

  it('links another saved server, ends it, and removes a machine that is not saved here', async () => {
    render(<MachineLink conn={conn} />);
    const attic = (await screen.findByLabelText(/Agents on Attic can/)) as HTMLSelectElement;
    expect(screen.queryByText(/My PC/)).toBeNull();
    fireEvent.change(attic, { target: { value: 'full' } });
    await waitFor(() => expect(attic.value).toBe('full'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_servers', {
      sourceId: 'c2', sourceUrl: other.url, targetId: 'c1', targetName: 'Box', targetUrl: conn.url, access: 'full',
    });

    forgetFails = true;
    await waitFor(() => expect(attic.disabled).toBe(false));
    fireEvent.change(attic, { target: { value: 'off' } });
    await screen.findByText(/Attic could not be told/);
    expect(attic.value).toBe('off');

    fireEvent.click(screen.getByRole('button', { name: 'Remove the link from Old laptop' }));
    await waitFor(() => expect(screen.queryByText(/Old laptop is also linked/)).toBeNull());
  });

  it('passes targetLinkUrl when linking to a server with a separate server-to-server address', async () => {
    const tunneled = { ...conn, url: 'ws://127.0.0.1:9000/pty', linkUrl: 'ws://100.64.0.99:9000/pty' };
    remoteConnections.set([tunneled, other]);
    machineStatuses.set({ c1: online(tunneled, 'm1'), c2: online(other, 'm2') });
    render(<MachineLink conn={tunneled} />);
    const attic = (await screen.findByLabelText(/Agents on Attic can/)) as HTMLSelectElement;
    fireEvent.change(attic, { target: { value: 'ask' } });
    await waitFor(() => expect(attic.value).toBe('ask'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_servers', {
      sourceId: 'c2',
      sourceUrl: other.url,
      targetId: 'c1',
      targetName: 'Box',
      targetUrl: tunneled.url,
      targetLinkUrl: tunneled.linkUrl,
      access: 'ask',
    });
  });

  it('shows a request waiting on a server once, answers it there, and drops one that is gone', async () => {
    const waiting = (id: string) => ({ id, sourceName: 'Attic', folder: 'shop', agent: 'Iris', handle: null, preset: 'claude', workspace: null, text: 'Fix it' });
    requests = [waiting('q1'), waiting('q2')];
    render(<LinkApprovalHost />);
    await act(() => loadServerLinks(conn));
    await act(() => loadServerLinks(conn));
    expect(screen.getByRole('alertdialog').textContent).toContain('Iris on Attic');
    expect(screen.getByRole('alertdialog').textContent).toContain('1 more waiting');
    fireEvent.click(screen.getByText('Allow once'));
    expect(mocks.invoke).toHaveBeenCalledWith('remote_link_server_call', { id: 'c1', url: conn.url, cmd: 'link_request_answer', args: { id: 'q1', allow: true } });
    // The server has not dropped it yet: it is not asked again.
    await act(() => loadServerLinks(conn));
    expect(screen.getByRole('alertdialog').textContent).not.toContain('more waiting');
    requests = [];
    await act(() => loadServerLinks(conn));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
