// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import type { ArenaRun } from '$lib/stores/agentArena';
import ArenaJudge, { judgeEvidence } from './ArenaJudge';

const mock = vi.hoisted(() => ({ items: vi.fn(), sending: new Set<string>() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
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
  const dialog = view.container.querySelector('dialog')!;
  dialog.showModal = () => dialog.setAttribute('open', '');
  fireEvent.click(screen.getByRole('button', { name: 'AI judge' }));
  expect((screen.getByText('Judge this match') as HTMLButtonElement).disabled).toBe(true);
  mock.sending.clear();
  view.rerender(<ArenaJudge run={run} />);
  fireEvent.click(screen.getByText('Refresh submissions'));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Judge this match'));
  expect(await screen.findByText('Competitor 1 wins')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('ai_complete', expect.objectContaining({
    userText: judgeEvidence(run), model: 'model', provider: 'provider',
  }));
  expect(run.ranks).toEqual([2, 1]);
  view.unmount();
});
