// @vitest-environment jsdom
import { Activity } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ArenaPanel from './ArenaPanel';
import { dictationComposer, toggleTerminalTranscription, transcriptionActive, transcriptionState } from '$lib/services/transcription-hotkey';
import { startArenaRun } from '$lib/stores/agentArena';

const catalogMock = vi.hoisted(() => ({
  cached: [] as Array<{ id: string; label: string; isDefault?: boolean; reasoningEfforts?: string[] }>,
}));
vi.mock('$lib/services/bots/bots', () => ({ arenaOpen: {} }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => [{ agent: 'codex', command: 'codex', name: 'Codex', installed: true }],
  resolveStructuredAgentModels: () => catalogMock.cached,
  loadStructuredAgentModels: async () => [{ id: 'alpha', label: 'Alpha', reasoningEfforts: ['low', 'high'] }, { id: 'beta', label: 'Beta' }],
}));
vi.mock('$lib/services/transcription-hotkey', () => ({
  dictationComposer: { value: null }, transcriptionActive: { value: false }, transcriptionState: { value: 'idle' },
  transcriptionLevel: { value: 0 }, transcriptionRefining: { value: false }, transcriptionWordCount: { value: 0 },
  toggleTerminalTranscription: vi.fn(), sendTranscriptionNow: vi.fn(), abortTranscription: vi.fn(),
}));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('$lib/stores/agentArena', () => ({
  arenaHistory: [], selectedArenaRun: {}, arenaState: {}, loadArena: vi.fn(), startArenaRun: vi.fn(async () => ({})),
}));
vi.mock('$lib/react/useStore', () => ({ useStore: (store: unknown) => store && typeof store === 'object' && 'value' in store ? store.value : store }));

afterEach(cleanup);

it('keeps one VS between competitors as slots are added and removed', () => {
  render(<ArenaPanel projectId="test" rootPath="/repo" />);
  expect(screen.getAllByText('VS')).toHaveLength(1);
  for (let count = 3; count <= 8; count++) {
    fireEvent.click(screen.getByText('+ Add competitor'));
    expect(screen.getAllByText('VS')).toHaveLength(count - 1);
  }
  fireEvent.click(screen.getByLabelText('Remove competitor 1'));
  expect(screen.getAllByText('VS')).toHaveLength(6);
  expect(screen.getByText('Competitor 1').closest('.arena-slot')?.querySelector('.arena-vs')).toBeNull();
});

it('compares two models from the same agent and prevents duplicate launches', async () => {
  catalogMock.cached = [];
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
  expect(await screen.findByRole('alert')).toBeTruthy();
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

it('loads cached models immediately with no CLI default entry and unlocks reasoning', async () => {
  catalogMock.cached = [
    { id: 'alpha', label: 'Alpha', reasoningEfforts: ['low', 'high'] },
    { id: 'beta', label: 'Beta', isDefault: true, reasoningEfforts: ['medium', 'high'] },
  ];
  render(<ArenaPanel projectId="test" rootPath="/repo" />);
  fireEvent.click(screen.getByLabelText('Agent 1'));
  fireEvent.click(await screen.findByRole('option', { name: 'Codex' }));
  expect(screen.getByLabelText('Model 1').textContent).toContain('Beta');
  expect((screen.getByLabelText('Reasoning 1') as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByLabelText('Model 1'));
  expect(screen.queryByRole('option', { name: 'CLI default' })).toBeNull();
  expect(screen.getByRole('option', { name: 'Alpha' })).toBeTruthy();
});

it('dictates into the shared task and holds the launch until the words are in', () => {
  const panel = () => <ArenaPanel projectId="test" rootPath="/repo" />;
  const { rerender } = render(panel());
  const task = screen.getByLabelText('Shared task');
  fireEvent.click(screen.getByRole('button', { name: 'Dictate the task' }));
  expect(document.activeElement).toBe(task);
  expect(toggleTerminalTranscription).toHaveBeenCalledTimes(1);

  const set = (store: unknown, value: unknown) => { (store as { value: unknown }).value = value; };
  set(dictationComposer, task); set(transcriptionActive, true); set(transcriptionState, 'listening');
  rerender(panel());
  expect(task.className).toContain('dictation-textarea-live');
  expect(document.querySelector('.arena-prompt .dictation-waveform-bar')).not.toBeNull();
  expect(document.querySelector('.arena-mic')?.getAttribute('aria-pressed')).toBe('true');
  set(dictationComposer, null); set(transcriptionActive, false); set(transcriptionState, 'idle');
});
