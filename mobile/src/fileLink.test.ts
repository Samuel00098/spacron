import { expect, test } from 'vitest';
import { fileLink } from './fileLink';

test('project documents resolve sibling links and desktop file URLs',()=>{
  expect(fileLink('../a%20b.md#read','','docs/intro.md')).toBe('a b.md');
  expect(fileLink('file:///C:/repo/a.ts:15','c:\\Repo')).toBe('a.ts');
  expect(fileLink('/repo/docs/a.md','/repo')).toBe('docs/a.md');
});
test('outside paths and non-file links stay out of the browser',()=>{
  for (const link of ['../secret','%2E%2E/secret','/repo2/private','https://example.com','javascript:foo','#top','%zz'])
    expect(fileLink(link,'/repo')).toBeUndefined();
});
