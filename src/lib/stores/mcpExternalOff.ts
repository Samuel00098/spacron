import { writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

export type SavedExternalServers = Record<string, { name: string; summary: string; saved: string }>;

// Deliberately not a `forge_` or `spacron_` key: "reset application state"
// clears those, and these are the only copy of entries taken out of agents'
// own config files.
const STORAGE_KEY = 'mcp-external-off';

/** Entries Settings > MCP has switched off, kept so they can be put back. */
export const mcpExternalOff = writable<SavedExternalServers>(loadJson<SavedExternalServers>(STORAGE_KEY, {}));

let first = true;
mcpExternalOff.subscribe((value) => {
  if (first) { first = false; return; }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch {}
});
