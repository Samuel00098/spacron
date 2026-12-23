import { expect, it } from 'vitest';
import { shortTitle } from './shortTitle';

it('leaves a short title alone', () => expect(shortTitle(' Fix  login ', 40)).toBe('Fix login'));
it('cuts at a word end and drops the dangling punctuation', () => {
  expect(shortTitle('Please help me fix the sidebar, because it keeps jumping', 32)).toBe('Please help me fix the sidebar');
});
it('keeps a word that ends exactly at the limit', () => expect(shortTitle('Fix the login page', 9)).toBe('Fix the'));
it('cuts one long word', () => expect(shortTitle('a'.repeat(50), 10)).toBe('a'.repeat(10)));
