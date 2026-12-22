import { writable } from '$lib/stores/storeCompat';

/**
 * Active chat layer state (project list chat and No Project chat). Kept apart
 * from `chatNavigation` so services (the chat notifier) can read it without
 * pulling in heavy workspace/store imports.
 */
export const projectListChat = writable<{ projectId: string; recordId: string } | null>(null);
export const standaloneChatOpen = writable<boolean>(false);
export const selectedStandaloneChatId = writable<string | null>(null);
