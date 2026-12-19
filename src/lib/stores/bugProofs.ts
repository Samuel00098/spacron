/**
 * Local bug-proof store, backed by app-private `bug-proofs.json`.
 *
 * Kept separate from `bugRecorder.ts` so Inbox, worktree review and the bug
 * panel can read proof evidence without touching recorder state or making any
 * model calls. Disk writes are best-effort; the in-memory mirror updates first.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { readProjectState, writeProjectState } from '$lib/services/project-state';
import {
  BUG_PROOFS_KEY,
  boundBugProofs,
  parseBugProofs,
  type BugProof,
} from '$lib/services/bug-proof';

export const bugProofs = writable<Record<string, BugProof[]>>({});

const loaded = new Set<string>();

export function __resetBugProofsStoreForTests(): void {
  loaded.clear();
  bugProofs.set({});
}

export function localProofsFor(projectId: string): BugProof[] {
  return get(bugProofs)[projectId] ?? [];
}

export function proofForDispatch(projectId: string, dispatchKey: string): BugProof | null {
  if (!projectId || !dispatchKey) return null;
  return (get(bugProofs)[projectId] ?? []).find((proof) => proof.dispatchKey === dispatchKey) ?? null;
}

export async function loadBugProofs(
  projectId: string,
  rootPath?: string | null,
  force = false,
): Promise<BugProof[]> {
  if (!projectId) return [];
  if (loaded.has(projectId) && !force) return get(bugProofs)[projectId] ?? [];
  let raw: string | null = null;
  try {
    raw = await readProjectState(projectId, rootPath ?? null, BUG_PROOFS_KEY);
  } catch {
    raw = null;
  }
  const proofs = parseBugProofs(raw);
  loaded.add(projectId);
  bugProofs.update((all) => ({ ...all, [projectId]: proofs }));
  return proofs;
}

/** Add or replace a proof by id, bound the list, then persist locally. */
export async function saveBugProof(
  projectId: string,
  proof: BugProof,
  rootPath?: string | null,
): Promise<BugProof[]> {
  if (!projectId) return [];
  if (!loaded.has(projectId)) await loadBugProofs(projectId, rootPath);
  const next = boundBugProofs([...(get(bugProofs)[projectId] ?? []), proof]);
  bugProofs.update((all) => ({ ...all, [projectId]: next }));
  try {
    await writeProjectState(projectId, BUG_PROOFS_KEY, JSON.stringify(next));
  } catch (err) {
    console.error('Failed to save bug proof:', err);
  }
  return next;
}

/** Delete one proof from local storage. */
export async function deleteBugProof(
  projectId: string,
  proofId: string,
  rootPath?: string | null,
): Promise<void> {
  if (!projectId || !proofId) return;
  if (!loaded.has(projectId)) await loadBugProofs(projectId, rootPath);
  const next = (get(bugProofs)[projectId] ?? []).filter((proof) => proof.id !== proofId);
  bugProofs.update((all) => ({ ...all, [projectId]: next }));
  try {
    await writeProjectState(projectId, BUG_PROOFS_KEY, JSON.stringify(next));
  } catch (err) {
    console.error('Failed to delete bug proof:', err);
  }
}
