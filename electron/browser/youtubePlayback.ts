import type { WebContents } from 'electron';

function watchId(url: string): string | null {
  if (!url.startsWith('https://www.youtube.com/watch?')) return null;
  return new URL(url).searchParams.get('v');
}

// Read only the player, since the page title and description can already
// belong to the next video. Unknown player states must never trigger a reload.
const playingId = `(() => {
  const player = document.getElementById('movie_player');
  const video = player?.querySelector('video');
  if (!video || video.paused || video.ended || video.readyState < 3 ||
      player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) return null;
  return player.getVideoData?.()?.video_id ?? null;
})()`;

export function watchYouTubeSwitches(wc: WebContents, active: () => boolean): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let selected = watchId(wc.getURL());
  const cancel = () => {
    clearTimeout(timer);
    revision++;
  };
  wc.once('destroyed', cancel);
  wc.on('did-navigate', (_event, url) => {
    cancel();
    selected = watchId(url);
  });
  wc.on('did-navigate-in-page', (_event, url, mainFrame) => {
    if (!mainFrame) return;
    const target = watchId(url);
    if (target === selected) return;
    selected = target;
    cancel();
    if (!target || !active()) return;
    const current = revision;
    const valid = () => current === revision && !wc.isDestroyed() && active() &&
      watchId(wc.getURL()) === target && !wc.isLoadingMainFrame();
    const check = async (previous?: string) => {
      if (!valid()) return;
      try {
        const playing: unknown = await wc.executeJavaScript(playingId);
        if (!valid() || typeof playing !== 'string' || !playing || playing === target) return;
        if (!previous) timer = setTimeout(() => void check(playing), 1500);
        else if (previous === playing) wc.reload();
      } catch {
        // The document or player may be gone while the check is in flight.
      }
    };
    timer = setTimeout(() => void check(), 1000);
  });
}
