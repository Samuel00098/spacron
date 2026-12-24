import { activeRemoteId, remoteConnections } from '$lib/stores/remoteWorkspace';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const projectState = vi.hoisted(() => ({
  read: vi.fn(async (_projectId: string, _root: string | null, _key: string): Promise<string | null> => null),
  write: vi.fn(async (_projectId: string, _key: string, _value: string): Promise<void> => {}),
}));

vi.mock('$lib/services/project-state', () => ({
  readProjectState: projectState.read,
  writeProjectState: projectState.write,
}));

import {
  __resetArenaStoreForTests,
  rankCompetitor,
  arenaState,
  arenaHistory,
  selectedArenaRun,
  preloadArenaHistory,
  deleteArenaRun,
  loadArena,
  parseArenaRuns,
  startArenaRun,
  startExploratoryRun,
} from './agentArena';
import { get } from '$lib/stores/storeCompat';

function deps() {
  return {
    random: () => 0.99,
    createWorktree: vi.fn(async ({ taskId }: { projectId: string; taskId: string; label: string }) => ({
      path: `/wt/${taskId}`,
      branch: `thread/${taskId}`,
      baseBranch: 'main',
      baseCommit: 'abc123',
      createdAt: 1,
    })),
    spawnAgent: vi.fn(async (_command: string, _options: unknown) => 42),
  };
}

beforeEach(() => {
  projectState.read.mockReset();
  projectState.read.mockResolvedValue(null);
  projectState.write.mockReset();
  __resetArenaStoreForTests();
});

describe('agent arena', () => {
  it('can draw all six three-agent orders, including a repeat', async () => {
    const agents = ['a','b','c'].map(model => ({ command: 'agy', name: 'Antigravity', model }));
    const orders = [];
    for (const first of [0, 0.5, 0.99, 0.99]) {
      for (const second of [0, 0.99]) {
        const random = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
        const { run } = await startArenaRun('p1', '/repo', { agents, task: 'Compare', confirmed: true }, { ...deps(), random });
        orders.push(run?.competitors.map(c => c.model).join(''));
      }
    }
    expect(new Set(orders)).toEqual(new Set(['abc','acb','bac','bca','cab','cba']));
    expect(orders.slice(-2)).toEqual(orders.slice(-4, -2));
  });

  it('saves places separately from shuffled seats and keeps the full task', async () => {
    const agents = ['a','b','c','d','e','f'].map(model => ({ command: 'agy', name: 'Antigravity', model }));
    const task = 'Build a dashboard for tracking sales by region';
    const { run } = await startArenaRun('p1', '/repo', { agents, task, confirmed: true }, deps());
    expect(run?.matchName).toBe('Dashboard Challenge');
    await Promise.all([rankCompetitor(run!, 5, 1), rankCompetitor(run!, 0, 2)]);
    await rankCompetitor(run!, 0, 1);
    const [saved] = parseArenaRuns(projectState.write.mock.calls.at(-1)![2]);
    expect(saved.ranks).toEqual([1,0,0,0,0,2]);
    expect(saved.task).toBe(task);
    expect(saved.competitors).toEqual(run?.competitors);
    await rankCompetitor(run!, 0, 0);
    expect(get(arenaHistory)[0].ranks).toEqual([0,0,0,0,0,2]);
  });

  it.each([2, 3, 4])('shuffles %i competitors before assigning and saving their numbers', async count => {
    const agents = ['a', 'b', 'c', 'd'].slice(0, count).map(model => ({ command: 'agy', name: 'Antigravity', model }));
    const d = { ...deps(), random: () => 0 };
    const { run } = await startArenaRun('p1', '/repo', { agents, task: 'Compare', confirmed: true }, d);
    const expected = ['b', 'c', 'd'].slice(0, count - 1).concat('a');
    expect(run?.competitors.map(c => c.model)).toEqual(expected);
    expect(agents[0].model).toBe('a');
    expected.forEach((model, i) => expect(d.spawnAgent).toHaveBeenNthCalledWith(i + 1, 'agy',
      expect.objectContaining({ model, competitorNumber: i + 1 })));
    const saved = parseArenaRuns(projectState.write.mock.calls[0][2]);
    expect(saved[0].competitors.map(c => c.model)).toEqual(expected);
  });

  it('starts nothing without explicit confirmation', async () => {
    const d = deps();
    const result = await startArenaRun(
      'p1',
      '/repo',
      {
        task: 'Fix the login redirect',
        agents: [
          { command: 'codex', name: 'Codex' },
          { command: 'claude', name: 'Claude Code' },
        ],
        confirmed: false,
      },
      d,
    );
    expect(result.run).toBeNull();
    expect(result.error).toContain('Confirm');
    expect(d.createWorktree).not.toHaveBeenCalled();
    expect(d.spawnAgent).not.toHaveBeenCalled();
  });

  it('requires at least two explicitly selected arena agents', async () => {
    const d = deps();
    const result = await startArenaRun(
      'p1',
      '/repo',
      { task: 'Compare fixes', agents: [{ command: 'codex', name: 'Codex' }], confirmed: true },
      d,
    );
    expect(result.run).toBeNull();
    expect(result.error).toContain('two');
    expect(d.spawnAgent).not.toHaveBeenCalled();
  });

  it.each(['empty', 'copy'] as const)('uses independent Arena folders for %s without Git', async placement => {
    const d = deps();
    const prepareArena = vi.fn(async (_id: string, _count: number, _source: string | null, _name?: string) =>
      ({ id: 'dedicated', root_path: 'C:/home/.spacron/scratch/arena', run_path: 'C:/home/.spacron/scratch/arena/2026-12-24-build-a-website-a1b2c3d4' }));
    const agents = ['codex', 'claude'].map(command => ({ name: command, command }));
    const { run } = await startArenaRun(placement === 'empty' ? '' : 'original', null,
      { task: 'Build a website', placement, agents, confirmed: true }, { ...d, prepareArena });
    expect(prepareArena).toHaveBeenCalledWith(run?.id, 2, placement === 'copy' ? 'original' : null, 'Build a website');
    expect(d.createWorktree).not.toHaveBeenCalled();
    for (const [i, agent] of agents.entries()) {
      expect(d.spawnAgent).toHaveBeenCalledWith(agent.command, expect.objectContaining({
        projectId: 'dedicated', worktreePath: `C:/home/.spacron/scratch/arena/2026-12-24-build-a-website-a1b2c3d4/${i + 1}`,
      }));
    }
    expect(projectState.write).toHaveBeenCalledWith('dedicated', 'arena.json', expect.any(String));
  });

  it('does not launch in the original folder if workspace setup fails', async () => {
    const d = deps();
    const agents = ['codex', 'claude'].map(command => ({ name: command, command }));
    const result = await startArenaRun('original', '/repo',
      { task: 'Build', placement: 'empty', agents, confirmed: true },
      { ...d, prepareArena: async () => { throw new Error('No space'); } });
    expect(result.error).toContain('No space');
    expect(d.spawnAgent).not.toHaveBeenCalled();
    expect(d.createWorktree).not.toHaveBeenCalled();
  });

  it('on a server, starts in its own folders, a copy or worktrees there, and remembers the project', async () => {
    const d = deps();
    const agents = ['codex', 'claude'].map(command => ({ name: command, command }));
    const input = { task: 'Build', confirmed: true, agents };
    expect((await startArenaRun('remote:box', '/srv/site', input, d)).error).toContain('Reconnect');
    remoteConnections.set([{ id: 'box', name: 'Box', url: 'ws://box', token: '' }]);
    activeRemoteId.set('box');
    try {
      for (const placement of ['git', 'copy'] as const) {
        expect((await startArenaRun('p1', '/repo', { ...input, placement }, d)).error).toContain('connected to a server');
      }
      expect(d.spawnAgent).not.toHaveBeenCalled();
      const shelf = '/srv/.spacron/scratch/arena';
      const prepareArena = vi.fn(async (_run: string, _count: number, _source: string | null) => ({ id: 'remote:box', root_path: shelf, run_path: `${shelf}/one` }));
      const empty = await startArenaRun('', null, { ...input, placement: 'empty' }, { ...d, prepareArena });
      expect(empty.run?.competitors.map(c => c.worktreePath)).toEqual([`${shelf}/one/1`, `${shelf}/one/2`]);
      expect(empty.run?.project).toBeUndefined();
      const copy = await startArenaRun('remote:box:tag', '/srv/site', { ...input, placement: 'copy' }, { ...d, prepareArena });
      expect(copy.run?.project).toEqual({ id: 'remote:box:tag', name: 'site' });
      expect(prepareArena.mock.calls.map(([, , source]) => source)).toEqual([null, '/srv/site']);
      expect(d.createWorktree).not.toHaveBeenCalled();
      const { run } = await startArenaRun('remote:box', '/srv/site', input, d);
      expect(d.createWorktree).toHaveBeenCalledTimes(2);
      expect(run?.project).toEqual({ id: 'remote:box', name: 'site' });
      expect(parseArenaRuns(JSON.stringify({ runs: [run] }))[0].project).toEqual(run?.project);
    } finally {
      activeRemoteId.set(null);
      remoteConnections.set([]);
    }
  });

  it('names the project of older worktree runs, and leaves empty runs without one', async () => {
    const run = (id: string, worktreePath: string) => ({ id, mode: 'arena', createdAt: 1, task: id, competitors: [1, 2].map(n => ({ name: 'Codex', command: 'codex', worktreePath: `${worktreePath}/${n}` })) });
    projectState.read.mockResolvedValue(JSON.stringify({ runs: [run('old', 'C:\\work\\site\\.spacron\\worktrees'), run('empty', '/home/a/.spacron/scratch/arena/x')] }));
    await preloadArenaHistory('p1');
    const projects = Object.fromEntries(get(arenaHistory).map(r => [r.id, r.project]));
    expect(projects).toEqual({ old: { id: 'p1', name: 'site' }, empty: undefined });
  });

  it('compares different models of one CLI and rejects repeated pairs', async () => {
    const d = deps();
    const agents = ['alpha', 'beta'].map(model => ({ command: 'codex', name: 'Codex', model }));
    const input = { task: 'Compare', confirmed: true, agents };
    await startArenaRun('p1', '/repo', { ...input, agents: [agents[0], agents[0]] }, d);
    expect(d.spawnAgent).not.toHaveBeenCalled();
    const { run } = await startArenaRun('p1', '/repo', input, d);
    expect(d.spawnAgent.mock.calls.map(([, opts]) => (opts as { model: string }).model)).toEqual(['alpha', 'beta']);
    expect(run?.competitors.map(c => c.model)).toEqual(['alpha', 'beta']);
  });

  it('spawns each selected agent in its own worktree when confirmed', async () => {
    const d = deps();
    const result = await startArenaRun(
      'p1',
      '/repo',
      {
        task: 'Fix the login redirect',
        agents: [
          { command: 'codex', name: 'Codex' },
          { command: 'claude', name: 'Claude Code' },
        ],
        confirmed: true,
      },
      d,
    );
    expect(result.error).toBeUndefined();
    expect(result.run?.competitors).toHaveLength(2);
    expect(d.createWorktree).toHaveBeenCalledTimes(2);
    expect(d.spawnAgent).toHaveBeenCalledTimes(2);
    expect(d.spawnAgent.mock.calls[0][0]).toBe('codex');
    expect(d.spawnAgent.mock.calls[1][0]).toBe('claude');
    expect(result.run?.competitors.every((competitor) => competitor.sessionId === 42)).toBe(true);
    expect(get(arenaState).runs).toHaveLength(1);
    expect(projectState.write).toHaveBeenCalledWith('p1', 'arena.json', expect.stringContaining('arena-'));
  });

  it('requires confirmation and one agent for an exploratory run', async () => {
    const d = deps();
    const unconfirmed = await startExploratoryRun(
      'p1',
      '/repo',
      { task: 'Explore the app', agent: { command: 'codex', name: 'Codex' }, confirmed: false },
      d,
    );
    expect(unconfirmed.run).toBeNull();
    expect(d.spawnAgent).not.toHaveBeenCalled();
    const noAgent = await startExploratoryRun(
      'p1',
      '/repo',
      { task: 'Explore the app', agent: null, confirmed: true },
      d,
    );
    expect(noAgent.run).toBeNull();
    const ok = await startExploratoryRun(
      'p1',
      '/repo',
      { task: 'Explore the app', agent: { command: 'codex', name: 'Codex' }, confirmed: true },
      d,
    );
    expect(ok.run?.mode).toBe('exploratory');
    expect(d.spawnAgent).toHaveBeenCalledTimes(1);
  });

  it('keeps the selected run across project changes and updates the sidebar on deletion', async () => {
    const agents = ['codex', 'claude'].map(command => ({ command, name: command }));
    const { run } = await startArenaRun('a', '/a', { task: 'Build', agents, confirmed: true }, deps());
    const saved = JSON.stringify({ runs: [run] });
    await loadArena('b', '/b');
    expect(get(selectedArenaRun)).toBe(run!.id);
    expect(get(arenaHistory).map(item => item.task)).toEqual(['Build']);
    __resetArenaStoreForTests();
    await loadArena('b', '/b');
    projectState.read.mockResolvedValue(saved);
    await preloadArenaHistory('a');
    expect(get(arenaState).projectId).toBe('b');
    expect(get(arenaHistory)[0].id).toBe(run!.id);
    await deleteArenaRun('a', run!.id, '/a');
    expect(get(arenaHistory)).toEqual([]);
  });

  it('sanitises persisted runs and loads them newest first', async () => {
    projectState.read.mockResolvedValue(
      JSON.stringify({
        runs: [
          {
            id: 'old',
            mode: 'arena',
            task: 'old',
            createdAt: 1,
            competitors: [{ command: 'codex', name: 'Codex', worktreePath: null, branch: null, sessionId: 1 }],
          },
          {
            id: 'new',
            mode: 'exploratory',
            task: 'new',
            createdAt: 5,
            competitors: [{ command: 'claude', name: 'Claude Code', worktreePath: '/wt', branch: 'b', sessionId: 2 }],
          },
          { id: 'bad', mode: 'other', task: 'x', competitors: [] },
        ],
      }),
    );
    const runs = await loadArena('p1', '/repo');
    expect(runs.map((run) => run.id)).toEqual(['new', 'old']);
    expect(parseArenaRuns('not json')).toEqual([]);
  });
});
