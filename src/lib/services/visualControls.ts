const VISUAL_PREFIX = 'spacron.visual.';
const SAFE_KEY_RE = /^[A-Za-z0-9-]{1,64}$/;

export function isSafeVisualsKey(key: unknown): key is string {
  return typeof key === 'string' && SAFE_KEY_RE.test(key);
}

/** Extract the stable folder key from a `ChatVisualsSpot` returned by the backend. */
export function visualsKeyFromSpot(spot: { key?: string; baseUrl?: string } | null | undefined): string | null {
  if (!spot) return null;
  if (isSafeVisualsKey(spot.key)) return spot.key;
  const segment = spot.baseUrl?.split('/').at(-2);
  return isSafeVisualsKey(segment) ? segment : null;
}

// Persist bounded selections only. Never use the temporary URL or secret as a key.
export function visualKey(folder: string, file: string) {
  return VISUAL_PREFIX + folder + '/' + file;
}

/** Forget every saved control state belonging to a deleted chat's visuals folder. */
export function deleteControlsForFolder(folder: string | null | undefined) {
  if (!isSafeVisualsKey(folder)) return;
  try {
    const prefix = VISUAL_PREFIX + folder + '/';
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) doomed.push(k);
    }
    for (const k of doomed) localStorage.removeItem(k);
  } catch { /* Storage unavailable. */ }
}

function valid(value: unknown): value is (boolean | number)[] {
  return Array.isArray(value) && value.length <= 128 &&
    value.every(v => typeof v === 'boolean' || Number.isFinite(v));
}

export function readControls(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return valid(value) ? value : null;
  } catch { return null; }
}

export function saveControls(key: string, controls: unknown) {
  if (!valid(controls)) return;
  try {
    const serialized = JSON.stringify(controls);
    if (localStorage.getItem(key) === serialized) return;
    localStorage.setItem(key, serialized);
    window.dispatchEvent(new CustomEvent('spacron:visual-controls', { detail: key }));
  } catch { /* Controls remain usable when storage is unavailable. */ }
}
