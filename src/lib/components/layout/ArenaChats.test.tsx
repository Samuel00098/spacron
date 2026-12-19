// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { get } from '$lib/stores/storeCompat';
import { parseArenaRuns, selectedArenaRun, startArenaRun } from '$lib/stores/agentArena';
import ArenaChats from './ArenaChats';

const mocks = vi.hoisted(() => ({
  send: vi.fn(() => new Promise<void>(() => {})),
  hydrate: vi.fn(),
  sessions: {} as Record<string, unknown>,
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
  render(<ArenaChats run={saved} />);
  expect(mocks.hydrate).toHaveBeenCalledTimes(4);
  expect(mocks.send).toHaveBeenCalledTimes(2);
});
