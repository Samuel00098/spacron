import { describe, expect, it } from 'vitest';
import { imageSources, parseInline, parseMarkdown, parseVisualDirective, type Block } from './markdown';

/** The plain text of a run of inline nodes. */
function flat(nodes: ReturnType<typeof parseInline>): string {
  return nodes.map((node) => node.text).join('');
}

describe('parseInline', () => {
  it('marks bold, italic, strike and code', () => {
    expect(parseInline('**a** *b* ~~c~~ `d`')).toEqual([
      { bold: true, text: 'a' },
      { text: ' ' },
      { italic: true, text: 'b' },
      { text: ' ' },
      { strike: true, text: 'c' },
      { text: ' ' },
      { code: true, text: 'd' },
    ]);
  });

  it('nests marks', () => {
    expect(parseInline('**bold _and_ more**')).toEqual([
      { bold: true, text: 'bold ' },
      { bold: true, italic: true, text: 'and' },
      { bold: true, text: ' more' },
    ]);
  });

  it('leaves underscores inside words alone', () => {
    expect(parseInline('phone_link_notify')).toEqual([{ text: 'phone_link_notify' }]);
  });

  it('keeps a code span verbatim', () => {
    expect(parseInline('use ``a `b` c``')).toEqual([
      { text: 'use ' },
      { code: true, text: 'a `b` c' },
    ]);
  });

  it('reads links and autolinks', () => {
    expect(parseInline('[docs](https://example.com "t")')).toEqual([
      { href: 'https://example.com', text: 'docs' },
    ]);
    expect(parseInline('<https://example.com>')).toEqual([
      { href: 'https://example.com', text: 'https://example.com' },
    ]);
    expect(parseInline('<mailto:a@b.co>')).toEqual([{ href: 'mailto:a@b.co', text: 'a@b.co' }]);
  });

  it('reads images, including inside a link', () => {
    expect(parseInline('![a shot](generations/x.png)')).toEqual([
      { text: 'a shot', image: { src: 'generations/x.png', alt: 'a shot' } },
    ]);
    expect(parseInline('[![a](x.png)](https://e.co)')).toEqual([
      { href: 'https://e.co', text: 'a', image: { src: 'x.png', alt: 'a' } },
    ]);
  });

  it('honours backslash escapes', () => {
    expect(flat(parseInline('\\*not italic\\*'))).toBe('*not italic*');
  });

  it('leaves an unclosed delimiter as text', () => {
    expect(flat(parseInline('2 * 3 * 4 is not 5*6'))).toBe('2 * 3 * 4 is not 5*6');
  });
});

describe('parseMarkdown', () => {
  it('reads ATX and setext headings', () => {
    expect(parseMarkdown('## Hello ##')).toEqual([
      { type: 'heading', level: 2, inline: [{ text: 'Hello' }] },
    ]);
    expect(parseMarkdown('Title\n=====')).toEqual([
      { type: 'heading', level: 1, inline: [{ text: 'Title' }] },
    ]);
    expect(parseMarkdown('Title\n-----')).toEqual([
      { type: 'heading', level: 2, inline: [{ text: 'Title' }] },
    ]);
  });

  it('joins a paragraph and splits on a blank line', () => {
    expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([
      { type: 'paragraph', inline: [{ text: 'one\ntwo' }] },
      { type: 'paragraph', inline: [{ text: 'three' }] },
    ]);
  });

  it('reads a fenced block with a language and keeps it verbatim', () => {
    const blocks = parseMarkdown('```ts meta\nconst a = 1;\n\n# not a heading\n```');
    expect(blocks).toEqual([{ type: 'code', lang: 'ts', text: 'const a = 1;\n\n# not a heading' }]);
  });

  it('closes a fence only on a run at least as long', () => {
    expect(parseMarkdown('````\n```\nx\n````')).toEqual([
      { type: 'code', lang: '', text: '```\nx' },
    ]);
  });

  it('reads a rule', () => {
    expect(parseMarkdown('a\n\n---\n\nb')[1]).toEqual({ type: 'rule' });
  });

  it('reads a bullet list', () => {
    expect(parseMarkdown('- one\n- two')).toEqual([
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          { blocks: [{ type: 'paragraph', inline: [{ text: 'one' }] }], checked: undefined },
          { blocks: [{ type: 'paragraph', inline: [{ text: 'two' }] }], checked: undefined },
        ],
      },
    ]);
  });

  it('reads an ordered list with its start', () => {
    const [list] = parseMarkdown('3. three\n4. four') as [Extract<Block, { type: 'list' }>];
    expect(list.ordered).toBe(true);
    expect(list.start).toBe(3);
    expect(list.items).toHaveLength(2);
  });

  it('nests a list inside an item', () => {
    const [list] = parseMarkdown('- a\n  - b\n  - c\n- d') as [Extract<Block, { type: 'list' }>];
    expect(list.items).toHaveLength(2);
    expect(list.items[0].blocks).toEqual([
      { type: 'paragraph', inline: [{ text: 'a' }] },
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          { blocks: [{ type: 'paragraph', inline: [{ text: 'b' }] }], checked: undefined },
          { blocks: [{ type: 'paragraph', inline: [{ text: 'c' }] }], checked: undefined },
        ],
      },
    ]);
  });

  it('keeps an indented code block inside an item', () => {
    const [list] = parseMarkdown('- run it:\n\n  ```sh\n  npm test\n  ```') as [
      Extract<Block, { type: 'list' }>,
    ];
    expect(list.items[0].blocks).toEqual([
      { type: 'paragraph', inline: [{ text: 'run it:' }] },
      { type: 'code', lang: 'sh', text: 'npm test' },
    ]);
  });

  it('reads task items', () => {
    const [list] = parseMarkdown('- [x] done\n- [ ] open') as [Extract<Block, { type: 'list' }>];
    expect(list.items.map((item) => item.checked)).toEqual([true, false]);
    expect(list.items[0].blocks).toEqual([{ type: 'paragraph', inline: [{ text: 'done' }] }]);
  });

  it('reads a blockquote', () => {
    expect(parseMarkdown('> quoted\n> more')).toEqual([
      { type: 'quote', blocks: [{ type: 'paragraph', inline: [{ text: 'quoted\nmore' }] }] },
    ]);
  });

  it('reads a GFM table with alignment', () => {
    const blocks = parseMarkdown('| a | b | c |\n| :- | :-: | -: |\n| 1 | 2 |\n');
    expect(blocks).toEqual([
      {
        type: 'table',
        header: [[{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]],
        align: ['left', 'center', 'right'],
        rows: [[[{ text: '1' }], [{ text: '2' }], []]],
      },
    ]);
  });

  it('starts a table that follows a paragraph', () => {
    const blocks = parseMarkdown('Totals:\n| a |\n| - |\n| 1 |');
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'table']);
  });

  it('keeps a pipe row without a divider as a paragraph', () => {
    expect(parseMarkdown('| a | b |').map((block) => block.type)).toEqual(['paragraph']);
  });

  it('normalises carriage returns', () => {
    expect(parseMarkdown('# a\r\n\r\nb')).toEqual([
      { type: 'heading', level: 1, inline: [{ text: 'a' }] },
      { type: 'paragraph', inline: [{ text: 'b' }] },
    ]);
  });
});

describe('imageSources', () => {
  it('finds every image once, in order', () => {
    const blocks = parseMarkdown(
      '![a](one.png)\n\n> ![b](two.png)\n\n- ![c](one.png)\n\n| h |\n| - |\n| ![d](three.png) |',
    );
    expect(imageSources(blocks)).toEqual(['one.png', 'two.png', 'three.png']);
  });
});

it('keeps a visual between paragraphs and consumes malformed tables', () => {
  const directive = '::spacron-visual{file="chart_one.html"}';
  expect(parseMarkdown(['before', directive, 'after'].join('\n'))[1]).toEqual({
    type: 'paragraph', inline: [{text: directive}],
  });
  expect(parseMarkdown('a|b\n---|---|---')).toHaveLength(1);
});


describe('artifact extensions', () => {
  it('parses GitHub / Antigravity callout alerts', () => {
    const blocks = parseMarkdown('> [!WARNING]\n> Check **carefully**\n>\n> Second line');
    expect(blocks).toEqual([
      {
        type: 'alert',
        kind: 'warning',
        blocks: [
          { type: 'paragraph', inline: [{ text: 'Check ' }, { text: 'carefully', bold: true }] },
          { type: 'paragraph', inline: [{ text: 'Second line' }] },
        ],
      },
    ]);
  });

  it('parses same-line callout alerts', () => {
    const [block] = parseMarkdown('> [!TIP] Fast shortcut');
    expect(block).toEqual({
      type: 'alert',
      kind: 'tip',
      blocks: [{ type: 'paragraph', inline: [{ text: 'Fast shortcut' }] }],
    });
  });

  it('parses carousel blocks with nested code fences and images', () => {
    const md = [
      '````carousel',
      '![First](one.png)',
      '<!-- slide -->',
      '```ts',
      'const x = 1;',
      '```',
      '````',
    ].join('\n');
    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('carousel');
    if (blocks[0].type === 'carousel') {
      expect(blocks[0].slides).toHaveLength(2);
      expect(blocks[0].slides[1][0]).toEqual({ type: 'code', lang: 'ts', text: 'const x = 1;' });
    }
    expect(imageSources(blocks)).toEqual(['one.png']);
  });

  it('parses visual directive file and optional title', () => {
    expect(parseVisualDirective('::spacron-visual{file="metrics.html" title="Latency Overview"}')).toEqual({
      file: 'metrics.html',
      title: 'Latency Overview',
    });
    expect(parseVisualDirective('::spacron-visual{file="bad/../x.html"}')).toBeNull();
  });
});
