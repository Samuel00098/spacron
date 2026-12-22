import { writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

const OPEN_KEY = 'spacron_subagent_open_in';
export const subagentOpenIn = writable<'side' | 'main'>(loadJson<string>(OPEN_KEY, 'side') === 'main' ? 'main' : 'side');
subagentOpenIn.subscribe((value) => {
  try {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify(value));
  } catch { /* Keep the in-memory preference. */ }
});

const KEY = 'spacron_auto_close_completed_subagents';

export const autoCloseCompletedSubagents = writable(loadJson<boolean>(KEY, false) === true);

autoCloseCompletedSubagents.subscribe((enabled) => {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(KEY, JSON.stringify(enabled));
  } catch { /* The preference still works for this launch. */ }
});
