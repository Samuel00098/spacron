// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { get } from '$lib/stores/storeCompat';
import { arenaDraftId, selectedArenaRun } from '$lib/stores/agentArena';
import { arenaOpen } from '$lib/services/bots/bots';
import ArenaSidebar from './ArenaSidebar';

vi.mock('$lib/services/arena-project', () => ({ arenaHistoryId: async () => 'project' }));
vi.mock('$lib/services/bots/bots', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const arenaOpen = writable(false);
  return { arenaOpen, closeBots: () => arenaOpen.set(false) };
});
vi.mock('$lib/services/structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { structuredSessions: writable({ one: { lifecycle: 'working' } }) };
});
const actions = vi.hoisted(() => ({ remove: vi.fn(), write: vi.fn() }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({ removeStandaloneStructuredChat: actions.remove }));
vi.mock('$lib/services/project-state', () => ({
  writeProjectState: actions.write,
  readProjectState: async () => JSON.stringify({ runs: [{
    id: 'run', mode: 'arena', createdAt: 100, task: 'Dog play dates',
    competitors: [{ name: 'Codex', command: 'codex', chatId: 'one' }],
  }] }),
}));

it('resumes the selected run from the heading and only resets via New Arena run', async () => {
  render(<ArenaSidebar projects={new Map()} activeId={null} />);
  expect(await screen.findByLabelText('Running')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Agent Arena 1' })).toBeTruthy();
  fireEvent.click(screen.getByText('Dog Play Dates Challenge'));
  expect(get(arenaOpen)).toBe(true);
  expect(get(selectedArenaRun)).toBe('run');
  fireEvent.click(screen.getByRole('button', { name: /Agent Arena/ }));
  expect(get(selectedArenaRun)).toBe('run');
  expect(get(arenaDraftId)).toBe(0);
  fireEvent.click(screen.getByLabelText('New Arena run'));
  expect(get(selectedArenaRun)).toBeNull();
  expect(get(arenaDraftId)).toBe(1);
  expect(screen.getByText('Dog Play Dates Challenge')).toBeTruthy();
  actions.write.mockRejectedValueOnce(new Error('Disk full'));
  fireEvent.click(screen.getByLabelText('Delete run Dog Play Dates Challenge'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }));
  expect(await screen.findByText('Could not delete. Try again.')).toBeTruthy();
  expect(actions.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete run' }));
  await waitFor(() => expect(screen.queryByText('Dog Play Dates Challenge')).toBeNull());
  expect(actions.remove).toHaveBeenCalledWith('one');
  expect(screen.getByRole('button', { name: 'Agent Arena' }).querySelector('.sidebar-fold-count')).toBeNull();
});
