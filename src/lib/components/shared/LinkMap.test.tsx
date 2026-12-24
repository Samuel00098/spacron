// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('$lib/services/nudge', () => ({ playNudge: vi.fn() }));

import LinkMap from './LinkMap';
import { layoutMap } from '$lib/services/link-map';
import { machineLinks, serverLinks } from '$lib/services/machine-links';
import { localMachine, machineStatuses } from '$lib/services/remote-machines';
import { remoteConnections } from '$lib/stores/remoteWorkspace';

const server = (id: string, name: string) => ({ id, name, url: `ws://100.64.0.1/${id}`, token: '' });
const a = server('a', 'Alpha');
const b = server('b', 'Beta');
const online = (c: typeof a) => ({ state: 'online' as const, url: c.url, lastSeen: 1, machine: { id: `m-${c.id}`, name: c.name, kind: 'server', os: 'linux', version: '1' } });

// jsdom has no PointerEvent, and a plain Event carries no position or button.
if (!('PointerEvent' in window)) vi.stubGlobal('PointerEvent', MouseEvent);

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue([]);
  localMachine.set(null);
  remoteConnections.set([a, b]);
  machineStatuses.set({ a: online(a), b: online(b) });
  machineLinks.set({ a: { ...a, access: 'ask' } });
  serverLinks.set({ a: [], b: [{ id: 'l1', sourceId: 'm-a', sourceName: 'Alpha', access: 'read' }] });
});
afterEach(cleanup);

/** Cards in order: this computer, Alpha, Beta. */
function dragCard(from: number, to: number) {
  const { points } = layoutMap(3, 600);
  const card = document.querySelectorAll('.link-map-card')[from];
  const at = (i: number) => ({ clientX: points[i].x, clientY: points[i].y, button: 0, pointerId: 1 });
  fireEvent.pointerDown(card, at(from));
  fireEvent.pointerMove(card, at(to));
  fireEvent.pointerUp(card, at(to));
}

function show() {
  render(<LinkMap />);
  fireEvent.click(screen.getByText('Show map'));
}

it('draws one arrow for each link and opens it on click', () => {
  show();
  const arrows = [...document.querySelectorAll('[data-link]')];
  expect(arrows.map((g) => g.getAttribute('data-link')).sort()).toEqual(['a b', 'here a']);
  fireEvent.click(document.querySelector('[data-link="a b"]')!);
  expect((screen.getByLabelText(/Agents on Alpha can/) as HTMLSelectElement).value).toBe('read');
});

it('dragging one server to another offers the link and changes nothing by itself', async () => {
  show();
  dragCard(2, 1);
  const select = screen.getByLabelText(/Agents on Beta can/) as HTMLSelectElement;
  expect(select.value).toBe('off');
  expect(mocks.invoke).not.toHaveBeenCalledWith('remote_link_servers', expect.anything());
  fireEvent.change(select, { target: { value: 'ask' } });
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('remote_link_servers', expect.objectContaining({ sourceId: 'b', targetId: 'a', access: 'ask' })));
});

it('says why this computer cannot be a target, and why an offline server cannot be linked', () => {
  serverLinks.set({ a: [] });
  show();
  dragCard(1, 0);
  expect(screen.getByRole('status').textContent).toContain('cannot use this computer');
  dragCard(1, 2);
  expect(screen.getByRole('status').textContent).toContain('must both be online');
});

it('shows a server saved twice once, stays visible with no servers, and prefixes the local computer name', () => {
  machineStatuses.set({ a: online(a), b: { ...online(b), machine: online(a).machine } });
  localMachine.set({ id: 'local-1', name: 'Studio-PC', kind: 'desktop', os: 'windows', version: '1' });
  show();
  expect(document.querySelectorAll('.link-map-card')).toHaveLength(2);
  expect(screen.getByText('Studio-PC · This computer')).toBeTruthy();
  cleanup();
  remoteConnections.set([]);
  render(<LinkMap />);
  fireEvent.click(screen.getByText('Show map'));
  expect(screen.getByText(/Add a remote server to get started/i)).toBeTruthy();
  expect(document.querySelectorAll('.link-map-card')).toHaveLength(1);
});
