import { describe, expect, it } from 'vitest';
import { projectHolding } from './launch-targets';

describe('projectHolding', () => {
  it('picks the deepest project that contains the file', () => {
    expect(projectHolding('C:\\work\\app\\docs\\a.md', ['C:\\work', 'c:\\Work\\App'])).toBe('c:\\Work\\App');
  });

  it('does not match a folder that only shares a prefix', () => {
    expect(projectHolding('/home/me/app-two/a.md', ['/home/me/app'])).toBeNull();
  });
});
