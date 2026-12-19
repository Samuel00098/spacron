import { expect, it, vi } from 'vitest';
import { prepareArenaProject } from './arena-project';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/home/test' }));

const root_path = '/home/test/Spacron Arena';
const missing = new Error("RPC 'workspace_prepare_arena': Unknown RPC command: workspace_prepare_arena");

it.each([true, false])('supports older daemons with a new or existing workspace (new=%s)', async fresh => {
  invoke.mockReset().mockRejectedValueOnce(missing);
  if (fresh) invoke.mockResolvedValueOnce({ root_path }).mockResolvedValueOnce([]);
  else invoke.mockRejectedValueOnce(new Error('already exists here')).mockResolvedValueOnce({ root_path })
    .mockResolvedValueOnce([{ name: '.arena-workspace', is_dir: false }]).mockResolvedValueOnce('Spacron Arena v1');
  await prepareArenaProject('arena-test', 2, null);
  for (const i of [1, 2]) expect(invoke).toHaveBeenCalledWith('fs_create_dir', { path: root_path + '/arena-test/' + i });
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'fs_write_file')).toHaveLength(fresh ? 1 : 0);
});

it('does not substitute empty folders for a copy or retry real backend errors', async () => {
  invoke.mockReset().mockRejectedValueOnce(missing).mockRejectedValueOnce(new Error('No space'));
  await expect(prepareArenaProject('arena-test', 2, 'source')).rejects.toThrow('updated Spacron backend');
  await expect(prepareArenaProject('arena-test', 2, null)).rejects.toThrow('No space');
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('restores a missing marker for a previous two-competitor workspace', async () => {
  invoke.mockReset().mockRejectedValueOnce(missing).mockRejectedValueOnce(new Error('already exists here'))
    .mockResolvedValueOnce({ root_path }).mockResolvedValueOnce([{ name: 'arena-abcdefgh-abcde', is_dir: true }])
    .mockResolvedValueOnce(['1', '2'].map(name => ({ name, is_dir: true })));
  await prepareArenaProject('arena-next', 2, null);
  expect(invoke).not.toHaveBeenCalledWith('fs_read_file', expect.anything());
  expect(invoke).toHaveBeenCalledWith('fs_write_file_checked', {
    path: root_path + '/.arena-workspace', content: 'Spacron Arena v1', expectedContent: null,
  });
});

it('leaves an unrelated unmarked folder untouched', async () => {
  invoke.mockReset().mockRejectedValueOnce(missing).mockRejectedValueOnce(new Error('already exists here'))
    .mockResolvedValueOnce({ root_path }).mockResolvedValueOnce([{ name: 'photos', is_dir: true }]);
  await expect(prepareArenaProject('arena-next', 2, null)).rejects.toThrow('not a recognized Arena');
  expect(invoke).toHaveBeenCalledTimes(4);
});
