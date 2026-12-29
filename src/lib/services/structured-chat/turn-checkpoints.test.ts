import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
let tauriRuntime = true;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('$lib/utils/tauri', () => ({
  isTauriRuntime: () => tauriRuntime,
}));

import {
  captureTurnCheckpoint,
  MAX_STORED_TURN_CHECKPOINTS,
  pruneTurnCheckpoints,
  restoreTurnCheckpoint,
  verifyTurnCheckpoint,
} from './turn-checkpoints';

describe('turn-checkpoints', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    tauriRuntime = true;
  });

  it('captures a checkpoint and truncates long labels', async () => {
    invokeMock.mockResolvedValueOnce({
      id: 'ckpt-1',
      root: '/repo',
      refName: 'refs/spacron/checkpoints/ckpt-1',
      treeHash: 'abc1234',
      commitHash: 'def5678',
      createdAt: 1000,
    });
    const res = await captureTurnCheckpoint('/repo', 'x'.repeat(200));
    expect(res).toEqual({ id: 'ckpt-1', root: '/repo', createdAt: 1000 });
    expect(invokeMock).toHaveBeenCalledWith('turn_checkpoint_capture', {
      cwd: '/repo',
      label: 'x'.repeat(120),
    });
  });

  it('fails open to null outside desktop runtime or on git error', async () => {
    tauriRuntime = false;
    expect(await captureTurnCheckpoint('/repo', 'hi')).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();

    tauriRuntime = true;
    invokeMock.mockRejectedValueOnce(new Error('not a git repo'));
    expect(await captureTurnCheckpoint('/tmp', 'hi')).toBeNull();
  });

  it('verifies and restores via Rust commands', async () => {
    invokeMock.mockResolvedValueOnce({
      ok: true,
      checkpointId: 'ckpt-1',
      root: '/repo',
      toRestore: ['a.ts'],
      toRemove: ['b.ts'],
    });
    const check = await verifyTurnCheckpoint('/repo', 'ckpt-1');
    expect(check.ok).toBe(true);
    expect(check.toRestore).toEqual(['a.ts']);

    invokeMock.mockResolvedValueOnce({
      checkpointId: 'ckpt-1',
      root: '/repo',
      restoredFiles: ['a.ts'],
      removedFiles: ['b.ts'],
      skippedIgnored: ['.env'],
    });
    const restored = await restoreTurnCheckpoint('/repo', 'ckpt-1');
    expect(restored.skippedIgnored).toEqual(['.env']);
  });

  it('prunes checkpoints by kept item ids and max cap', () => {
    const map: Record<string, { id: string; root: string; createdAt: number }> = {};
    for (let i = 0; i < MAX_STORED_TURN_CHECKPOINTS + 5; i++) {
      map[`u${i}`] = { id: `ckpt-${i}`, root: '/repo', createdAt: i };
    }
    const capped = pruneTurnCheckpoints(map);
    expect(Object.keys(capped ?? {}).length).toBe(MAX_STORED_TURN_CHECKPOINTS);
    expect(capped?.u0).toBeUndefined();
    expect(capped?.[`u${MAX_STORED_TURN_CHECKPOINTS + 4}`]).toBeDefined();

    const filtered = pruneTurnCheckpoints(map, new Set(['u1', 'u2']));
    expect(Object.keys(filtered ?? {}).sort()).toEqual(['u1', 'u2']);
  });
});
