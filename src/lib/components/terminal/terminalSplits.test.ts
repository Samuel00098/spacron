import { describe, expect, it } from 'vitest';
import { addToSplit, neighbourOf, removeFromSplits, splitOf } from './terminalSplits';

describe('terminal splits', () => {
  it('stacks on split below and sits side by side on split right', () => {
    expect(addToSplit([], 1, 2, 'column')).toEqual([{ ids: [1, 2], direction: 'column' }]);
    expect(addToSplit([], 1, 2, 'row')).toEqual([{ ids: [1, 2], direction: 'row' }]);
  });

  it('gives the whole split the latest direction and leaves other splits alone', () => {
    const splits = [{ ids: [1, 2], direction: 'row' as const }, { ids: [3, 4], direction: 'row' as const }];
    expect(addToSplit(splits, 2, 5, 'column')).toEqual([{ ids: [1, 2, 5], direction: 'column' }, splits[1]]);
  });

  it('dissolves a split left with one shell', () => {
    expect(removeFromSplits([{ ids: [1, 2], direction: 'row' }], 1)).toEqual([]);
  });

  it('ignores shells that are gone', () => {
    const splits = [{ ids: [1, 2, 3], direction: 'row' as const }];
    expect(splitOf(splits, 1, [1, 3])?.ids).toEqual([1, 3]);
    expect(splitOf(splits, 1, [1])).toBeNull();
    expect(splitOf(splits, 9, [9])).toBeNull();
  });

  it('moves to the split neighbour on close, else to the next tab', () => {
    const splits = [{ ids: [1, 3], direction: 'row' as const }];
    expect(neighbourOf(splits, 3, [1, 2, 3])).toBe(1);
    expect(neighbourOf(splits, 2, [1, 2, 3])).toBe(3);
    expect(neighbourOf([], 1, [1])).toBeNull();
  });
});
