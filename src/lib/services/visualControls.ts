// Persist bounded selections only. Never use the temporary URL or secret as a key.
export function visualKey(folder: string, file: string) {
  return 'spacron.visual.' + folder + '/' + file;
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
