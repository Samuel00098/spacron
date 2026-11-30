import { describe, expect, it } from 'vitest';
import { withSavedVisuals } from './botVisuals';

describe('visuals a bot saved', () => {
  it('puts them above the answer without repeating one it already places', () => {
    expect(withSavedVisuals('Done.', ['a.html'])).toBe('::spacron-visual{file="a.html"}\n\nDone.');
    const placed = 'See:\n::spacron-visual{file="a.html" title="A"}';
    expect(withSavedVisuals(placed, ['a.html'])).toBe(placed);
    expect(withSavedVisuals('Done.', ['../x.html', 'y.js'])).toBe('Done.');
    expect(withSavedVisuals('Done.', undefined)).toBe('Done.');
  });
});
