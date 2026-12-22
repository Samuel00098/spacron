import { writable } from './storeCompat';

// Shared without importing the Bots service into the project browser or notifier.
export const arenaOpen = writable(false);
export const botsOpen = writable(false);
