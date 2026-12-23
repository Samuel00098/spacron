// @vitest-environment jsdom
import { Activity } from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ArenaPanel from './ArenaPanel';
import { startArenaRun } from '$lib/stores/agentArena';

vi.mock('$lib/services/bots/bots', () => ({ arenaOpen: {} }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => [{ agent: 'codex', command: 'codex', name: 'Codex', installed: true }],
  loadStructuredAgentModels: async () => [{ id: 'alpha', label: 'Alpha', reasoningEfforts: ['low', 'high'] }, { id: 'beta', label: 'Beta' }],
}));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('$lib/stores/agentArena', () => ({
  arenaHistory: [], selectedArenaRun: {}, arenaState: {}, loadArena: vi.fn(), startArenaRun: vi.fn(async () => ({})),
}));
vi.mock('$lib/react/useStore', () => ({ useStore: (store: unknown) => store }));

it('compares two models from the same agent and prevents duplicate launches', async () => {
  const panel = (mode: 'visible' | 'hidden') =>
    <Activity mode={mode}><ArenaPanel projectId="test" rootPath="/repo" /></Activity>;
  const { container, rerender } = render(panel('visible'));
  expect(container.querySelector('.arena-panel > .panel-snow')).not.toBeNull();
  expect(screen.queryByText('Run history')).toBeNull();
  expect(screen.queryByText('repo')).toBeNull();
  expect(screen.getByText('Compare agents and models')).toBeTruthy();
  const choose = async (label: string, name: string) => {
    fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(await screen.findByRole('option', { name }));
  };
  await choose('Workspace', 'Current project · Git worktrees');
  expect(screen.getByText('repo')).toBeTruthy();
  await choose('Workspace', 'Spacron Arena · Empty folders');
  expect(screen.queryByText('repo')).toBeNull();
  fireEvent.change(screen.getByLabelText('Shared task'), { target: { value: 'Compare' } });
  await choose('Agent 1', 'Codex');
  await choose('Agent 2', 'Codex');
  expect(screen.getByRole('alert')).toBeTruthy();
  await choose('Model 1', 'Alpha');
  await choose('Model 2', 'Alpha');
  expect(screen.getByRole('alert')).toBeTruthy();
  await choose('Reasoning 1', 'Reasoning: high');
  expect(screen.queryByRole('alert')).toBeNull();
  await choose('Model 2', 'Beta');
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(panel('hidden'));
  rerender(panel('visible'));
  expect((screen.getByLabelText('Shared task') as HTMLTextAreaElement).value).toBe('Compare');
  expect(screen.getByLabelText('Model 1').textContent).toContain('Alpha');
  expect(screen.getByLabelText('Model 2').textContent).toContain('Beta');
  expect(startArenaRun).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Match name/), { target: { value: 'Sprint Finals' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Start arena'));
  expect(startArenaRun).toHaveBeenCalledWith('test', '/repo', expect.objectContaining({
    matchName: 'Sprint Finals',
    agents: [expect.objectContaining({ model: 'alpha', effort: 'high' }), expect.objectContaining({ model: 'beta' })],
  }));
});
