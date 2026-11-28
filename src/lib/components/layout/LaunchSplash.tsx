import { useEffect, useState } from 'react';
import { get } from '$lib/stores/storeCompat';
import { appearance } from '$lib/stores/settings';
import './LaunchSplash.css';

const EXIT_MS = 240;
const MIN_COVER_MS = 2000 - EXIT_MS;
const MAX_COVER_MS = 3000;

// The saved appearance is available before the app applies theme classes.
function resolveScheme(): 'dark' | 'light' {
  const mode = get(appearance);
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches === false ? 'light' : 'dark';
}

export default function LaunchSplash({ workspaceReady }: { workspaceReady: boolean }) {
  const [scheme] = useState(resolveScheme);
  const [minimumElapsed, setMinimumElapsed] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  const [timedOut, setTimedOut] = useState(false);
  const [done, setDone] = useState(false);
  const exiting = (workspaceReady && minimumElapsed) || timedOut;

  useEffect(() => {
    // Drop the pre-script background from index.html once the cover is present.
    document.documentElement.style.removeProperty('background');
    const timeout = window.setTimeout(() => setTimedOut(true), MAX_COVER_MS);
    return () => window.clearTimeout(timeout);
  }, []);

  useEffect(() => {
    if (minimumElapsed) return;
    const timeout = window.setTimeout(() => setMinimumElapsed(true), MIN_COVER_MS);
    return () => window.clearTimeout(timeout);
  }, [minimumElapsed]);

  useEffect(() => {
    if (!exiting) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setDone(true);
      return;
    }
    const timeout = window.setTimeout(() => setDone(true), EXIT_MS);
    return () => window.clearTimeout(timeout);
  }, [exiting]);

  if (done) return null;

  return (
    <div
      className={`launch-splash launch-splash--${scheme}${exiting ? ' is-exit' : ''}`}
      data-tauri-drag-region
      aria-hidden="true"
    >
      <div className="launch-splash-lockup">
        <span className="launch-splash-mark" />
        <span className="launch-splash-word">pacron</span>
      </div>
    </div>
  );
}
