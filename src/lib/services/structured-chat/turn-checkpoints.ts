/**
 * Client bridge for hidden Git ref checkpoints captured before each agent turn.
 *
 * Checkpoints live under `refs/spacron/checkpoints/<id>` in the target repo
 * and never modify `HEAD`, `.git/index`, or gitignored files (like `.env`).
 * Safe rewind verifies restorability before any chat transcript is truncated.
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/tauri';

export interface TurnCheckpointInfo {
  id: string;
  root: string;
  refName: string;
  treeHash: string;
  commitHash: string;
  createdAt: number;
}

export interface TurnCheckpointVerification {
  ok: boolean;
  checkpointId: string;
  root: string;
  toRestore: string[];
  toRemove: string[];
  reason?: string;
}

export interface TurnCheckpointRestoreResult {
  checkpointId: string;
  root: string;
  restoredFiles: string[];
  removedFiles: string[];
  skippedIgnored: string[];
}

export interface StoredTurnCheckpoint {
  id: string;
  root: string;
  createdAt: number;
}

export const MAX_STORED_TURN_CHECKPOINTS = 40;

/**
 * Capture a hidden Git ref checkpoint for `cwd`.
 * Returns `null` outside the desktop runtime or in non-Git folders so turns
 * are never blocked by checkpointing.
 */
export async function captureTurnCheckpoint(
  cwd: string | null | undefined,
  label?: string,
): Promise<StoredTurnCheckpoint | null> {
  if (!cwd || !isTauriRuntime()) return null;
  try {
    const info = await invoke<TurnCheckpointInfo | null>('turn_checkpoint_capture', {
      cwd,
      label: label?.trim() ? label.trim().slice(0, 120) : null,
    });
    if (!info) return null;
    return { id: info.id, root: info.root, createdAt: info.createdAt };
  } catch (err) {
    console.warn('[turn-checkpoints] capture skipped:', err);
    return null;
  }
}

/** Pre-flight verification before any conversation truncation or file restore. */
export async function verifyTurnCheckpoint(
  cwd: string,
  checkpointId: string,
): Promise<TurnCheckpointVerification> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      checkpointId,
      root: cwd,
      toRestore: [],
      toRemove: [],
      reason: 'File checkpoints require the desktop backend.',
    };
  }
  return invoke<TurnCheckpointVerification>('turn_checkpoint_verify', {
    cwd,
    checkpointId,
  });
}

/** Safely restore workspace files to `checkpointId` (preserves gitignored files). */
export async function restoreTurnCheckpoint(
  cwd: string,
  checkpointId: string,
): Promise<TurnCheckpointRestoreResult> {
  if (!isTauriRuntime()) {
    throw new Error('File checkpoints require the desktop backend.');
  }
  return invoke<TurnCheckpointRestoreResult>('turn_checkpoint_restore', {
    cwd,
    checkpointId,
  });
}

/** Keep only the newest checkpoints on a session record. */
export function pruneTurnCheckpoints(
  map: Record<string, StoredTurnCheckpoint> | undefined,
  keptItemIds?: Set<string>,
): Record<string, StoredTurnCheckpoint> | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map)
    .filter(([id]) => !keptItemIds || keptItemIds.has(id))
    .sort(([, a], [, b]) => b.createdAt - a.createdAt)
    .slice(0, MAX_STORED_TURN_CHECKPOINTS);
  if (!entries.length) return undefined;
  return Object.fromEntries(entries);
}
