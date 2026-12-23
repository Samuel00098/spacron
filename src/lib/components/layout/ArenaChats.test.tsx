// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { get } from '$lib/stores/storeCompat';
import { arenaHistory, parseArenaRuns, selectedArenaRun, startArenaRun } from '$lib/stores/agentArena';
import ArenaChats, { arenaGridColumns } from './ArenaChats';

const mocks = vi.hoisted(() => ({
  oldDaemon: false,
  remove: vi.fn(),
  send: vi.fn(() => new Promise<void>(() => {})),
  hydrate: vi.fn(),
  sessions: {} as Record<string, unknown>,
}));
vi.mock('../workspace/ChatFileViewer', () => ({ default: ({path}: {path: string}) => <div>Viewing {path}</div> }));
vi.mock('$lib/services/backend', () => ({
  backendInvoke: async (_: string, { path }: { path: string }) => [
    { name: 'index.html', path: path + '/index.html' },
    { name: 'report.pdf', path: path + '/report.pdf' },
  ],
}));
vi.mock('$lib/stores/preview', () => ({
  parseLocalPreviewUrl: () => ({ port: 8080, host: 'localhost', path: '/dog' }),
  ensureLocalDevProxy: async () => 9090,
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: { path?: string; sessionId?: string }) => {
    if (cmd === 'stats_arena_usage') {
      return args.sessionId === 'native-2'
        ? { model: 'gemini-test', estimatedUsd: 0.37, reportedUsd: null, tokens: 321 }
        : null;
    }
    if (mocks.oldDaemon && cmd === 'preview_arena_start') throw new Error('Unknown RPC command');
    return cmd === 'stats_model_rate'
    ? [10, 20, 2] : ['http://localhost:9000/' + args.path, args.path];
  },
}));
vi.mock('$lib/services/project-state', () => ({ readProjectState: async () => null, writeProjectState: vi.fn() }));
vi.mock('$lib/services/structured-chat/panes', () => ({ structuredChatAgentFor: (command: string) => command }));
vi.mock('$lib/services/structured-chat/registry', () => ({ structuredChatProvider: () => ({}), getStructuredChat: () => null, subscribeStructuredChat: () => () => {} }));
vi.mock('$lib/services/structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const structuredSessions = writable(mocks.sessions);
  return {
    structuredSessions, recordItemsSnapshot: () => [], findPaneForRecord: (id: string) => id === 'codex' ? -1 : null,
    createProjectListChatRecord: (opts: { provider: string }) => {
      const record = { ...opts, id: opts.provider };
      mocks.sessions[record.id] = record;
      structuredSessions.set(mocks.sessions);
      return record;
    },
  };
});
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  removeStandaloneStructuredChat: mocks.remove, sendStandaloneStructuredMessage: mocks.send, hydrateStandaloneVirtualPane: mocks.hydrate,
  virtualPaneForStandaloneRecord: (id: string) => id === 'codex' ? -1 : -2,
}));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({ useStructuredAgentCatalog: () => [] }));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('../terminal/TerminalChatView', () => ({
  default: (props: { cwd: string; arenaLabel: string; onOpenUrl: (url: string) => void; onPreviewFile: (path: string) => void }) =>
    <div><textarea aria-label={props.arenaLabel + " composer"} /><button onClick={() => props.onPreviewFile(props.cwd + '/nested/result.png')}>File</button>
      <button onClick={() => props.onOpenUrl('http://localhost:8080/dog')}>Link</button></div>,
}));

it('opens independent chats concurrently and restores both without resending', async () => {
  const agents = ['codex', 'claude'].map(command => ({ command, name: command, model: command + '-model', effort: 'high' }));
  const { run } = await startArenaRun('test', '/repo',
    { task: 'Build a site', agents, confirmed: true, placement: 'empty' },
    { random: () => 0.99, prepareArena: async () => ({ id: 'dedicated', root_path: '/arena' }) });
  expect(run).toBeTruthy();
  expect(get(selectedArenaRun)).toBe(run?.id);
  expect(mocks.send).toHaveBeenCalledTimes(2);
  for (const { command } of agents) expect(mocks.send).toHaveBeenCalledWith(command, expect.stringContaining('Build a site'));
  const [saved] = parseArenaRuns(JSON.stringify({ runs: [run] }));
  const first = render(<ArenaChats run={run!} />);
  // Active competitor chats get snow from TerminalChatView directly; no duplicate PanelSnow overlay.
  expect(first.container.querySelectorAll('.arena-chat > .panel-snow')).toHaveLength(0);
  const place = () => screen.getByRole('button', { name: 'Competitor 1, 1st place' });
  expect(screen.getByLabelText('Position for competitor 1').querySelectorAll('button')).toHaveLength(2);
  expect(place().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(place());
  await waitFor(() => expect(get(arenaHistory)[0].ranks).toEqual([1, 0]));
  first.rerender(<ArenaChats run={get(arenaHistory)[0]} />);
  expect(place().getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByLabelText('Competitor 2, 1st place').getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(place());
  await waitFor(() => expect(get(arenaHistory)[0].ranks).toEqual([0, 0]));
  first.rerender(<ArenaChats run={get(arenaHistory)[0]} />);
  expect(place().getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByText(/codex|claude/i)).toBeNull();
  expect((screen.getByLabelText('Reveal competitor 1') as HTMLButtonElement).disabled).toBe(true);
  const composer = screen.getByLabelText('Competitor 1 composer');
  fireEvent.change(composer, { target: { value: 'Keep this draft' } });
  expect(screen.getByLabelText('Competitor 2 composer')).toBeTruthy();
  expect(saved.competitors[0].effort).toBe('high');
  expect(mocks.sessions.codex).toMatchObject({ effort: 'high' });
  const { arenaSending } = await import('$lib/stores/agentArena');
  mocks.sessions.codex = { ...mocks.sessions.codex as object, lifecycle: 'working' };
  arenaSending.set(new Set());
  first.rerender(<ArenaChats run={saved} />);
  expect((screen.getByLabelText('Reveal competitor 1') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText(/Time .*Used .*Expected/)).toHaveLength(2);
  fireEvent.click(screen.getByLabelText('Reveal competitor 2'));
  expect(screen.queryByText(/codex/i)).toBeNull();
  expect(screen.getAllByText('Reasoning: high')).toHaveLength(1);
  mocks.sessions.codex = { ...mocks.sessions.codex as object, lifecycle: 'ready' };
  first.rerender(<ArenaChats run={saved} />);
  expect(screen.queryByText(/codex/i)).toBeNull();
  fireEvent.click(screen.getByLabelText('Reveal competitor 1'));
  expect(screen.getAllByText('Reasoning: high')).toHaveLength(2);
  expect(screen.getByLabelText('codex composer')).toBe(composer);
  expect((composer as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(screen.getByText('codex-model')).toBeTruthy();
  expect(screen.getByText('claude-model')).toBeTruthy();
  first.unmount();
  mocks.sessions.codex = { ...mocks.sessions.codex as object, arenaMetrics: {
    elapsed: 65000, usage: { input: 10000, cached: 5000, output: 1000 },
  } };
  mocks.sessions.claude = { ...mocks.sessions.claude as object, model: 'claude-resolved', arenaMetrics: {
    elapsed: 10000, usage: { input: 10000, cached: 0, output: 1000 }, cost: { currency: 'USD', amount: 0.25 },
  } };
  const view = render(<ArenaChats run={saved} />);
  expect(screen.queryByText('claude-resolved')).toBeNull();
  expect(await screen.findByText(/1:05.*~\$0.08/)).toBeTruthy();
  expect(await screen.findByText(/0:10.*Used \$0.25.*Expected ~\$0.12/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Reveal competitor 2'));
  expect(screen.getByText('claude-resolved')).toBeTruthy();
  expect(screen.queryByText(/codex/)).toBeNull();
  fireEvent.click(screen.getByLabelText('Reveal competitor 1'));
  fireEvent.click(screen.getByText('Preview all'));
  const frame = await screen.findByLabelText('codex preview 1');
  const other = await screen.findByLabelText('claude preview 2');
  expect(view.container.querySelectorAll('.arena-chat > .panel-snow')).toHaveLength(2);
  expect(frame.getAttribute('title')).toBeNull();
  expect(other.getAttribute('title')).toBeNull();
  expect(frame.getAttribute('src')).not.toBe(other.getAttribute('src'));
  fireEvent.click(screen.getAllByText('Expand')[0]);
  expect(other.closest('section')?.hidden).toBe(true);
  fireEvent.click(screen.getByText('Restore'));
  expect(screen.getByLabelText('codex preview 1')).toBe(frame);
  expect(other.closest('section')?.hidden).toBe(false);
  fireEvent.click(screen.getByLabelText('Output for codex preview 1'));
  fireEvent.click(await screen.findByRole('option', { name: 'report.pdf' }));
  expect(await screen.findByText(/Viewing .*report.pdf/)).toBeTruthy();
  expect(screen.getByLabelText('claude preview 2')).toBe(other);
  fireEvent.click(screen.getByText('Show all chats'));
  expect(view.container.querySelectorAll('iframe')).toHaveLength(0);
  view.unmount();
  const active = render(<ArenaChats run={get(arenaHistory)[0]} />);
  fireEvent.click(screen.getByLabelText('Reveal competitor 1'));
  fireEvent.click(screen.getByLabelText('Reveal competitor 2'));
  fireEvent.click(screen.getAllByText('File')[0]);
  expect(await screen.findByText(/Viewing .*nested\/result.png/)).toBeTruthy();
  fireEvent.click(screen.getByText('Chat'));
  fireEvent.click(screen.getAllByText('Link')[1]);
  expect((await screen.findByLabelText('claude link preview')).getAttribute('src')).toBe('http://127.0.0.1:9090/dog');
  fireEvent.click(screen.getByText('Chat'));
  mocks.oldDaemon = true;
  fireEvent.click(screen.getAllByText('Preview')[1]);
  expect(await screen.findByText(/Viewing .*index.html/)).toBeTruthy();
  mocks.oldDaemon = false;
  fireEvent.click(screen.getByText('Chat'));
  fireEvent.click(screen.getByLabelText('Delete chat codex'));
  fireEvent.click(screen.getByText('Cancel'));
  expect(mocks.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Delete chat codex'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
  await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('codex'));
  const [remaining] = get(arenaHistory);
  expect(remaining.competitors.map(c => c.chatId)).toEqual(['claude']);
  active.rerender(<ArenaChats run={remaining} />);
  fireEvent.click(screen.getByLabelText('Delete chat claude'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
  await waitFor(() => expect(get(arenaHistory)).toHaveLength(0));
  expect(get(selectedArenaRun)).toBeNull();
  active.unmount();
  expect(mocks.hydrate).toHaveBeenCalledTimes(6);
  expect(mocks.send).toHaveBeenCalledTimes(2);
});

it('compares four sites and restores the grid with Escape', async () => {
  const competitors = ['a', 'b', 'c', 'd'].map(name => ({
    name, command: name, worktreePath: '/arena/' + name, branch: null, sessionId: null,
  }));
  const view = render(<ArenaChats run={{ id: 'four', mode: 'arena', task: 'Site', createdAt: 0, competitors }} />);
  expect(screen.getAllByText('Reveal')).toHaveLength(4);
  fireEvent.click(screen.getByLabelText('Reveal competitor 3'));
  expect(screen.getAllByText('Reveal')).toHaveLength(3);
  fireEvent.click(screen.getAllByText('Preview')[2]);
  const third = await screen.findByLabelText('c preview 3');
  fireEvent.click(screen.getByText('Preview all'));
  await screen.findByLabelText('Competitor 4 preview');
  expect(view.container.querySelectorAll('iframe')).toHaveLength(4);
  fireEvent.click(screen.getAllByText('Expand')[2]);
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(3);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(0);
  expect(screen.getByLabelText('c preview 3')).toBe(third);
  view.unmount();
});

it('uses the matched Antigravity log without revealing the model or inventing a billed cost', async () => {
  mocks.sessions.anti = { id: 'anti', provider: 'antigravity', nativeSessionId: 'native-2', lifecycle: 'ready',
    arenaMetrics: { elapsed: 12000 } };
  const competitor = { name: 'Antigravity', command: 'agy', chatId: 'anti', worktreePath: '/arena/2', branch: null, sessionId: null };
  const view = render(<ArenaChats run={{ id: 'logged', mode: 'arena', task: 'Build', createdAt: 0, competitors: [competitor] }} />);
  expect(await screen.findByText(/Used unreported.*Expected ~\$0.37.*321 tokens/)).toBeTruthy();
  expect(screen.queryByText('gemini-test')).toBeNull();
  fireEvent.click(screen.getByText('Reveal'));
  expect(screen.getByText('gemini-test')).toBeTruthy();
  view.unmount();
});

it('toggles between balanced Grid (2x2 for four agents) and Row layout, and expands individual chats', () => {
  expect(arenaGridColumns(1)).toBe(1);
  expect(arenaGridColumns(2)).toBe(2);
  expect(arenaGridColumns(3)).toBe(3);
  expect(arenaGridColumns(4)).toBe(2);
  expect(arenaGridColumns(6)).toBe(3);

  const competitors = ['a', 'b', 'c', 'd'].map(name => ({
    name, command: name, worktreePath: '/arena/' + name, branch: null, sessionId: null,
  }));
  const view = render(<ArenaChats run={{ id: 'grid-four', mode: 'arena', task: 'Quad', createdAt: 0, competitors }} />);
  const container = view.container.querySelector('.arena-chats') as HTMLElement;
  expect(container.getAttribute('data-layout')).toBe('grid');
  expect(container.getAttribute('data-cols')).toBe('2');

  fireEvent.click(screen.getByRole('button', { name: 'Row' }));
  expect(container.getAttribute('data-layout')).toBe('row');

  fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
  expect(container.getAttribute('data-layout')).toBe('grid');

  fireEvent.click(screen.getAllByText('Expand')[1]);
  expect(container.getAttribute('data-layout')).toBe('single');
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(3);

  fireEvent.click(screen.getByText('Restore'));
  expect(container.getAttribute('data-layout')).toBe('grid');
  expect(view.container.querySelectorAll('section[hidden]')).toHaveLength(0);
  view.unmount();
});
