// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { releaseHighlights } from '../../src/lib/services/release-notes';
import { checkForAppUpdate } from './updater';

const checkForUpdates = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '6.0.7' } }));
vi.mock('electron-updater', () => ({ autoUpdater: { checkForUpdates } }));

function check(releaseNotes?: unknown) {
  checkForUpdates.mockResolvedValue({ updateInfo: { version: '6.0.8', releaseNotes } });
  return checkForAppUpdate();
}

afterEach(() => vi.unstubAllGlobals());

it('uses embedded Markdown, GitHub lists and matching version entries without a request', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  for (const notes of ['- **Changes**', '<ul><li><strong>Changes</strong></li></ul>',
    [{ version: '6.0.9', note: '- Other' }, { version: '6.0.8', note: '- **Changes**' }]]) {
    expect(releaseHighlights((await check(notes)).body).items[0].title).toBe('Changes');
  }
  expect(request).not.toHaveBeenCalled();
});

it.each([undefined, '', '<p>See the changelog for what is new in this release.</p>'])(
  'fetches the exact release for missing highlights (%s)', async notes => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      tag_name: 'v6.0.8', body: '- **Worktrees** Pick a branch.',
    }) });
    vi.stubGlobal('fetch', request);
    const update = await check(notes);
    expect(request).toHaveBeenCalledWith(
      'https://api.github.com/repos/Samuel00098/spacron-releases/releases/tags/v6.0.8',
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(releaseHighlights(update.body).items).toEqual([{ title: 'Worktrees', text: 'Pick a branch.' }]);
  },
);

it('keeps the update available on timeout, rate limiting, invalid JSON or a different tag', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ ok: false, status: 403 })
    .mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('invalid'); } })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ tag_name: 'v6.0.9', body: '- Wrong' }) }));
  for (let i = 0; i < 4; i++) {
    expect(await check()).toMatchObject({ available: true, version: '6.0.8', body: '' });
  }
});
