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
  return { structuredSessions: writable({ one: { lifecycle: 'working', projectId: 'site', cwd: '/srv/site', updatedAt: 200, machine: { id: 'box', name: 'Build box' } } }) };
});
const actions = vi.hoisted(() => ({ remove: vi.fn(), write: vi.fn(), toast: vi.fn() }));
vi.mock('$lib/stores/notification', () => ({ showToast: actions.toast }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({ removeStandaloneStructuredChat: actions.remove }));
vi.mock('$lib/services/project-state', () => ({
  writeProjectState: actions.write,
  readProjectState: async () => JSON.stringify({ runs: [{
    id: 'run', mode: 'arena', createdAt: 100, task: 'Dog play dates',
    competitors: [{ name: 'Codex', command: 'codex', chatId: 'one' }, { name: 'Claude', command: 'claude' }],
  }] }),
}));


it('keeps competitors anonymous in the sidebar and on hover', async () => {
  const { container, unmount } = render(<ArenaSidebar projects={new Map()} activeId={null} names={new Map([['site', { name: 'My site' }]])} />);
  expect(await screen.findByText('My site')).toBeTruthy();
  expect(screen.getByText('2 competitors')).toBeTruthy();
  expect(screen.getByText('Build box')).toBeTruthy();
  fireEvent.mouseOver(screen.getByText('Dog Play Dates Challenge'));
  expect(container.querySelector('[data-agent]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/Claude|Codex/);
  expect(screen.queryByRole('tooltip')).toBeNull();
  unmount();
});

it('resumes the selected run from the heading and only resets via New Arena run', async () => {
  render(<ArenaSidebar projects={new Map()} activeId={null} />);
  expect(await screen.findByText('Working')).toBeTruthy();
  // This run has no project, and its row does not say so.
  expect(screen.queryByText('No Project')).toBeNull();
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
  const pick = (title: string, label: string) => {
    fireEvent.contextMenu(screen.getByText(title));
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
  };
  fireEvent.contextMenu(screen.getByText('Dog Play Dates Challenge'));
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open', 'Rename', 'Copy task', 'Delete…']);
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();

  pick('Dog Play Dates Challenge', 'Rename');
  const field = screen.getByLabelText('Thread title');
  fireEvent.change(field, { target: { value: 'Puppy cup' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(await screen.findByText('Puppy cup')).toBeTruthy();
  expect(JSON.parse(actions.write.mock.lastCall![2]).runs[0].matchName).toBe('Puppy cup');

  pick('Puppy cup', 'Delete…');
  expect(screen.getByRole('alertdialog', { name: 'Delete this run?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(actions.remove).not.toHaveBeenCalled();

  actions.write.mockRejectedValueOnce(new Error('Disk full'));
  pick('Puppy cup', 'Delete…');
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('Could not delete the run. Error: Disk full', 'error'));
  expect(actions.remove).not.toHaveBeenCalled();
  pick('Puppy cup', 'Delete…');
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByText('Puppy cup')).toBeNull());
  expect(actions.remove).toHaveBeenCalledWith('one');
  expect(screen.getByRole('button', { name: 'Agent Arena' }).querySelector('.sidebar-fold-count')).toBeNull();
});
