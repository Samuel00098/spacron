// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { openRemoteArenaPage, readRemoteArenaFile, remoteArenaPage } from './arena-remote-files';
import { activeRemoteId, remoteConnections } from '$lib/stores/remoteWorkspace';

const invoke = vi.hoisted(() => vi.fn());
const stopped = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const files: Record<string, string> = {
  '/srv/run/1/dist/index.html': '<link rel="stylesheet" href="/app.css"><img src="dog.png"><script src="app.js"></script>',
  '/srv/run/1/dist/app.css': 'body{color:red}',
  '/srv/run/1/dist/app.js': 'window.ran = 1',
  '/srv/run/1/dist/dog.png': 'png',
};
vi.mock('./backend', () => ({
  backendInvoke: async (cmd: string, { path, key }: { path: string; key?: string }) => {
    if (cmd === 'arena_preview_start') return ['http://127.0.0.1:4100/?arena=abc', 'abc'];
    if (cmd === 'arena_preview_stop') return stopped(key);
    if (cmd === 'fs_read_binary') {
      if (!(path in files)) throw new Error('No such file');
      return [...new TextEncoder().encode(files[path])];
    }
    const names = new Map<string, boolean>();
    for (const file of Object.keys(files)) {
      if (!file.startsWith(path + '/')) continue;
      const [name, ...rest] = file.slice(path.length + 1).split('/');
      names.set(name, rest.length > 0);
    }
    return [...names].map(([name, is_dir]) => ({ name, is_dir }));
  },
}));

it('bundles a page on the server with its styles, scripts and images', async () => {
  for (const folder of ['/srv/run/1', '/srv/elsewhere']) {
    const page = await remoteArenaPage(folder, '/srv/run/1/dist/index.html');
    expect(page).toContain('body{color:red}');
    expect(page).toContain('window.ran = 1');
    expect(page).toContain('data:image/png;base64,' + btoa('png'));
  }
});

it('lists folders and refuses paths that leave the output folder', async () => {
  expect(await readRemoteArenaFile('/srv/run/1', '')).toEqual({ kind: 'folder', entries: [{ name: 'dist', folder: true }] });
  expect(await readRemoteArenaFile('/srv/run/1', 'dist/app.css')).toEqual({ kind: 'text', text: 'body{color:red}' });
  for (const path of ['../2/x', '/etc/passwd', 'a\\..\\b']) await expect(readRemoteArenaFile('/srv/run/1', path)).rejects.toThrow('Invalid');
});

it('brings a page the server serves through a tunnel, and closes both ends', async () => {
  remoteConnections.set([{ id: 'box', name: 'Box', url: 'ws://box', token: 't' }]);
  activeRemoteId.set('box');
  try {
    invoke.mockResolvedValueOnce(5200).mockResolvedValue(undefined);
    const page = await openRemoteArenaPage('/srv/run/1/dist/index.html');
    expect(page.url).toBe('http://127.0.0.1:5200/?arena=abc');
    expect(invoke).toHaveBeenCalledWith('remote_tunnel_forward', expect.objectContaining({ remotePort: 4100 }));
    page.stop();
    expect(stopped).toHaveBeenCalledWith('abc');
    expect(invoke).toHaveBeenLastCalledWith('remote_tunnel_close', expect.objectContaining({ remotePort: 4100 }));

    stopped.mockClear();
    invoke.mockReset().mockRejectedValueOnce(new Error('No tunnel')).mockResolvedValue(undefined);
    await expect(openRemoteArenaPage('/srv/run/1/dist/index.html')).rejects.toThrow('No tunnel');
    expect(stopped).toHaveBeenCalledWith('abc');
  } finally {
    activeRemoteId.set(null);
    remoteConnections.set([]);
  }
});
