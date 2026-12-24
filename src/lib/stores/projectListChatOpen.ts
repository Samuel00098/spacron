import { writable } from '$lib/stores/storeCompat';

/**
 * Active chat layer state (project list chat and No Project chat). Kept apart
 * from `chatNavigation` so services (the chat notifier) can read it without
 * pulling in heavy workspace/store imports.
 */
export const projectListChat = writable<{ projectId: string; recordId: string } | null>(null);
export const standaloneChatOpen = writable<boolean>(false);
export const selectedStandaloneChatId = writable<string | null>(null);
/** A search result was opened: its chat finds this text once it is on screen. */
export const chatFindRequest = writable<{ recordId: string; query: string } | null>(null);
