import { beforeEach, describe, expect, it, vi } from 'vitest';

const backendInvoke = vi.hoisted(() =>
  vi.fn(async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => null),
);

vi.mock('$lib/services/backend', () => ({ backendInvoke }));

import {
  collectSnapshotFiles,
  diffSnapshotFiles,
  joinPath,
  parseTimeMachineIndex,
  parseTimeMachineSnapshot,
  restoreSnapshotFiles,
  snapshotStateKey,
} from './time-machine';

beforeEach(() => {
  backendInvoke.mockReset();
});

describe('time machine paths and parsing', () => {
  it('joins project paths with the root separator', () => {
    expect(joinPath('C:\\repo\\', 'src\\a.ts')).toBe('C:\\repo\\src\\a.ts');
    expect(joinPath('/repo', 'src/a.ts')).toBe('/repo/src/a.ts');
    expect(snapshotStateKey('tm-abc_1')).toBe('timemachine-snap-tm-abc_1.json');
    expect(snapshotStateKey('../evil')).toBe('timemachine-snap-evil.json');
  });

  it('parses and bounds an index', () => {
    const index = parseTimeMachineIndex(
      JSON.stringify({
        snapshots: [
          { id: 'a', label: 'A', createdAt: 1, source: 'manual', fileCount: 2, totalBytes: 3, truncated: false },
          { id: 'b', createdAt: 5, source: 'weird' },
          { nope: true },
        ],
      }),
    );
    expect(index.snapshots.map((snapshot) => snapshot.id)).toEqual(['b', 'a']);
    expect(index.snapshots[0].source).toBe('manual');
    expect(parseTimeMachineIndex('bad')).toEqual({ snapshots: [] });
  });

  it('parses a snapshot payload and drops non-string files', () => {
    const snapshot = parseTimeMachineSnapshot(
      JSON.stringify({ id: 's1', label: 'S', createdAt: 2, files: { 'a.ts': 'x', bad: 2 } }),
    );
    expect(snapshot).not.toBeNull();
    expect(snapshot!.files).toEqual({ 'a.ts': 'x' });
    expect(snapshot!.fileCount).toBe(1);
    expect(parseTimeMachineSnapshot('{"id":"x"}')).toBeNull();
  });
});

describe('collectSnapshotFiles', () => {
  it('captures text files and skips binaries, large files and limits', async () => {
    backendInvoke.mockImplementation(async (command, args) => {
      const path = String(args?.path ?? '');
      if (command === 'fs_read_dir' && path === '/repo') {
        return [
          { name: 'src', is_dir: true },
          { name: 'package.json', is_dir: false, size: 10 },
          { name: 'logo.png', is_dir: false, size: 5 },
          { name: 'huge.txt', is_dir: false, size: 9999 },
        ];
      }
      if (command === 'fs_read_dir' && path === '/repo/src') {
        return [{ name: 'a.ts', is_dir: false, size: 4 }];
      }
      if (command === 'fs_read_file' && path === '/repo/src/a.ts') return 'a';
      if (command === 'fs_read_file' && path === '/repo/package.json') return '{}';
      if (command === 'fs_read_file') return 'x';
      return null;
    });
    const result = await collectSnapshotFiles('/repo', {
      maxFileBytes: 100,
      maxTotalBytes: 1000,
      maxFiles: 10,
    });
    expect(result.files).toEqual({ 'src/a.ts': 'a', 'package.json': '{}' });
    expect(result.truncated).toBe(true);
    expect(result.skippedFiles).toBe(2);
    expect(result.scannedFiles).toBe(4);
  });

  it('stops at the file and byte limits', async () => {
    backendInvoke.mockImplementation(async (command, args) => {
      const path = String(args?.path ?? '');
      if (command === 'fs_read_dir' && path === '/repo') {
        return [
          { name: 'a.ts', is_dir: false, size: 4 },
          { name: 'b.ts', is_dir: false, size: 4 },
        ];
      }
      if (command === 'fs_read_file') return 'abcd';
      return null;
    });
    const result = await collectSnapshotFiles('/repo', { maxFiles: 1 });
    expect(Object.keys(result.files)).toEqual(['a.ts']);
    expect(result.truncated).toBe(true);
  });
});

describe('diff and restore', () => {
  const snapshot = { files: { 'a.ts': 'old', 'gone.ts': 'gone' } };

  it('computes changed, removed and added files', () => {
    const diff = diffSnapshotFiles(snapshot.files, { 'a.ts': 'new', 'added.ts': 'x' });
    expect(diff.changed.map((entry) => entry.path)).toEqual(['a.ts']);
    expect(diff.removed.map((entry) => entry.path)).toEqual(['gone.ts']);
    expect(diff.added.map((entry) => entry.path)).toEqual(['added.ts']);
    expect(diff.unchanged).toEqual([]);
  });

  it('restores changed and deleted files and leaves added files alone by default', async () => {
    backendInvoke.mockImplementation(async (command, args) => {
      const path = String(args?.path ?? '');
      if (command === 'fs_read_dir' && path === '/repo') {
        return [
          { name: 'a.ts', is_dir: false, size: 3 },
          { name: 'added.ts', is_dir: false, size: 1 },
        ];
      }
      if (command === 'fs_read_file' && path === '/repo/a.ts') return 'new';
      if (command === 'fs_read_file') throw new Error('missing');
      return null;
    });
    const result = await restoreSnapshotFiles('/repo', snapshot);
    expect(result.written.sort()).toEqual(['a.ts', 'gone.ts']);
    expect(result.addedSince).toEqual(['added.ts']);
    expect(result.deleted).toEqual([]);
    expect(backendInvoke).toHaveBeenCalledWith('fs_write_file', { path: '/repo/a.ts', content: 'old' });
    expect(backendInvoke).toHaveBeenCalledWith('fs_write_file', { path: '/repo/gone.ts', content: 'gone' });
  });

  it('deletes added files only when explicitly asked', async () => {
    backendInvoke.mockImplementation(async (command, args) => {
      const path = String(args?.path ?? '');
      if (command === 'fs_read_dir' && path === '/repo') {
        return [
          { name: 'a.ts', is_dir: false, size: 3 },
          { name: 'added.ts', is_dir: false, size: 1 },
        ];
      }
      if (command === 'fs_read_file' && path === '/repo/a.ts') return 'old';
      if (command === 'fs_read_file') throw new Error('missing');
      return null;
    });
    const result = await restoreSnapshotFiles('/repo', snapshot, { removeAdded: true });
    expect(result.written).toEqual(['gone.ts']);
    expect(result.deleted).toEqual(['added.ts']);
    expect(backendInvoke).toHaveBeenCalledWith('fs_delete', { path: '/repo/added.ts' });
  });
});
