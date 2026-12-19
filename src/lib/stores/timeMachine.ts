/**
 * Reactive store for local Time Machine snapshots (app-private, zero model calls).
 */
import { get, writable } from '$lib/stores/storeCompat';
import {
  readProjectState,
  writeProjectState,
} from '$lib/services/project-state';
import {
  TIMEMACHINE_INDEX_KEY,
  TIMEMACHINE_MAX_SNAPSHOTS,
  collectSnapshotFiles,
  diffSnapshotFiles,
  parseTimeMachineIndex,
  parseTimeMachineSnapshot,
  listProjectTree,
  readProjectFiles,
  restoreSnapshotFiles,
  snapshotStateKey,
  type SnapshotDiff,
  type SnapshotRestoreResult,
  type TimeMachineIndex,
  type TimeMachineSnapshot,
  type TimeMachineSnapshotMeta,
} from '$lib/services/time-machine';

export interface TimeMachineState {
  projectId: string;
  snapshots: TimeMachineSnapshotMeta[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  lastRestore: (SnapshotRestoreResult & { snapshotId: string; at: number }) | null;
}

const EMPTY: TimeMachineState = {
  projectId: '',
  snapshots: [],
  loading: false,
  busy: false,
  error: null,
  lastRestore: null,
};

export const timeMachineState = writable<TimeMachineState>(EMPTY);

export function __resetTimeMachineStoreForTests(): void {
  timeMachineState.set(EMPTY);
}

export async function loadTimeMachine(projectId: string, rootPath?: string | null): Promise<void> {
  if (!projectId) return;
  timeMachineState.update((state) => ({ ...state, projectId, loading: true, error: null }));
  try {
    const raw = await readProjectState(projectId, rootPath ?? null, TIMEMACHINE_INDEX_KEY);
    const index = parseTimeMachineIndex(raw);
    timeMachineState.update((state) =>
      state.projectId === projectId
        ? { ...state, snapshots: index.snapshots, loading: false }
        : state,
    );
  } catch (err) {
    timeMachineState.update((state) => ({
      ...state,
      loading: false,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

function newSnapshotId(now: number): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `tm-${now.toString(36)}-${random}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function captureTimeMachineSnapshot(
  projectId: string,
  rootPath: string,
  label?: string,
  source: 'manual' | 'auto' = 'manual',
): Promise<TimeMachineSnapshotMeta | null> {
  if (!projectId || !rootPath) return null;
  timeMachineState.update((state) => ({ ...state, projectId, busy: true, error: null }));
  try {
    const captured = await collectSnapshotFiles(rootPath);
    const now = Date.now();
    const id = newSnapshotId(now);
    const meta: TimeMachineSnapshotMeta = {
      id,
      label: label?.trim() || `Snapshot ${new Date(now).toLocaleString()}`,
      createdAt: now,
      source,
      fileCount: Object.keys(captured.files).length,
      totalBytes: captured.totalBytes,
      truncated: captured.truncated,
      skippedFiles: captured.skippedFiles,
    };
    const snapshot: TimeMachineSnapshot = { ...meta, files: captured.files };
    const existingRaw = await readProjectState(projectId, rootPath, TIMEMACHINE_INDEX_KEY);
    const index: TimeMachineIndex = parseTimeMachineIndex(existingRaw);
    const snapshots = [meta, ...index.snapshots.filter((item) => item.id !== id)].sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    const kept = snapshots.slice(0, TIMEMACHINE_MAX_SNAPSHOTS);
    const dropped = snapshots.slice(TIMEMACHINE_MAX_SNAPSHOTS);
    await writeProjectState(projectId, snapshotStateKey(id), JSON.stringify(snapshot));
    for (const old of dropped) {
      // Clear the pruned payload without adding a delete command.
      await writeProjectState(projectId, snapshotStateKey(old.id), '');
    }
    await writeProjectState(projectId, TIMEMACHINE_INDEX_KEY, JSON.stringify({ snapshots: kept }));
    timeMachineState.update((state) => ({
      ...state,
      projectId,
      snapshots: kept,
      busy: false,
      error: null,
    }));
    return meta;
  } catch (err) {
    timeMachineState.update((state) => ({ ...state, busy: false, error: errorText(err) }));
    return null;
  }
}

export async function getTimeMachineSnapshot(
  projectId: string,
  rootPath: string | null | undefined,
  snapshotId: string,
): Promise<TimeMachineSnapshot | null> {
  const raw = await readProjectState(projectId, rootPath ?? null, snapshotStateKey(snapshotId));
  const snapshot = parseTimeMachineSnapshot(raw);
  return snapshot && snapshot.id === snapshotId ? snapshot : null;
}

export async function previewTimeMachineRestore(
  projectId: string,
  rootPath: string,
  snapshotId: string,
): Promise<{ snapshot: TimeMachineSnapshot; diff: SnapshotDiff; addedSince: string[] } | null> {
  const snapshot = await getTimeMachineSnapshot(projectId, rootPath, snapshotId);
  if (!snapshot) {
    timeMachineState.update((state) => ({ ...state, error: 'Snapshot not found.' }));
    return null;
  }
  try {
    const current = await readProjectFiles(rootPath, Object.keys(snapshot.files));
    const tree = await listProjectTree(rootPath, { maxFiles: 5000 });
    const snapshotSet = new Set(Object.keys(snapshot.files));
    const addedSince = tree.map((file) => file.path).filter((path) => !snapshotSet.has(path));
    return { snapshot, diff: diffSnapshotFiles(snapshot.files, current), addedSince };
  } catch (err) {
    timeMachineState.update((state) => ({ ...state, error: errorText(err) }));
    return null;
  }
}

export async function restoreTimeMachineSnapshot(
  projectId: string,
  rootPath: string,
  snapshotId: string,
  opts: { removeAdded?: boolean } = {},
): Promise<SnapshotRestoreResult | null> {
  if (!projectId || !rootPath) return null;
  timeMachineState.update((state) => ({ ...state, projectId, busy: true, error: null }));
  try {
    const snapshot = await getTimeMachineSnapshot(projectId, rootPath, snapshotId);
    if (!snapshot) throw new Error('Snapshot not found.');
    const result = await restoreSnapshotFiles(rootPath, snapshot, opts);
    timeMachineState.update((state) => ({
      ...state,
      busy: false,
      lastRestore: { ...result, snapshotId, at: Date.now() },
    }));
    return result;
  } catch (err) {
    timeMachineState.update((state) => ({ ...state, busy: false, error: errorText(err) }));
    return null;
  }
}

export async function deleteTimeMachineSnapshot(
  projectId: string,
  snapshotId: string,
): Promise<void> {
  if (!projectId) return;
  try {
    const current = get(timeMachineState);
    const snapshots = current.snapshots.filter((item) => item.id !== snapshotId);
    await writeProjectState(projectId, snapshotStateKey(snapshotId), '');
    await writeProjectState(projectId, TIMEMACHINE_INDEX_KEY, JSON.stringify({ snapshots }));
    timeMachineState.update((state) => ({ ...state, snapshots }));
  } catch (err) {
    timeMachineState.update((state) => ({ ...state, error: errorText(err) }));
  }
}
