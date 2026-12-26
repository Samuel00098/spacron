/**
 * Inline visuals (`::spacron-visual{file="…"}`) for structured chats.
 *
 * A terminal-backed agent gets `$SPACRON_CHAT_VISUALS_DIR` from the launcher
 * that starts its PTY. A structured chat starts no PTY, so it asks the same
 * backend for a folder (`commands/chat_visuals.rs`) and passes the variable to
 * the agent's own process; the reply is then rendered with `ChatVisual`.
 *
 * Each chat's folder key is saved on its `StructuredSessionRecord` and bound
 * to its active pane here, so reopening, resuming, switching agents, or
 * restarting Spacron serves the same saved pages.
 */
import { invoke } from '@tauri-apps/api/core';
import {
  clearSessionVisualsForTests,
  getSessionVisuals,
  sessionVisualsStore,
  setSessionVisuals,
  type ChatVisualsSpot,
} from '$lib/stores/sessionVisuals';
import { useStore } from '$lib/react/useStore';
import { deleteControlsForFolder, isSafeVisualsKey, visualsKeyFromSpot } from '$lib/services/visualControls';

/** Desired persistent visuals folder key bound to a pane by the session store. */
const paneVisualsKeys = new Map<number, string>();
/** In-flight `chat_visuals_prepare` calls keyed by `paneId:key` so concurrent starts share one IPC call. */
const pendingPreparations = new Map<string, Promise<ChatVisualsSpot | null>>();

/** The visuals folder this chat's agent was started with, if any. */
export function structuredVisualsSpot(sessionId: number): ChatVisualsSpot | null {
  return getSessionVisuals(sessionId);
}

/** Reactive visuals folder for a chat or terminal pane (updates when async hydration finishes). */
export function useSessionVisuals(sessionId: number): ChatVisualsSpot | null {
  const spots = useStore(sessionVisualsStore);
  return spots[sessionId] ?? getSessionVisuals(sessionId);
}

/** The folder key currently known for `sessionId` (bound key or prepared spot). */
export function structuredVisualsKey(sessionId: number): string | null {
  return paneVisualsKeys.get(sessionId) ?? visualsKeyFromSpot(getSessionVisuals(sessionId));
}

/** Remember which saved folder key belongs to `sessionId` before its agent starts. */
export function bindStructuredVisualsKey(sessionId: number, key: string | null | undefined): void {
  if (isSafeVisualsKey(key)) {
    paneVisualsKeys.set(sessionId, key);
  } else {
    paneVisualsKeys.delete(sessionId);
  }
}

/** Drop ephemeral pane-to-visuals bindings when a pane detaches (files on disk stay). */
export function unbindStructuredVisualsPane(sessionId: number): void {
  paneVisualsKeys.delete(sessionId);
  setSessionVisuals(sessionId, null);
}

/**
 * Prepare (or reuse) the visuals spot for `sessionId` under `key` so saved
 * visuals render immediately, even before the agent process starts.
 */
export async function hydrateStructuredVisuals(sessionId: number, key: string | null | undefined): Promise<ChatVisualsSpot | null> {
  if (!isSafeVisualsKey(key)) return null;
  paneVisualsKeys.set(sessionId, key);
  const existing = getSessionVisuals(sessionId);
  if (existing && visualsKeyFromSpot(existing) === key) return existing;

  const inflightKey = `${sessionId}:${key}`;
  const inflight = pendingPreparations.get(inflightKey);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const spot = await invoke<ChatVisualsSpot>('chat_visuals_prepare', { key });
      if (!spot || typeof spot !== 'object' || !spot.dir || !spot.baseUrl) return null;
      const normalized: ChatVisualsSpot = { ...spot, key: spot.key ?? key };
      // Only apply if this pane is still bound to the same key.
      if (paneVisualsKeys.get(sessionId) === key) {
        setSessionVisuals(sessionId, normalized);
      }
      return normalized;
    } catch {
      return null;
    } finally {
      pendingPreparations.delete(inflightKey);
    }
  })();
  pendingPreparations.set(inflightKey, task);
  return task;
}

/**
 * The env a structured agent needs to write visuals, prepared once per pane
 * under its saved visuals folder key. Best effort: a chat still starts without
 * it, and a reply that references a visual then says it cannot be shown instead
 * of showing a broken frame.
 */
export async function prepareStructuredVisuals(sessionId: number): Promise<Record<string, string>> {
  const existing = getSessionVisuals(sessionId);
  const boundKey = paneVisualsKeys.get(sessionId);
  const existingKey = visualsKeyFromSpot(existing);

  if (existing && (!boundKey || existingKey === boundKey)) {
    return { SPACRON_CHAT_VISUALS_DIR: existing.dir };
  }

  const key = boundKey ?? existingKey ?? crypto.randomUUID();
  paneVisualsKeys.set(sessionId, key);
  const spot = await hydrateStructuredVisuals(sessionId, key);
  return spot ? { SPACRON_CHAT_VISUALS_DIR: spot.dir } : {};
}

/** Delete a chat's saved visuals folder from disk and forget its saved control state. */
export async function deleteVisualsFolder(key: string | null | undefined): Promise<void> {
  if (!isSafeVisualsKey(key)) return;
  deleteControlsForFolder(key);
  try {
    await invoke('chat_visuals_delete', { key });
  } catch {
    // Best-effort cleanup: never block chat deletion if the folder is already gone.
  }
}

/** Copies still running, by target folder: a fork opened at once waits for its images. */
const pendingCopies = new Map<string, Promise<void>>();

export function visualsFolderReady(key: string): Promise<void> {
  return pendingCopies.get(key) ?? Promise.resolve();
}

/** Copy a chat's saved visuals and images into a forked chat's own folder. */
export async function copyVisualsFolder(fromKey: string | null | undefined, toKey: string | null | undefined): Promise<void> {
  if (!isSafeVisualsKey(fromKey) || !isSafeVisualsKey(toKey) || fromKey === toKey) return;
  const copy = (async () => {
    try {
      await invoke('chat_visuals_copy', { fromKey, toKey });
    } catch {
      // Best-effort: the fork still opens even if old visuals could not be copied.
    }
  })();
  pendingCopies.set(toKey, copy);
  await copy;
  pendingCopies.delete(toKey);
}

export function __resetStructuredVisualsForTests(): void {
  paneVisualsKeys.clear();
  pendingPreparations.clear();
  pendingCopies.clear();
  clearSessionVisualsForTests();
}
