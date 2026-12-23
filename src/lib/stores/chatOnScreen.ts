import { writable } from './storeCompat';

/** The chat the right sidebar belongs to right now. Null until the shell has said. */
export const chatOnScreen = writable<{ chatId: string | null; projectId: string | null } | null>(null);

/** Set when Preview was switched on for a page nobody should see yet. The shell takes it back. */
export const previewOpenedBehind = { current: false };
