// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ openOnServer: vi.fn(async () => true), openServerProject: vi.fn(async () => true) }));
vi.mock('$lib/services/open-on-server', () => h);

import { remoteConnections } from '$lib/stores/remoteWorkspace';
import { rememberServerProject, serverOfProject, serverProjects } from '$lib/stores/serverProjects';
import { OpenOnServerItems, ServerProjectRows } from './ServerProjectItems';

beforeEach(() => {
  serverProjects.set([]);
  remoteConnections.set([{ id: 's1', name: 'Box', url: 'ws://box:7420', token: 't' }]);
});

it('opens a project on the chosen server', async () => {
  const onClose = vi.fn();
  render(<OpenOnServerItems path="/work/app" name="app" onClose={onClose} />);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open on Box' }));
  expect(onClose).toHaveBeenCalled();
  await vi.waitFor(() => expect(h.openOnServer).toHaveBeenCalledWith('/work/app', 'app', 's1'));
});

it('lists projects of saved servers, filters, opens and removes them', async () => {
  rememberServerProject('s1', 'app', '/ws/app');
  rememberServerProject('gone', 'other', '/ws/other');
  const { rerender } = render(<ServerProjectRows query="" onClose={vi.fn()} />);
  expect(screen.queryByText('other')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open app on Box' }));
  await vi.waitFor(() => expect(h.openServerProject).toHaveBeenCalledWith(expect.objectContaining({ root: '/ws/app' })));
  rerender(<ServerProjectRows query="zzz" onClose={vi.fn()} />);
  expect(screen.queryByText('app')).toBeNull();
  rerender(<ServerProjectRows query="box" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove app on Box from the list' }));
  expect(screen.queryByText('app')).toBeNull();
});

it("does not list the server's own folder", () => {
  expect(serverOfProject('remote:s1', ['s1'])).toBeNull();
  expect(serverOfProject('remote:s1:abc', ['s1'])).toBe('s1');
});
