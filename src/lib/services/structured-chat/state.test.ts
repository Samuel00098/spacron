import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialStructuredState, StructuredStateStore } from './state';

describe('StructuredStateStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('batches rapid append() notifications per animation frame while updating get() synchronously', () => {
    const callbacks: FrameRequestCallback[] = [];
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return callbacks.length;
    }));
    vi.stubGlobal('cancelAnimationFrame', cancel);

    const store = new StructuredStateStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(1, initialStructuredState());
    listener.mockClear();

    store.append(1, 'a1', 'assistant', 'Hel');
    store.append(1, 'a1', 'assistant', 'lo ');
    store.append(1, 'a1', 'assistant', 'world');

    // State is immediately readable synchronously.
    expect(store.get(1)?.items[0]?.text).toBe('Hello world');
    // Subscriber has not been spammed per chunk; one frame is queued.
    expect(listener).not.toHaveBeenCalled();
    expect(callbacks).toHaveLength(1);

    // Flushing the frame emits once for the whole burst.
    callbacks[0](16);
    expect(listener).toHaveBeenCalledTimes(1);

    // A status/tool update cancels any queued append frame and emits immediately.
    store.append(1, 'r1', 'reasoning', 'thinking...');
    expect(callbacks).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(1);

    store.update(1, { status: 'ready' });
    expect(cancel).toHaveBeenCalledWith(2);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get(1)?.status).toBe('ready');
  });
});
