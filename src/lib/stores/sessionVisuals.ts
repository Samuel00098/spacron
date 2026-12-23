/**
 * Per-pane inline visuals folder mapping (`$SPACRON_CHAT_VISUALS_DIR` and the
 * local HTTP URL its pages are served under).
 *
 * Kept in its own leaf store (re-exported by `terminal.ts`) so both terminal
 * panes and structured chats share one reactive map without pulling the full
 * terminal store into structured-chat modules or partial test mocks.
 */
import { writable } from '$lib/stores/storeCompat';

export type ChatVisualsSpot = { key?: string; dir: string; baseUrl: string };

const sessionVisuals = new Map<number, ChatVisualsSpot>();
export const sessionVisualsStore = writable<Record<number, ChatVisualsSpot>>({});

export function getSessionVisuals(id: number): ChatVisualsSpot | null {
  return sessionVisuals.get(id) ?? null;
}

export function setSessionVisuals(id: number, spot: ChatVisualsSpot | null): void {
  const prev = sessionVisuals.get(id) ?? null;
  if (spot) sessionVisuals.set(id, spot);
  else sessionVisuals.delete(id);
  if (prev === spot || (prev && spot && prev.dir === spot.dir && prev.baseUrl === spot.baseUrl && prev.key === spot.key)) return;
  sessionVisualsStore.update((all) => {
    const next = { ...all };
    if (spot) next[id] = spot;
    else delete next[id];
    return next;
  });
}

export function clearSessionVisualsForTests(): void {
  sessionVisuals.clear();
  sessionVisualsStore.set({});
}
