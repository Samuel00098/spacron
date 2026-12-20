// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { bundleArenaPage } from './arena-phone-preview';

it('embeds local scripts, styles and images without executing output on desktop', async () => {
  const read = vi.fn(async (path: string) => {
    if (path === 'dist/assets/style.css') return { kind: 'text' as const, text: 'body{background:url(../icon.png)}' };
    if (path === 'dist/icon.png') return { kind: 'image' as const, uri: 'data:image/png;base64,YQ==' };
    if (path === 'dist/main.js') return { kind: 'text' as const, text: 'document.title="ran"' };
    throw new Error(path);
  });
  const html = await bundleArenaPage('dist/index.html',
    '<link rel="stylesheet" href="/assets/style.css"><script defer src="./main.js?v=1"></script><body class="demo"><img src="icon.png">', read);
  expect(html).toContain('body class="demo"');
  expect(html.match(/data:image/g)).toHaveLength(2);
  expect(html).toContain('document.title="ran"');
  expect(document.title).not.toBe('ran');
  expect(read).toHaveBeenCalledTimes(3);
});

it('ignores remote URLs, hidden files and unsupported extensions', async () => {
  const read = vi.fn();
  await bundleArenaPage('index.html', '<img src="//outside.test/a.png"><script src=".git/a.js"></script><script src="private.txt"></script>', read);
  expect(read).not.toHaveBeenCalled();
});
