/**
 * Prevents the hidden Dash engine page (`dash.html`) from ever overwriting
 * main-window `localStorage` keys when shared stores load and subscribe.
 *
 * Dash reads every key freely (settings, custom voice choices, etc.), but may
 * only write or remove keys it owns. Installed before any app module imports
 * in `src/dash.ts`.
 */
import { APP_PAGE } from './page';

const DASH_WRITABLE_EXACT = new Set([
  'spacron_agent_pill',
  'spacron_agent_pill_spot',
  'spacron_computer_agent_ready',
]);

const DASH_WRITABLE_PREFIXES = [
  'spacron_dash_',
  'spacron_chat_draft_',
  'spacron_structured_inflight_',
];

export function isDashWritableStorageKey(key: string): boolean {
  return DASH_WRITABLE_EXACT.has(key)
    || DASH_WRITABLE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

let installed = false;

/**
 * Wrap `Storage.prototype.setItem` / `removeItem` / `clear` on the `dash` page
 * so writes to main-owned keys are silently dropped instead of racing with the
 * main window. Returns a restore function for tests.
 */
export function installDashStorageGuard(force = false): () => void {
  if (installed || (!force && APP_PAGE !== 'dash')) return () => {};
  if (typeof window === 'undefined' || !window.localStorage) return () => {};
  const ls = window.localStorage;
  const proto = Object.getPrototypeOf(ls) as Storage | null;
  const target = proto && typeof proto.setItem === 'function' ? proto : ls;
  const origSetItem = target.setItem;
  const origRemoveItem = target.removeItem;
  const origClear = target.clear;

  installed = true;
  target.setItem = function guardedSetItem(this: Storage, key: string, value: string): void {
    if (this === ls && !isDashWritableStorageKey(String(key))) return;
    origSetItem.call(this, key, value);
  };
  target.removeItem = function guardedRemoveItem(this: Storage, key: string): void {
    if (this === ls && !isDashWritableStorageKey(String(key))) return;
    origRemoveItem.call(this, key);
  };
  target.clear = function guardedClear(this: Storage): void {
    if (this === ls) return;
    origClear.call(this);
  };

  return () => {
    target.setItem = origSetItem;
    target.removeItem = origRemoveItem;
    target.clear = origClear;
    installed = false;
  };
}
