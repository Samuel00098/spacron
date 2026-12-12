import { describe, expect, it, vi } from 'vitest';

vi.mock('expo', () => ({ requireOptionalNativeModule: () => null }));

import { joinDictation } from './voiceInput';

describe('joinDictation', () => {
  it('joins non-empty segments with single spaces', () => {
    expect(joinDictation('Check the tests', 'and deploy if green')).toBe('Check the tests and deploy if green');
  });

  it('ignores blank, null, and undefined segments', () => {
    expect(joinDictation('', '  ', null, undefined, 'hello world')).toBe('hello world');
  });

  it('trims surrounding whitespace on each segment', () => {
    expect(joinDictation('  first  ', '  second  ', '  third ')).toBe('first second third');
  });
});
