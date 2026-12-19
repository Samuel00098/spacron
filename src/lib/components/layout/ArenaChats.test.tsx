// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { get } from '$lib/stores/storeCompat';
import { parseArenaRuns, selectedArenaRun, startArenaRun } from '$lib/stores/agentArena';
import ArenaChats from './ArenaChats';

const mocks = vi.hoisted(() => ({
  send: vi.fn(() => new Promise<void>(() => {})),
  hydrate: vi.fn(),
  sessions: {} as Record<string, unknown>,
}));
vi.mock('$lib/services/backend', () => ({
  backendInvoke: async (_: string, { path }: { path: string }) => [{ name: 'index.html', path: path + '/index.html' }],
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: { path: string }) => cmd === 'stats_model_rate'
    ? [10, 20, 2] : ['http://localhost:9000/' + args.path, args.path],
}));
vi.mock('$lib/services/project-state', () => ({ readProjectState: async () => null, writeProjectState: vi.fn() }));
vi.mock('$lib/services/structured-chat/panes', () => ({ structuredChatAgentFor: (command: string) => command }));
vi.mock('$lib/services/structured-chat/registry', () => ({ structuredChatProvider: () => ({}) }));
vi.mock('$lib/services/structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const structuredSessions = writable(mocks.sessions);
  return {
    structuredSessions, findPaneForRecord: () => null,
    createProjectListChatRecord: (opts: { provider: string }) => {
      const record = { ...opts, id: opts.provider };
      mocks.sessions[record.id] = record;
      structuredSessions.set(mocks.sessions);
      return record;
    },
  };
});
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  sendStandaloneStructuredMessage: mocks.send, hydrateStandaloneVirtualPane: mocks.hydrate,
  virtualPaneForStandaloneRecord: (id: string) => id === 'codex' ? -1 : -2,
}));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('../terminal/TerminalChatView', () => ({
  default: (props: { cwd: string; structuredAgent: string; pendingModel: string }) =>
    <div>{props.structuredAgent} {props.pendingModel} {props.cwd}</div>,
}));

it('opens independent chats concurrently and restores both without resending', async () => {
  const agents = ['codex', 'claude'].map(command => ({ command, name: command, model: command + '-model' }));
  const { run } = await startArenaRun('test', '/repo',
    { task: 'Build a site', agents, confirmed: true, placement: 'empty' },
    { prepareArena: async () => ({ id: 'dedicated', root_path: '/arena' }) });
  expect(run).toBeTruthy();
  expect(get(selectedArenaRun)).toBe(run?.id);
  expect(mocks.send).toHaveBeenCalledTimes(2);
  for (const { command } of agents) expect(mocks.send).toHaveBeenCalledWith(command, expect.stringContaining('Build a site'));
  const [saved] = parseArenaRuns(JSON.stringify({ runs: [run] }));
  const first = render(<ArenaChats run={saved} />);
  expect(screen.getByText(/codex codex-model .*\/1$/)).toBeTruthy();
  expect(screen.getByText(/claude claude-model .*\/2$/)).toBeTruthy();
  first.unmount();
  mocks.sessions.codex = { ...mocks.sessions.codex as object, arenaMetrics: {
    elapsed: 65000, usage: { input: 10000, cached: 5000, output: 1000 },
  } };
  mocks.sessions.claude = { ...mocks.sessions.claude as object, arenaMetrics: {
    elapsed: 10000, cost: { currency: 'USD', amount: 0.25 },
  } };
  const view = render(<ArenaChats run={saved} />);
  expect(await screen.findByText(/1:05.*~\$0.08/)).toBeTruthy();
  expect(screen.getByText(/0:10.*\$0.25/)).toBeTruthy();
  fireEvent.click(screen.getByText('Preview all'));
  const frame = await screen.findByTitle('codex preview 1');
  const other = await screen.findByTitle('claude preview 2');
  expect(frame.getAttribute('src')).not.toBe(other.getAttribute('src'));
  fireEvent.click(screen.getAllByText('Expand')[0]);
  expect(other.closest('section')?.hidden).toBe(true);
  fireEvent.click(screen.getByText('Restore'));
  expect(screen.getByTitle('codex preview 1')).toBe(frame);
  expect(other.closest('section')?.hidden).toBe(false);
  fireEvent.click(screen.getByText('Show all chats'));
  expect(view.container.querySelectorAll('iframe')).toHaveLength(0);
  view.unmount();
  expect(mocks.hydrate).toHaveBeenCalledTimes(4);
  expect(mocks.send).toHaveBeenCalledTimes(2);
});

it('compares four sites and restores the grid with Escape', async () => {
  const competitors = ['a', 'b', 'c', 'd'].map(name => ({
    name, command: name, worktreePath: '/arena/' + name, branch: null, sessionId: null,
  }));
  const view = render(<ArenaChats run={{ id: 'four', mode: 'arena', task: 'Site', createdAt: 0, competitors }} />);
  fireEvent.click(screen.getAllByText('Preview')[2]);
  const third = await screen.findByTitle('c preview 3');
  fireEvent.click(screen.getByText('Preview all'));
  await screen.findByTitle('d preview 4');
  expect(view.container.querySelectorAll('iframe')).toHaveLength(4);
  fireEvent.click(screen.getAllByText('Expand')[2]);
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(3);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(0);
  expect(screen.getByTitle('c preview 3')).toBe(third);
  view.unmount();
});
