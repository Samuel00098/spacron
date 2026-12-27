// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import type { ArenaRun } from '$lib/stores/agentArena';
import { requestAgentVerdict } from '$lib/services/arena-judge';
import ArenaJudge, { judgeEvidence } from './ArenaJudge';

const mock = vi.hoisted(() => ({ items: vi.fn(), sending: new Set<string>() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => [
    { command: 'claude', agent: 'claude', name: 'Claude Code', installed: true },
    { command: 'codex', agent: 'codex', name: 'Codex', installed: true },
    { command: 'other', name: 'Unsupported', installed: true },
  ],
  loadStructuredAgentModels: async (agent: string) => [
    { id: agent + '-1', label: agent + ' model' },
    ...Array.from({ length: 6 }, (_, i) => ({ id: agent + '-' + (i + 2), label: 'Alternative ' + i })),
  ],
  resolveStructuredAgentModels: () => [],
}));
vi.mock('$lib/stores/agentArena', () => ({ arenaSending: mock.sending }));
vi.mock('$lib/stores/settings', () => ({
  aiProvider: 'provider', currentAiModel: 'model', getProviderDef: () => ({ label: 'Test model' }),
  isLocalProvider: () => false,
}));
vi.mock('$lib/react/useStore', () => ({ useStore: (value: unknown) => value }));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  structuredSessions: {}, recordItemsSnapshot: mock.items,
}));

const run: ArenaRun = {
  id: 'match', mode: 'arena', task: 'Make a page', createdAt: 1, ranks: [2, 1],
  competitors: ['agentA', 'agentB'].map(name => ({
    name, command: name, chatId: name, worktreePath: null, branch: null, sessionId: null,
  })),
};

async function openChoices(label: string) {
  const trigger = screen.getByLabelText(label) as HTMLButtonElement;
  await waitFor(() => expect(trigger.disabled).toBe(false));
  fireEvent.click(trigger);
}

async function pick(label: string, name: string) {
  await openChoices(label);
  fireEvent.click(await screen.findByRole('option', { name }));
}

it('requires output from each entry and excludes identities, reasoning and sensitive file diffs', () => {
  mock.items.mockReturnValue([]);
  expect(() => judgeEvidence(run)).toThrow('competitor 1');
  mock.items.mockReturnValue([
    { kind: 'reasoning', text: 'private' },
    { kind: 'assistant', text: 'old reply' },
    { kind: 'tool', toolName: 'Write', toolData: { file_path: '/private/.env', content: 'secret' } },
    { kind: 'tool', toolName: 'Write', toolData: { file_path: '/private/index.html', content: '<h1>Demo</h1>' } },
    { kind: 'assistant', text: 'done' },
  ]);
  const evidence = judgeEvidence(run);
  expect(evidence).toContain('<h1>Demo</h1>');
  expect(evidence).not.toMatch(/agentA|agentB|private|secret|old reply|ranks/);
});

it('only requests a verdict on explicit submission and keeps the manual result', async () => {
  mock.items.mockReturnValue([{ kind: 'assistant', text: 'result' }]);
  vi.mocked(invoke).mockResolvedValue('Competitor 1 wins');
  mock.sending.add('agentA');
  const view = render(<ArenaJudge run={run} />);
  fireEvent.click(screen.getByRole('button', { name: 'AI judge' }));
  expect((screen.getByText('Judge this match') as HTMLButtonElement).disabled).toBe(true);
  mock.sending.clear();
  view.rerender(<ArenaJudge run={run} />);
  fireEvent.click(screen.getByText('Refresh submissions'));
  expect(screen.queryByText('Default')).toBeNull();
  expect((screen.getByText('Judge this match') as HTMLButtonElement).disabled).toBe(true);
  await pick('Judge', 'Claude Code');
  await waitFor(() => expect((screen.getByLabelText('Model') as HTMLButtonElement).disabled).toBe(false));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Judge this match'));
  expect((await screen.findByText('Competitor 1 wins')).closest('pre, code')).toBeNull();
  expect(invoke).toHaveBeenCalledWith('agent_cli_generate_commit_message', expect.objectContaining({
    agent: 'claude', model: null, noTools: true,
  }));
  expect(run.ranks).toEqual([2, 1]);
  view.unmount();
});

it('switches agents and submits only the chosen model in restricted mode', async () => {
  mock.items.mockReturnValue([{ kind: 'assistant', text: 'result' }]);
  vi.mocked(invoke).mockClear().mockResolvedValue('A verdict');
  const view = render(<ArenaJudge run={{ ...run, id: 'another' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'AI judge' }));
  expect(screen.queryByText('Unsupported')).toBeNull();
  await pick('Judge', 'Claude Code');
  await pick('Model', 'claude model');
  await pick('Judge', 'Codex');
  await openChoices('Model');
  const search = screen.getByLabelText('Search models');
  fireEvent.change(search, { target: { value: 'codex-1' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  const model = await screen.findByRole('option', { name: 'codex model' });
  expect(screen.queryByText('Agent default')).toBeNull();
  expect(model.getAttribute('aria-selected')).toBe('false');
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(model);
  fireEvent.click(screen.getByText('Judge this match'));
  expect(await screen.findByText('A verdict')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('agent_cli_generate_commit_message', {
    agent: 'codex', model: 'codex-1', noTools: true, projectId: null, worktreePath: null,
    prompt: expect.stringContaining(judgeEvidence(run)),
  });
  view.unmount();
});

it('rejects unsupported judges, invalid model flags and truncated reviews', () => {
  vi.mocked(invoke).mockClear();
  expect(() => requestAgentVerdict('other', '', 'task')).toThrow('restricted');
  expect(() => requestAgentVerdict('codex', '--help', 'task')).toThrow('model ID');
  expect(() => requestAgentVerdict('agy', '', 'a'.repeat(24000))).toThrow('limit');
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps the judge inside its match and restores a pending verdict after navigation', async () => {
  mock.items.mockReturnValue([{ kind: 'assistant', text: 'result' }]);
  let finish!: (answer: string) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  const match = <section className="arena-match"><div className="arena-compare">
    <ArenaJudge run={{ ...run, id: 'navigation' }} />
  </div></section>;
  const view = render(match);
  fireEvent.click(screen.getByText('AI judge'));
  expect(screen.getByRole('dialog').parentElement?.parentElement?.className).toBe('arena-match');
  await pick('Judge', 'Codex');
  await pick('Model', 'codex model');
  view.unmount();
  const back = render(match);
  await waitFor(() => expect(screen.getByLabelText('Model').textContent).toContain('codex model'));
  fireEvent.click(screen.getByText('Judge this match'));
  back.unmount();
  finish('Saved answer');
  const again = render(match);
  expect(await screen.findByText('Saved answer')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Close'));
  expect(screen.queryByRole('dialog')).toBeNull();
  again.unmount();
});
