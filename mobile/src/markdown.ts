/**
 * Markdown for the phone's chat thread.
 *
 * The desktop renders a reply with `marked` + DOMPurify into real DOM
 * (`TerminalChatView`'s `Markdown`). React Native has no DOM, so the same
 * document is parsed here into a block tree that `Markdown.tsx` draws with
 * native views. Keep this file pure (no React, no RN imports) so it stays
 * unit-testable, and keep the supported syntax in step with the desktop's
 * `marked` options: GFM on, `breaks: true`.
 */

export type Marks = {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
};

export type InlineNode = Marks & {
  text: string;
  /** Set when this node is an image rather than text; `text` is its alt. */
  image?: { src: string; alt: string };
};

export type ListItem = { blocks: Block[]; checked?: boolean };

export type TableAlign = 'left' | 'center' | 'right';

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export type VisualDirective = { file: string; title: string | null };

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inline: InlineNode[] }
  | { type: 'paragraph'; inline: InlineNode[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'alert'; kind: AlertKind; blocks: Block[] }
  | { type: 'carousel'; slides: Block[][] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'rule' }
  | { type: 'table'; header: InlineNode[][]; align: TableAlign[]; rows: InlineNode[][][] };

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\n]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}>[ \t]?/;
const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([\s\S]*))?$/i;
const SLIDE_SPLIT = /^[ \t]*<!--[ \t]*slide[ \t]*-->[ \t]*$/im;
const BULLET = /^([ \t]*)([-*+])[ \t]+(.*)$/;
const ORDERED = /^([ \t]*)(\d{1,9})[.)][ \t]+(.*)$/;
const DIVIDER_ROW = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;
const ESCAPABLE = /[\\`*_~[\]()!#>+\-.|]/;

/** The one-line visual directive. A reply's visuals are split out before this runs. */
export const VISUAL_LINE = /^ {0,3}::spacron-visual\{[^\n]*\}[ \t]*$/;

/** Parse `::spacron-visual{file="chart.html" title="Usage"}` into its file & optional title. */
export function parseVisualDirective(line: string): VisualDirective | null {
  const m = /^ {0,3}::spacron-visual\{([^\n]*)\}[ \t]*$/.exec(line);
  if (!m) return null;
  const attrs = new Map<string, string>();
  let rest = m[1].trim();
  while (rest) {
    const attr = /^([a-z]+)="([^"\\\u0000-\u001f]*)"\s*/.exec(rest);
    if (!attr || attrs.has(attr[1])) return null;
    attrs.set(attr[1], attr[2]);
    rest = rest.slice(attr[0].length);
  }
  const file = attrs.get('file') ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/.test(file) || file.includes('..') || file.length > 128) return null;
  return { file, title: attrs.get('title')?.trim().slice(0, 120) || null };
}

function tabsOut(line: string): string {
  return line.replace(/\t/g, '    ');
}

function indentOf(line: string): number {
  const m = /^ */.exec(tabsOut(line));
  return m ? m[0].length : 0;
}

/** `[label](href "title")` starting at `start` (which must be the `[`). */
function matchLink(src: string, start: number): { label: string; href: string; end: number } | null {
  let depth = 0;
  let i = start;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '[') depth += 1;
    else if (ch === ']') { depth -= 1; if (depth === 0) break; }
  }
  if (depth !== 0 || src[i] !== ']' || src[i + 1] !== '(') return null;
  const label = src.slice(start + 1, i);
  let j = i + 2;
  let round = 1;
  for (; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '\\') { j += 1; continue; }
    if (ch === '(') round += 1;
    else if (ch === ')') { round -= 1; if (round === 0) break; }
    else if (ch === '\n') return null;
  }
  if (round !== 0) return null;
  let target = src.slice(i + 2, j).trim();
  const titled = /^(<[^>]*>|[^\s]+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?$/.exec(target);
  if (titled) target = titled[1];
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
  return { label, href: target, end: j + 1 };
}

function closingRun(src: string, from: number, token: string, loose: boolean): number {
  for (let i = from; i <= src.length - token.length; i += 1) {
    if (src[i] === '\\') { i += 1; continue; }
    if (!src.startsWith(token, i)) continue;
    if (i === from) continue;
    if (/\s/.test(src[i - 1])) continue;
    // A longer run of the same char is a different delimiter.
    if (src[i + token.length] === token[0] && !loose) continue;
    if (!loose && /[A-Za-z0-9]/.test(src[i + token.length] ?? '')) continue;
    return i;
  }
  return -1;
}

export function parseInline(src: string, marks: Marks = {}): InlineNode[] {
  const out: InlineNode[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ ...marks, text: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && ESCAPABLE.test(src[i + 1] ?? '')) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(src.slice(i))![0];
      const end = src.indexOf(run, i + run.length);
      if (end > -1 && !src.startsWith(run + '`', end)) {
        flush();
        let body = src.slice(i + run.length, end).replace(/\n/g, ' ');
        if (body.length > 2 && body.startsWith(' ') && body.endsWith(' ')) body = body.slice(1, -1);
        out.push({ ...marks, code: true, text: body });
        i = end + run.length;
        continue;
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      const link = matchLink(src, i + 1);
      if (link) {
        flush();
        out.push({ ...marks, text: link.label, image: { src: link.href, alt: link.label } });
        i = link.end;
        continue;
      }
    }
    if (ch === '[') {
      const link = matchLink(src, i);
      if (link) {
        flush();
        const inner = parseInline(link.label, { ...marks, href: link.href });
        out.push(...(inner.length ? inner : [{ ...marks, href: link.href, text: link.href }]));
        i = link.end;
        continue;
      }
    }
    if (ch === '<') {
      const auto = /^<((?:https?:\/\/|mailto:|spacron-(?:thread|bot|project|arena):\/\/)[^>\s]*)>/.exec(src.slice(i));
      if (auto) {
        flush();
        out.push({ ...marks, href: auto[1], text: auto[1].replace(/^mailto:/, '') });
        i += auto[0].length;
        continue;
      }
    }
    if (ch === '~' && src[i + 1] === '~' && !marks.strike) {
      const end = closingRun(src, i + 2, '~~', true);
      if (end > -1) {
        flush();
        out.push(...parseInline(src.slice(i + 2, end), { ...marks, strike: true }));
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const word = ch === '_' && /[A-Za-z0-9]/.test(src[i - 1] ?? '');
      const double = src[i + 1] === ch;
      const token = double ? ch + ch : ch;
      const blocked = double ? marks.bold : marks.italic;
      if (!word && !blocked && !/[\s]/.test(src[i + token.length] ?? ' ')) {
        const end = closingRun(src, i + token.length, token, ch === '*');
        if (end > -1) {
          flush();
          const inner = { ...marks, ...(double ? { bold: true } : { italic: true }) };
          out.push(...parseInline(src.slice(i + token.length, end), inner));
          i = end + token.length;
          continue;
        }
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  const body = line.trim();
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '\\' && body[i + 1] === '|') { cell += '|'; i += 1; continue; }
    if (body[i] === '|') { cells.push(cell); cell = ''; continue; }
    cell += body[i];
  }
  cells.push(cell);
  if (cells.length && cells[0].trim() === '') cells.shift();
  if (cells.length && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map((value) => value.trim());
}

function alignOf(cell: string): TableAlign {
  const body = cell.trim();
  if (body.startsWith(':') && body.endsWith(':')) return 'center';
  if (body.endsWith(':')) return 'right';
  return 'left';
}

function isBlockStart(line: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line) ||
    VISUAL_LINE.test(line)
  );
}

export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i += 1; continue; }

    if (VISUAL_LINE.test(line)) {
      blocks.push({ type: 'paragraph', inline: [{text: line.trim()}] });
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const width = fence[1].length;
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const close = new RegExp(`^ {0,3}\\${marker}{${width},}[ \\t]*$`).exec(lines[i]);
        if (close) { i += 1; break; }
        body.push(lines[i]);
        i += 1;
      }
      const lang = fence[2].trim().split(/\s+/)[0] ?? '';
      const raw = body.join('\n');
      if (lang.toLowerCase() === 'carousel') {
        const slides = raw
          .split(SLIDE_SPLIT)
          .map((slide) => parseMarkdown(slide.trim()))
          .filter((slideBlocks) => slideBlocks.length > 0);
        if (slides.length > 0) {
          blocks.push({ type: 'carousel', slides });
          continue;
        }
      }
      blocks.push({ type: 'code', lang, text: raw });
      continue;
    }

    if (RULE.test(line)) { blocks.push({ type: 'rule' }); i += 1; continue; }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, inline: parseInline(heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim()) });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (QUOTE.test(lines[i]) || (lines[i].trim() && !isBlockStart(lines[i])))) {
        body.push(lines[i].replace(QUOTE, ''));
        i += 1;
      }
      const alertMatch = body.length ? ALERT_MARKER.exec(body[0].trim()) : null;
      if (alertMatch) {
        const kind = alertMatch[1].toLowerCase() as AlertKind;
        const rest = (alertMatch[2] ?? '').trim();
        const alertLines = rest ? [rest, ...body.slice(1)] : body.slice(1);
        blocks.push({ type: 'alert', kind, blocks: parseMarkdown(alertLines.join('\n')) });
      } else {
        blocks.push({ type: 'quote', blocks: parseMarkdown(body.join('\n')) });
      }
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const first = (bullet ?? ordered)!;
      const baseIndent = indentOf(first[1] + ' ');
      const start = isOrdered ? Number(ordered![2]) : 1;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const current = lines[i];
        if (!current.trim()) {
          // A blank line ends the list unless an indented line follows.
          const next = lines[i + 1] ?? '';
          if (!next.trim() || indentOf(next) <= baseIndent) break;
          i += 1;
          continue;
        }
        const b = BULLET.exec(current);
        const o = ORDERED.exec(current);
        const marker = isOrdered ? o : b;
        if (!marker || indentOf(marker[1] + ' ') > baseIndent + 1) break;
        const contentIndent = tabsOut(current).indexOf(marker[3], baseIndent) ;
        const body = [marker[3]];
        i += 1;
        while (i < lines.length) {
          const follow = lines[i];
          if (!follow.trim()) {
            const next = lines[i + 1] ?? '';
            if (next.trim() && indentOf(next) >= contentIndent) { body.push(''); i += 1; continue; }
            break;
          }
          if (indentOf(follow) >= contentIndent) {
            body.push(tabsOut(follow).slice(contentIndent));
            i += 1;
            continue;
          }
          if (BULLET.test(follow) || ORDERED.test(follow) || isBlockStart(follow)) break;
          body.push(follow.trim());
          i += 1;
        }
        const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
        if (task) body[0] = body[0].slice(task[0].length);
        items.push({ blocks: parseMarkdown(body.join('\n')), checked: task ? task[1] !== ' ' : undefined });
      }
      blocks.push({ type: 'list', ordered: isOrdered, start, items });
      continue;
    }

    if (line.includes('|') && DIVIDER_ROW.test(lines[i + 1] ?? '')) {
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map(alignOf);
      if (header.length && align.length === header.length) {
        i += 2;
        const rows: InlineNode[][][] = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const cells = splitRow(lines[i]);
          while (cells.length < header.length) cells.push('');
          rows.push(cells.slice(0, header.length).map((cell) => parseInline(cell)));
          i += 1;
        }
        blocks.push({ type: 'table', header: header.map((cell) => parseInline(cell)), align, rows });
        continue;
      }
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (!isBlockStart(lines[i]) || (para.length && SETEXT.test(lines[i])))) {
      if (para.length && SETEXT.test(lines[i])) {
        const level = lines[i].trim().startsWith('=') ? 1 : 2;
        blocks.push({ type: 'heading', level, inline: parseInline(para.join('\n').trim()) });
        para.length = 0;
        i += 1;
        break;
      }
      if (para.length && lines[i].includes('|') && DIVIDER_ROW.test(lines[i + 1] ?? '')) break;
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) blocks.push({ type: 'paragraph', inline: parseInline(para.join('\n').trim()) });
  }

  return blocks;
}

/** Every image source a parsed document references, in order, without repeats. */
export function imageSources(blocks: Block[]): string[] {
  const found: string[] = [];
  const walkInline = (nodes: InlineNode[]) => {
    for (const node of nodes) if (node.image && !found.includes(node.image.src)) found.push(node.image.src);
  };
  const walk = (list: Block[]) => {
    for (const block of list) {
      if (block.type === 'paragraph' || block.type === 'heading') walkInline(block.inline);
      else if (block.type === 'quote' || block.type === 'alert') walk(block.blocks);
      else if (block.type === 'carousel') for (const slide of block.slides) walk(slide);
      else if (block.type === 'list') for (const item of block.items) walk(item.blocks);
      else if (block.type === 'table') {
        block.header.forEach(walkInline);
        block.rows.forEach((row) => row.forEach(walkInline));
      }
    }
  };
  walk(blocks);
  return found;
}
