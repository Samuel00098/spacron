import { expect, it, vi } from 'vitest';
import { arenaHistoryId, prepareArenaProject } from './arena-project';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

it.each([null, 'source'])('creates Arena folders without opening a project (source %s)', async sourceId => {
  const folder = { id: 'dedicated', root_path: '/home/test/Spacron Arena' };
  invoke.mockReset().mockResolvedValueOnce(folder);
  expect(await prepareArenaProject('arena-test', 2, sourceId)).toEqual(folder);
  expect(invoke.mock.calls).toEqual([['arena_prepare_folders', { run: 'arena-test', count: 2, sourceId }]]);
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
