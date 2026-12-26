import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { watchYouTubeSwitches } from './youtubePlayback';

function fixture() {
  vi.useFakeTimers();
  const watch = 'https://www.youtube.com/watch?v=';
  let url = watch + 'old';
  const state = { playing: 'old', active: true, ad: false, paused: false };
  const player = {
    querySelector: () => ({ paused: state.paused, readyState: 4 }),
    classList: { contains: () => state.ad },
    getVideoData: () => ({ video_id: state.playing }),
  };
  const wc = Object.assign(new EventEmitter(), {
    getURL: () => url, isDestroyed: () => false, isLoadingMainFrame: () => false,
    reload: vi.fn(),
    executeJavaScript: vi.fn(async (script: string) =>
      new Function('document', 'return ' + script)({ getElementById: () => player })),
  });
  watchYouTubeSwitches(wc as unknown as WebContents, () => state.active);
  function select(id: string) {
    url = watch + id;
    wc.emit('did-navigate-in-page', {}, url, true);
  }
  return { wc, state, select };
}

afterEach(() => vi.useRealTimers());

it('refreshes the selected video once only after two persistent mismatches', async () => {
  const { wc, select } = fixture();
  select('new');
  await vi.advanceTimersByTimeAsync(2499);
  expect(wc.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  wc.emit('did-navigate', {}, wc.getURL());
  select('new');
  await vi.advanceTimersByTimeAsync(5000);
  expect(wc.reload).toHaveBeenCalledOnce();
});

it.each(['caught up', 'ad', 'paused', 'background', 'destroyed', 'another selection'])(
  'leaves playback alone when %s', async reason => {
    const { wc, state, select } = fixture();
    select('new');
    await vi.advanceTimersByTimeAsync(1100);
    if (reason === 'caught up') state.playing = 'new';
    if (reason === 'ad') state.ad = true;
    if (reason === 'paused') state.paused = true;
    if (reason === 'background') state.active = false;
    if (reason === 'destroyed') wc.emit('destroyed');
    if (reason === 'another selection') { select('third'); state.playing = 'third'; }
    await vi.advanceTimersByTimeAsync(4000);
    expect(wc.reload).not.toHaveBeenCalled();
  },
);

it('does not inspect subframes or other sites', async () => {
  const { wc } = fixture();
  wc.emit('did-navigate-in-page', {}, 'https://www.youtube.com/watch?v=other', false);
  wc.emit('did-navigate-in-page', {}, 'https://example.org/watch?v=other', true);
  await vi.advanceTimersByTimeAsync(4000);
  expect(wc.executeJavaScript).not.toHaveBeenCalled();
});
