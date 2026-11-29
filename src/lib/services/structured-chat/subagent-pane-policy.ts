import { writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

const KEY = 'spacron_auto_close_completed_subagents';

export const autoCloseCompletedSubagents = writable(loadJson<boolean>(KEY, false) === true);

autoCloseCompletedSubagents.subscribe((enabled) => {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(KEY, JSON.stringify(enabled));
  } catch { /* The preference still works for this launch. */ }
});
