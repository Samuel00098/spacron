import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock('$lib/services/project-state', () => ({
  readProjectState: vi.fn(async (projectId: string, _root: string | null, key: string) => {
    return state.files.get(`${projectId}:${key}`) ?? null;
  }),
  writeProjectState: vi.fn(async (projectId: string, key: string, value: string) => {
    state.files.set(`${projectId}:${key}`, value);
  }),
}));

vi.mock('$lib/services/time-machine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/services/time-machine')>();
  return {
    ...actual,
    collectSnapshotFiles: vi.fn(async () => ({
      files: { 'src/a.ts': 'hello' },
      totalBytes: 5,
      truncated: false,
      skippedFiles: 0,
      scannedFiles: 1,
    })),
    readProjectFiles: vi.fn(async () => ({ 'src/a.ts': 'changed' })),
    listProjectTree: vi.fn(async () => [
      { path: 'src/a.ts', absolutePath: '/repo/src/a.ts', size: 7, modified: '2' },
      { path: 'src/new.ts', absolutePath: '/repo/src/new.ts', size: 1, modified: '3' },
    ]),
    restoreSnapshotFiles: vi.fn(async () => ({
      written: ['src/a.ts'],
      deleted: [],
      unchanged: 0,
      addedSince: ['src/new.ts'],
    })),
  };
});

import {
  __resetTimeMachineStoreForTests,
  captureTimeMachineSnapshot,
  deleteTimeMachineSnapshot,
  loadTimeMachine,
  previewTimeMachineRestore,
  restoreTimeMachineSnapshot,
  timeMachineState,
} from './timeMachine';
import { get } from '$lib/stores/storeCompat';

beforeEach(() => {
  state.files.clear();
  vi.clearAllMocks();
  __resetTimeMachineStoreForTests();
});

describe('time machine store', () => {
  it('captures a bounded snapshot and persists its metadata and payload', async () => {
    const meta = await captureTimeMachineSnapshot('p1', '/repo', 'Before refactor');
    expect(meta).not.toBeNull();
    expect(meta!.label).toBe('Before refactor');
    expect(meta!.fileCount).toBe(1);
    expect(get(timeMachineState).snapshots.map((s) => s.id)).toEqual([meta!.id]);
    expect(state.files.get(`p1:timemachine-snap-${meta!.id}.json`)).toContain('"src/a.ts":"hello"');

    await loadTimeMachine('p1', '/repo');
    expect(get(timeMachineState).snapshots).toHaveLength(1);
  });

  it('previews restore with changed files and files added since the snapshot', async () => {
    const meta = (await captureTimeMachineSnapshot('p1', '/repo'))!;
    const preview = await previewTimeMachineRestore('p1', '/repo', meta.id);
    expect(preview).not.toBeNull();
    expect(preview!.diff.changed.map((entry) => entry.path)).toEqual(['src/a.ts']);
    expect(preview!.addedSince).toEqual(['src/new.ts']);
  });

  it('restores through the service and records the last restore', async () => {
    const meta = (await captureTimeMachineSnapshot('p1', '/repo'))!;
    const result = await restoreTimeMachineSnapshot('p1', '/repo', meta.id);
    expect(result?.written).toEqual(['src/a.ts']);
    expect(get(timeMachineState).lastRestore?.snapshotId).toBe(meta.id);
  });

  it('deletes a snapshot from the index and clears its payload', async () => {
    const meta = (await captureTimeMachineSnapshot('p1', '/repo'))!;
    await deleteTimeMachineSnapshot('p1', meta.id);
    expect(get(timeMachineState).snapshots).toEqual([]);
    expect(state.files.get(`p1:timemachine-snap-${meta.id}.json`)).toBe('');
  });

  it('reports a missing snapshot instead of restoring', async () => {
    const result = await restoreTimeMachineSnapshot('p1', '/repo', 'nope');
    expect(result).toBeNull();
    expect(get(timeMachineState).error).toContain('not found');
  });
});
