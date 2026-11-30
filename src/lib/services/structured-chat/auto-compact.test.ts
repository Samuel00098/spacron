import { afterEach, describe, expect, it } from 'vitest';
import { autoCompactLimit } from '$lib/services/token-limits';
import { autoCompactDue, offersCompact, resetAutoCompact } from './auto-compact';

afterEach(() => {
  autoCompactLimit.set(0);
  resetAutoCompact(1);
});

describe('auto-compact after a turn', () => {
  it('does nothing until a size is chosen', () => {
    expect(autoCompactDue(1, 500_000)).toBe(false);
  });

  it('asks once each time the conversation goes over the size', () => {
    autoCompactLimit.set(150_000);
    expect(autoCompactDue(1, 90_000)).toBe(false);
    expect(autoCompactDue(1, 160_000)).toBe(true);
    // Still over after compacting: no loop.
    expect(autoCompactDue(1, 155_000)).toBe(false);
    expect(autoCompactDue(1, null)).toBe(false);
    expect(autoCompactDue(1, 40_000)).toBe(false);
    expect(autoCompactDue(1, 170_000)).toBe(true);
  });

  it('only uses a compact command the agent advertises', () => {
    expect(offersCompact([{ name: '/compact' }])).toBe(true);
    expect(offersCompact([{ name: '/compact-mode' }])).toBe(false);
    expect(offersCompact(undefined)).toBe(false);
  });
});
