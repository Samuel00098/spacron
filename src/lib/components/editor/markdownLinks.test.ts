import { describe, expect, it } from 'vitest';
import { headingSlug, resolveMarkdownLink } from './markdownLinks';

const file = 'C:\\work\\app\\docs\\guide.md';

describe('resolveMarkdownLink', () => {
  it('recognises web, mail and anchor links', () => {
    expect(resolveMarkdownLink('https://example.com/a?b=1#c', file)).toEqual({ kind: 'web', url: 'https://example.com/a?b=1#c' });
    expect(resolveMarkdownLink('www.example.com', file)).toEqual({ kind: 'web', url: 'https://www.example.com' });
    expect(resolveMarkdownLink('mailto:a@example.com', file)).toEqual({ kind: 'mail', url: 'mailto:a@example.com' });
    expect(resolveMarkdownLink('#Getting-Started', file)).toEqual({ kind: 'anchor', slug: 'getting-started' });
    expect(headingSlug('Getting Started!')).toBe('getting-started');
  });

  it('resolves file links against the folder of the Markdown file', () => {
    expect(resolveMarkdownLink('./my%20page.html#top', file)).toEqual({ kind: 'file', path: 'C:/work/app/docs/my page.html' });
    expect(resolveMarkdownLink('../README.md', file)).toEqual({ kind: 'file', path: 'C:/work/app/README.md' });
    expect(resolveMarkdownLink('D:\\other\\a.txt', file)).toEqual({ kind: 'file', path: 'D:/other/a.txt' });
  });

  it('ignores empty links and unsafe schemes', () => {
    expect(resolveMarkdownLink('', file)).toBeNull();
    expect(resolveMarkdownLink('javascript:alert(1)', file)).toBeNull();
    expect(resolveMarkdownLink('file:///etc/passwd', file)).toBeNull();
  });
});
