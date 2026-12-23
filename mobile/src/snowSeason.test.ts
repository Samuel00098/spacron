import { describe, expect, it } from 'vitest';
import { isSnowSeason } from './snowSeason';

describe('isSnowSeason', () => {
  it('runs from Dec 20 to Jan 2', () => {
    expect(isSnowSeason(new Date(2026, 11, 19))).toBe(false);
    expect(isSnowSeason(new Date(2026, 11, 20))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 2, 23, 59))).toBe(true);
    expect(isSnowSeason(new Date(2027, 0, 3))).toBe(false);
  });
});
