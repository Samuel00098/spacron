// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { get } from '$lib/stores/storeCompat';
import { arenaDraftId, loadArena, selectedArenaRun } from '$lib/stores/agentArena';
import { arenaOpen } from '$lib/services/bots/bots';
import ArenaSidebar from './ArenaSidebar';

vi.mock('$lib/services/bots/bots', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const arenaOpen = writable(false);
  return { arenaOpen, closeBots: () => arenaOpen.set(false) };
});
vi.mock('$lib/services/structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { structuredSessions: writable({ one: { lifecycle: 'working' } }) };
});
vi.mock('$lib/services/project-state', () => ({
  readProjectState: async () => JSON.stringify({ runs: [{
    id: 'run', mode: 'arena', createdAt: 100, task: 'Dog play dates',
    competitors: [{ name: 'Codex', command: 'codex', chatId: 'one' }],
  }] }),
}));

it('resumes the selected run from the heading and only resets via New Arena run', async () => {
  await loadArena('project');
  render(<ArenaSidebar projects={new Map()} activeId="project" />);
  expect(screen.getByLabelText('Running')).toBeTruthy();
  fireEvent.click(screen.getByText('Dog play dates'));
  expect(get(arenaOpen)).toBe(true);
  expect(get(selectedArenaRun)).toBe('run');
  fireEvent.click(screen.getByRole('button', { name: /Agent Arena/ }));
  expect(get(selectedArenaRun)).toBe('run');
  expect(get(arenaDraftId)).toBe(0);
  fireEvent.click(screen.getByLabelText('New Arena run'));
  expect(get(selectedArenaRun)).toBeNull();
  expect(get(arenaDraftId)).toBe(1);
  expect(screen.getByText('Dog play dates')).toBeTruthy();
});
