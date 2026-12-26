import { expect, it, vi } from 'vitest';
import { approvalHtml, dialogColors, extensionName } from './extensionApproval';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({}));

it('resolves translated names case-insensitively and falls back when a locale is missing', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'approval-'));
  try {
    const manifest = { name: '__MSG_extensionName__', default_locale: 'fr', version: '2.2.12' };
    expect(await extensionName(directory, manifest, 'id')).toBe('id');
    const folder = path.join(directory, '_locales', 'fr');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'messages.json'), JSON.stringify({ extensionname: { message: 'LumiList' } }));
    expect(await extensionName(directory, manifest, 'id')).toBe('LumiList');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

it('escapes untrusted text, highlights broad access and groups duplicate sites', () => {
  const html = approvalHtml({ name: 'test', version: '1', permissions: ['bookmarks', 'https://*/*'],
    host_permissions: ['https://*/*'], content_scripts: [{ matches: ['http://*/*'] }] },
    '<a href="bad">', 'id', '');
  expect(html).not.toContain('<a href="bad">');
  expect(html).toContain('&lt;a href=');
  expect(html.split('https://*/*')).toHaveLength(2);
  expect(html).toContain('http://*/*');
  expect(html).toContain('Requests access across websites');
  expect(html).toContain('Bookmark features');
  expect(html).toContain('<span>bookmarks</span>');
});

it('uses app colors for light surfaces and custom actions, accepting only known color tokens', () => {
  const colors = dialogColors({
    'surface-menu': '#efefef', 'button-bg': '#2366cc', 'button-text': '#ffffff',
    'bg-hover': 'rgba(0, 0, 0, 0.05)', border: 'red;</style>', unexpected: '#123456',
  });
  const html = approvalHtml({ name: 'Fixture', version: '1' }, 'Fixture', 'id', '', colors);
  expect(html).toContain('--surface-menu:#efefef');
  expect(html).toContain('--button-bg:#2366cc');
  expect(html).toContain('--bg-hover:rgba(0, 0, 0, 0.05)');
  expect(html).not.toContain('red;</style>');
  expect(html).not.toContain('unexpected');
});
