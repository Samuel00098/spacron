import { writable } from './storeCompat';

// Shared without importing the Bots service into the project browser.
export const arenaOpen = writable(false);
