import { describe, expect, it } from 'vitest';
import { headingSlug, resolveMarkdownImageSrc, resolveMarkdownLink } from './markdownLinks';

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

describe('resolveMarkdownImageSrc', () => {
  const toAsset = (p: string) => `spacron-asset://local/?path=${encodeURIComponent(p)}`;

  it('passes through remote, data, blob, and asset URLs unchanged', () => {
    expect(resolveMarkdownImageSrc('https://example.com/hero.jpg', file, toAsset)).toBe('https://example.com/hero.jpg');
    expect(resolveMarkdownImageSrc('data:image/png;base64,abc', file, toAsset)).toBe('data:image/png;base64,abc');
    expect(resolveMarkdownImageSrc('blob:http://localhost/123', file, toAsset)).toBe('blob:http://localhost/123');
    expect(resolveMarkdownImageSrc('spacron-asset://local/?path=foo', file, toAsset)).toBe('spacron-asset://local/?path=foo');
  });

  it('resolves relative and absolute local paths via the converter', () => {
    expect(resolveMarkdownImageSrc('./assets/hero%20art.jpg', file, toAsset)).toBe(
      toAsset('C:/work/app/docs/assets/hero art.jpg'),
    );
    expect(resolveMarkdownImageSrc('images/cover.png', file, toAsset)).toBe(
      toAsset('C:/work/app/docs/images/cover.png'),
    );
    expect(resolveMarkdownImageSrc('../shared/logo.png?v=1', file, toAsset)).toBe(
      toAsset('C:/work/app/shared/logo.png'),
    );
    expect(resolveMarkdownImageSrc('D:\\art\\poster.jpg', file, toAsset)).toBe(
      toAsset('D:/art/poster.jpg'),
    );
  });

  it('resolves file:// URIs on Windows and POSIX', () => {
    expect(resolveMarkdownImageSrc('file:///C:/work/art/cover%201.png', file, toAsset)).toBe(
      toAsset('C:/work/art/cover 1.png'),
    );
    expect(resolveMarkdownImageSrc('file:///Users/dev/img.png', '/Users/dev/docs/a.md', toAsset)).toBe(
      toAsset('/Users/dev/img.png'),
    );
  });

  it('leaves empty strings and unknown schemes untouched', () => {
    expect(resolveMarkdownImageSrc('', file, toAsset)).toBe('');
    expect(resolveMarkdownImageSrc('javascript:alert(1)', file, toAsset)).toBe('javascript:alert(1)');
  });
});
