import { describe, expect, it } from 'vitest';
import { clampLimit, estimateContext, shouldWarn } from './long-chat';

describe('long conversation warning', () => {
  it('takes a typed size and keeps it in range', () => {
    expect(clampLimit(130)).toBe(130_000);
    expect(clampLimit(5)).toBe(20_000);
    expect(clampLimit(5000)).toBe(1_000_000);
    expect(clampLimit(Number.NaN)).toBeNull();
  });

  it('estimates a size from the chat when the agent reports none', () => {
    expect(estimateContext([])).toBe(0);
    expect(estimateContext([
      { id: 'a', kind: 'user', text: 'x'.repeat(400) },
      { id: 'b', kind: 'tool', text: '', toolInput: 'y'.repeat(40), toolOutput: 'z'.repeat(360) },
    ])).toBe(200);
  });

  it('waits for the limit and stays off when turned off', () => {
    expect(shouldWarn(null, 120_000, null)).toBe(false);
    expect(shouldWarn(119_999, 120_000, null)).toBe(false);
    expect(shouldWarn(120_000, 120_000, null)).toBe(true);
    expect(shouldWarn(900_000, 0, null)).toBe(false);
  });

  it('asks again only after the chat has grown much further', () => {
    expect(shouldWarn(150_000, 120_000, 130_000)).toBe(false);
    expect(shouldWarn(190_000, 120_000, 130_000)).toBe(true);
  });
});
