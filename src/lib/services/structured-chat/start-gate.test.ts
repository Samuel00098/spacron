import { describe, expect, it, vi } from 'vitest';
import { createStartGate } from './start-gate';

describe('createStartGate', () => {
  it('runs one start per pane and lets the second caller wait for it', async () => {
    const gate = createStartGate();
    let finish!: () => void;
    const start = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = gate(1, () => false, start);
    const second = gate(1, () => false, start);
    expect(start).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, second]);
  });

  it('keeps panes apart, skips a started pane, and allows a retry after a failure', async () => {
    const gate = createStartGate();
    const start = vi.fn(async () => {});
    await Promise.all([gate(1, () => false, start), gate(2, () => false, start)]);
    expect(start).toHaveBeenCalledTimes(2);
    await gate(1, () => true, start);
    expect(start).toHaveBeenCalledTimes(2);

    const failing = vi.fn(async () => { throw new Error('spawn failed'); });
    await expect(gate(3, () => false, failing)).rejects.toThrow('spawn failed');
    await expect(gate(3, () => false, failing)).rejects.toThrow('spawn failed');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
