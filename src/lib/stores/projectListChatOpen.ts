import { writable } from '$lib/stores/storeCompat';

/**
 * The project list chat shown in the chat layer, if any. Kept apart from
 * `chatNavigation` so services (the chat notifier) can read it without that
 * module's imports.
 */
export const projectListChat = writable<{ projectId: string; recordId: string } | null>(null);
