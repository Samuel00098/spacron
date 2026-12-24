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
import { initMachineLinks, linkApprovals, machineLinks } from '$lib/services/machine-links';

const conn = { id: 'c1', name: 'Box', url: 'ws://100.64.0.1:9000/pty', token: '' };
let links: unknown[];
let fail: string | null;

beforeEach(() => {
  links = [];
  fail = null;
  machineLinks.set({});
  linkApprovals.set([]);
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
