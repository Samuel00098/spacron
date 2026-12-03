import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinaryChannelBatcher } from '../../../electron/daemon/channelBatcher';

describe('BinaryChannelBatcher', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces multiple chunks for the same channel within flushMs into one ordered Uint8Array', () => {
    vi.useFakeTimers();
    const flushed: Array<{ channelId: string; bytes: Uint8Array }> = [];
    const batcher = new BinaryChannelBatcher((channelId, bytes) => {
      flushed.push({ channelId, bytes });
    }, { flushMs: 8, maxBufferedBytes: 1024 });

    batcher.push('ch-1', new Uint8Array([1, 2]));
    batcher.push('ch-1', new Uint8Array([3, 4, 5]));
    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(8);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].channelId).toBe('ch-1');
    expect(Array.from(flushed[0].bytes)).toEqual([1, 2, 3, 4, 5]);
  });

  it('preserves per-channel isolation when interleaved chunks arrive for multiple channels', () => {
    vi.useFakeTimers();
    const flushed: Array<{ channelId: string; bytes: Uint8Array }> = [];
    const batcher = new BinaryChannelBatcher((channelId, bytes) => {
      flushed.push({ channelId, bytes });
    }, { flushMs: 8, maxBufferedBytes: 1024 });

    batcher.push('ch-a', new Uint8Array([10]));
    batcher.push('ch-b', new Uint8Array([20]));
    batcher.push('ch-a', new Uint8Array([11]));
    batcher.push('ch-b', new Uint8Array([21]));

    vi.advanceTimersByTime(8);
    expect(flushed.map((f) => [f.channelId, Array.from(f.bytes)])).toEqual([
      ['ch-a', [10, 11]],
      ['ch-b', [20, 21]],
    ]);
  });

  it('flushes immediately when maxBufferedBytes is reached', () => {
    vi.useFakeTimers();
    const flushed: Array<{ channelId: string; bytes: Uint8Array }> = [];
    const batcher = new BinaryChannelBatcher((channelId, bytes) => {
      flushed.push({ channelId, bytes });
    }, { flushMs: 50, maxBufferedBytes: 4 });

    batcher.push('ch-1', new Uint8Array([1, 2]));
    expect(flushed).toHaveLength(0);

    batcher.push('ch-1', new Uint8Array([3, 4]));
    expect(flushed).toHaveLength(1);
    expect(Array.from(flushed[0].bytes)).toEqual([1, 2, 3, 4]);
  });

  it('passes a single chunk through without copying', () => {
    vi.useFakeTimers();
    const flushed: Uint8Array[] = [];
    const batcher = new BinaryChannelBatcher((_channelId, bytes) => {
      flushed.push(bytes);
    }, { flushMs: 8 });

    const single = new Uint8Array([7, 8, 9]);
    batcher.push('ch-1', single);
    vi.advanceTimersByTime(8);

    expect(flushed).toHaveLength(1);
    expect(flushed[0]).toBe(single);
  });

  it('cancels pending flushes on dispose', () => {
    vi.useFakeTimers();
    const flushed: Uint8Array[] = [];
    const batcher = new BinaryChannelBatcher((_channelId, bytes) => {
      flushed.push(bytes);
    }, { flushMs: 8 });

    batcher.push('ch-1', new Uint8Array([1, 2, 3]));
    batcher.dispose();
    vi.advanceTimersByTime(20);

    expect(flushed).toHaveLength(0);
  });
});
