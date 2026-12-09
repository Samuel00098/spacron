import { describe, expect, it } from 'vitest';
import {
  extractMarkdownHeadings,
  isDescriptiveCaption,
  normalizeMarkdownFileDestinations,
  parseAlertMarker,
  splitArtifactSegments,
} from './markdownArtifact';
import { resolveMarkdownImageTarget } from './markdownLinks';

describe('splitArtifactSegments', () => {
  it('returns a single markdown segment when no carousels exist', () => {
    expect(splitArtifactSegments('# Title\n\nHello world')).toEqual([
      { kind: 'markdown', text: '# Title\n\nHello world' },
    ]);
  });

  it('splits four-backtick carousel blocks with nested triple-backtick code blocks', () => {
    const src = [
      '# Intro',
      '',
      '````carousel',
      '![Hero](./hero.png)',
      '<!-- slide -->',
      '```ts',
      'const x = 1;',
      '```',
      '````',
      '',
      'After carousel',
    ].join('\n');

    expect(splitArtifactSegments(src)).toEqual([
      { kind: 'markdown', text: '# Intro\n' },
      { kind: 'carousel', slides: ['![Hero](./hero.png)', '```ts\nconst x = 1;\n```'] },
      { kind: 'markdown', text: '\nAfter carousel' },
    ]);
  });

  it('ignores carousel text inside a normal fenced code block', () => {
    const src = ['````md', '```carousel', 'slide', '```', '````'].join('\n');
    const segments = splitArtifactSegments(src);
    expect(segments).toHaveLength(1);
    expect(segments[0].kind).toBe('markdown');
  });
});

describe('parseAlertMarker', () => {
  it('parses all five GitHub/Antigravity alert types', () => {
    expect(parseAlertMarker('[!NOTE]\nBackground context')).toEqual({
      kind: 'note',
      rest: 'Background context',
    });
    expect(parseAlertMarker('[!TIP] Keep it short')).toEqual({
      kind: 'tip',
      rest: 'Keep it short',
    });
    expect(parseAlertMarker('[!IMPORTANT]\nCritical step')).toEqual({
      kind: 'important',
      rest: 'Critical step',
    });
    expect(parseAlertMarker('[!WARNING]\nWatch out')).toEqual({
      kind: 'warning',
      rest: 'Watch out',
    });
    expect(parseAlertMarker('[!CAUTION]\nHigh risk')).toEqual({
      kind: 'caution',
      rest: 'High risk',
    });
    expect(parseAlertMarker('Regular blockquote text')).toBeNull();
  });
});

describe('extractMarkdownHeadings', () => {
  it('extracts headings outside fenced code blocks and deduplicates slugs', () => {
    const src = [
      '# Title',
      '```md',
      '# Not a heading',
      '```',
      '## Section',
      '### Section',
      '## [Link Title](https://example.com)',
    ].join('\n');

    expect(extractMarkdownHeadings(src)).toEqual([
      { level: 1, text: 'Title', slug: 'title' },
      { level: 2, text: 'Section', slug: 'section' },
      { level: 3, text: 'Section', slug: 'section-1' },
      { level: 2, text: 'Link Title', slug: 'link-title' },
    ]);
  });
});

describe('isDescriptiveCaption', () => {
  it('distinguishes real captions from bare filenames or generic labels', () => {
    expect(isDescriptiveCaption('Key art — Sunset Syndicate')).toBe(true);
    expect(isDescriptiveCaption('cover.png')).toBe(false);
    expect(isDescriptiveCaption('Image 1')).toBe(false);
    expect(isDescriptiveCaption('')).toBe(false);
  });
});

describe('normalizeMarkdownFileDestinations', () => {
  it('wraps Windows and relative file paths containing spaces in angle brackets', () => {
    expect(
      normalizeMarkdownFileDestinations(
        '![Sunset Syndicate GTA-Style Box Art](C:/Users/SMIDS MAN/.gemini/antigravity/brain/id/gta_style_box_art.jpg)',
      ),
    ).toBe(
      '![Sunset Syndicate GTA-Style Box Art](<C:/Users/SMIDS MAN/.gemini/antigravity/brain/id/gta_style_box_art.jpg>)',
    );

    expect(
      normalizeMarkdownFileDestinations('![Hero](C:\\Users\\SMIDS MAN\\art\\hero.png "Box Art")'),
    ).toBe('![Hero](<C:/Users/SMIDS MAN/art/hero.png> "Box Art")');

    expect(
      normalizeMarkdownFileDestinations('[Guide](./my docs/guide.md)'),
    ).toBe('[Guide](<./my docs/guide.md>)');
  });

  it('leaves standard titled URLs, angle-bracketed paths, and code blocks untouched', () => {
    expect(
      normalizeMarkdownFileDestinations('[Site](https://example.com/a "Example")'),
    ).toBe('[Site](https://example.com/a "Example")');

    expect(
      normalizeMarkdownFileDestinations('![Art](<C:/Users/SMIDS MAN/a.jpg>)'),
    ).toBe('![Art](<C:/Users/SMIDS MAN/a.jpg>)');

    expect(
      normalizeMarkdownFileDestinations('Inline `![Art](C:/Users/SMIDS MAN/a.jpg)` code'),
    ).toBe('Inline `![Art](C:/Users/SMIDS MAN/a.jpg)` code');

    const fenced = '```md\n![Art](C:/Users/SMIDS MAN/a.jpg)\n```';
    expect(normalizeMarkdownFileDestinations(fenced)).toBe(fenced);
  });
});

describe('resolveMarkdownImageTarget', () => {
  const file = 'C:\\work\\game\\docs\\bible.md';

  it('classifies remote URLs and resolves local relative/absolute/file URIs', () => {
    expect(resolveMarkdownImageTarget('https://example.com/a.png', file)).toEqual({
      kind: 'remote',
      url: 'https://example.com/a.png',
    });
    expect(resolveMarkdownImageTarget('./art/key%20art.png', file)).toEqual({
      kind: 'local',
      path: 'C:/work/game/docs/art/key art.png',
    });
    expect(resolveMarkdownImageTarget('file:///C:/Users/dev/img.png', file)).toEqual({
      kind: 'local',
      path: 'C:/Users/dev/img.png',
    });
    expect(resolveMarkdownImageTarget('file://C:/Users/dev/img.png', file)).toEqual({
      kind: 'local',
      path: 'C:/Users/dev/img.png',
    });
    expect(resolveMarkdownImageTarget('/C:/Users/dev/img.png', file)).toEqual({
      kind: 'local',
      path: 'C:/Users/dev/img.png',
    });
    expect(resolveMarkdownImageTarget('javascript:alert(1)', file)).toBeNull();
  });
});
