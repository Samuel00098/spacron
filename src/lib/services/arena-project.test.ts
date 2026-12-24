import { expect, it, vi } from 'vitest';
import { arenaHistoryId, prepareArenaProject, prepareServerArena } from './arena-project';

const invoke = vi.hoisted(() => vi.fn());
const backendInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('./backend', () => ({ backendInvoke }));

it.each([null, 'source'])('creates Arena folders without opening a project (source %s)', async sourceId => {
  const folder = { id: 'dedicated', root_path: '/home/test/.spacron/scratch/arena', run_path: '/home/test/.spacron/scratch/arena/2026-12-24-hello-12345678' };
  invoke.mockReset().mockResolvedValueOnce(folder);
  expect(await prepareArenaProject('arena-test', 2, sourceId)).toEqual(folder);
  expect(invoke.mock.calls).toEqual([['arena_prepare_folders', { run: 'arena-test', count: 2, sourceId }]]);
});

it('forwards optional match name for dated scratch folders', async () => {
  const folder = { id: 'dedicated', root_path: '/home/test/.spacron/scratch/arena', run_path: '/home/test/.spacron/scratch/arena/2026-12-24-landing-page-12345678' };
  invoke.mockReset().mockResolvedValueOnce(folder);
  expect(await prepareArenaProject('arena-test', 2, null, '  Landing Page  ')).toEqual(folder);
  expect(invoke.mock.calls).toEqual([['arena_prepare_folders', { run: 'arena-test', count: 2, sourceId: null, name: 'Landing Page' }]]);
});

it('never falls back to a project-opening command on an older daemon', async () => {
  invoke.mockReset().mockRejectedValueOnce(new Error('Unknown RPC command: arena_prepare_folders'));
  await expect(prepareArenaProject('arena-test', 2, null)).rejects.toThrow('Restart');
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('looks up history without creating or opening any folder', async () => {
  invoke.mockReset().mockResolvedValueOnce('dedicated');
  expect(await arenaHistoryId()).toBe('dedicated');
  expect(invoke.mock.calls).toEqual([['arena_history_id']]);
});

it('makes the folders on the connected server, and says when that server is too old', async () => {
  const made = { root_path: '/srv/.spacron/scratch/arena', run_path: '/srv/.spacron/scratch/arena/one' };
  invoke.mockReset();
  backendInvoke.mockResolvedValueOnce(made).mockRejectedValueOnce('unsupported remote command: arena_prepare_folders');
  expect(await prepareServerArena('box', 2, '/srv/site', 'Site')).toEqual({ ...made, id: 'remote:box' });
  expect(backendInvoke).toHaveBeenCalledWith('arena_prepare_folders', { count: 2, source: '/srv/site', name: 'Site' });
  await expect(prepareServerArena('box', 2, null, 'Site')).rejects.toThrow('older Spacron');
  expect(invoke).not.toHaveBeenCalled();
});
