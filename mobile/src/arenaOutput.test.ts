import { expect, it, vi } from 'vitest';
import { initialOutput, type ArenaFileResult } from './arenaOutput';

function dir(...names: string[]): ArenaFileResult {
  return { kind: 'folder', entries: names.map(name => ({ name, folder: !name.includes('.') })) };
}

it('opens the root index first and keeps a plain folder browsable', async () => {
  const read = vi.fn();
  expect(await initialOutput(dir('build', 'Index.html'), read)).toBe('Index.html');
  expect(await initialOutput(dir('README.md'), read)).toBe('');
  expect(read).not.toHaveBeenCalled();
});

it('looks through build folders and tolerates an unreadable one', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(dir('index.htm'));
  expect(await initialOutput(dir('dist', 'out', 'demo.html'), read)).toBe('out/index.htm');
  expect(await initialOutput(dir('demo.html', 'cover.png'), read)).toBe('demo.html');
  expect(await initialOutput(dir('cover.png'), read)).toBe('cover.png');
});
