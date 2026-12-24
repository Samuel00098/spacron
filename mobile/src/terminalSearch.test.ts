import { describe, expect, it } from 'vitest';
import { findMatches, highlight } from './terminalSearch';

const lines = [[{ text: 'npm ERR', color: 'a' }, { text: 'or: bad error', color: 'b' }], [], [{ text: 'fine', color: 'a' }]];

describe('terminal search', () => {
  it('finds every match without regard to case, also across styled spans', () => {
    expect(findMatches(lines, 'Error')).toEqual([{ line: 0, start: 4, end: 9 }, { line: 0, start: 15, end: 20 }]);
    expect(findMatches(lines, ' ')).toEqual([]);
    expect(findMatches([[{ text: 'İx Error' }]], 'error')).toEqual([{ line: 0, start: 3, end: 8 }]);
  });
  it('marks matches and keeps the text and style', () => {
    const parts = highlight(lines[0], findMatches(lines, 'error'));
    expect(parts.map(({ text }) => text)).toEqual(['npm ', 'ERR', 'or', ': bad ', 'error']);
    expect(parts.filter(({ match }) => match).map(({ color }) => color)).toEqual(['a', 'b', 'b']);
    expect(highlight(lines[2], [])).toBe(lines[2]);
  });
});
