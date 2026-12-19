// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ArenaPanel from './ArenaPanel';
import { startArenaRun } from '$lib/stores/agentArena';

vi.mock('$lib/services/bots/bots', () => ({ arenaOpen: {} }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => [{ command: 'codex', name: 'Codex', installed: true }],
}));
vi.mock('$lib/services/live-agent-models', () => ({
  loadLiveAgentProviderModels: async () => [{ id: 'alpha', label: 'Alpha' }, { id: 'beta', label: 'Beta' }],
}));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('$lib/stores/agentArena', () => ({
  arenaState: {}, loadArena: vi.fn(), startArenaRun: vi.fn(async () => ({})),
}));
vi.mock('$lib/react/useStore', () => ({ useStore: () => ({ runs: [] }) }));

it('compares two models from the same agent and prevents duplicate launches', async () => {
  render(<ArenaPanel projectId="test" rootPath="/repo" />);
  const choose = async (label: string, name: string) => {
    fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(await screen.findByRole('option', { name }));
  };
  fireEvent.change(screen.getByLabelText('Shared task'), { target: { value: 'Compare' } });
  await choose('Agent 1', 'Codex');
  await choose('Agent 2', 'Codex');
  expect(screen.getByRole('alert')).toBeTruthy();
  await choose('Model 1', 'Alpha');
  await choose('Model 2', 'Beta');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByText('Start arena'));
  expect(startArenaRun).toHaveBeenCalledWith('test', '/repo', expect.objectContaining({
    agents: [expect.objectContaining({ model: 'alpha' }), expect.objectContaining({ model: 'beta' })],
  }));
});
