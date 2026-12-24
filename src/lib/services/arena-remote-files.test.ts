// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { readRemoteArenaFile, remoteArenaPage } from './arena-remote-files';

const files: Record<string, string> = {
  '/srv/run/1/dist/index.html': '<link rel="stylesheet" href="/app.css"><img src="dog.png"><script src="app.js"></script>',
  '/srv/run/1/dist/app.css': 'body{color:red}',
  '/srv/run/1/dist/app.js': 'window.ran = 1',
  '/srv/run/1/dist/dog.png': 'png',
};
vi.mock('./backend', () => ({
  backendInvoke: async (cmd: string, { path }: { path: string }) => {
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
