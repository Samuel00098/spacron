export interface BinaryChannelBatcherOptions {
  flushMs?: number;
  maxBufferedBytes?: number;
}

interface ChannelQueue {
  chunks: Uint8Array[];
  totalBytes: number;
}

/**
 * Coalesces rapid binary PTY chunks per channel over a short micro-window so
 * high-throughput terminal streams cross Electron IPC in fewer frames.
 */
export class BinaryChannelBatcher {
  private readonly onFlush: (channelId: string, bytes: Uint8Array) => void;
  private readonly flushMs: number;
  private readonly maxBufferedBytes: number;
  private queues = new Map<string, ChannelQueue>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    onFlush: (channelId: string, bytes: Uint8Array) => void,
    opts?: BinaryChannelBatcherOptions,
  ) {
    this.onFlush = onFlush;
    this.flushMs = opts?.flushMs ?? 8;
    this.maxBufferedBytes = opts?.maxBufferedBytes ?? 64 * 1024;
  }

  push(channelId: string, bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;

    let queue = this.queues.get(channelId);
    if (!queue) {
      queue = { chunks: [], totalBytes: 0 };
      this.queues.set(channelId, queue);
    }
    queue.chunks.push(bytes);
    queue.totalBytes += bytes.byteLength;

    if (queue.totalBytes >= this.maxBufferedBytes) {
      this.flushChannel(channelId);
      if (this.queues.size === 0 && this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      return;
    }

    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, this.flushMs);
    }
  }

  flushChannel(channelId: string): void {
    const queue = this.queues.get(channelId);
    if (!queue || queue.chunks.length === 0) return;
    this.queues.delete(channelId);

    const payload =
      queue.chunks.length === 1
        ? queue.chunks[0]
        : mergeChunks(queue.chunks, queue.totalBytes);
    this.onFlush(channelId, payload);
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.queues.size === 0) return;
    for (const channelId of Array.from(this.queues.keys())) {
      this.flushChannel(channelId);
    }
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queues.clear();
  }
}

function mergeChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
