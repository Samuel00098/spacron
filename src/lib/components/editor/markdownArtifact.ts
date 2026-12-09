/**
 * Pure Markdown preprocessing and outline helpers for the Antigravity-style
 * Artifact view (`MarkdownArtifactView.tsx`).
 *
 * Handles:
 * - Splitting ```` ```carousel ```` / ````` ````carousel ````` fenced blocks
 *   (separated by `<!-- slide -->`) into structured carousel segments.
 * - Extracting GitHub / Antigravity alert callouts (`> [!NOTE]`, `[!TIP]`,
 *   `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`).
 * - Collecting document headings for the collapsible Table of Contents.
 */

import { headingSlug } from './markdownLinks';

export type ArtifactSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'carousel'; slides: string[] };

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export interface ArtifactHeading {
  level: number;
  text: string;
  slug: string;
}

const ALERT_META: Record<AlertKind, { label: string }> = {
  note: { label: 'Note' },
  tip: { label: 'Tip' },
  important: { label: 'Important' },
  warning: { label: 'Warning' },
  caution: { label: 'Caution' },
};

export function alertLabel(kind: AlertKind): string {
  return ALERT_META[kind].label;
}

/**
 * Split a Markdown document into alternating plain-markdown and carousel
 * segments. Supports 3+ backtick or tilde fences whose info string is
 * `carousel` (e.g. ```` ````carousel ```` nesting triple-backtick code blocks).
 */
export function splitArtifactSegments(source: string): ArtifactSegment[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const segments: ArtifactSegment[] = [];
  let mdBuffer: string[] = [];

  const flushMarkdown = () => {
    const text = mdBuffer.join('\n');
    if (text.trim()) segments.push({ kind: 'markdown', text });
    mdBuffer = [];
  };

  let i = 0;
  let outerFenceChar: '`' | '~' | null = null;
  let outerFenceLen = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Track non-carousel fenced code blocks so a literal `carousel` inside a
    // documentation code sample isn't misinterpreted as a real carousel.
    if (outerFenceChar) {
      mdBuffer.push(line);
      const closeRe = new RegExp(`^\\s{0,3}${outerFenceChar}{${outerFenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        outerFenceChar = null;
        outerFenceLen = 0;
      }
      i += 1;
      continue;
    }

    const fenceMatch = /^(\s{0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[2];
      const info = fenceMatch[3].trim().toLowerCase();
      if (info === 'carousel') {
        const fenceChar = fence[0];
        const fenceLen = fence.length;
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        const innerLines: string[] = [];
        let j = i + 1;
        let closed = false;
        while (j < lines.length) {
          if (closeRe.test(lines[j])) {
            closed = true;
            break;
          }
          innerLines.push(lines[j]);
          j += 1;
        }
        if (closed) {
          flushMarkdown();
          const rawBody = innerLines.join('\n');
          const slides = rawBody
            .split(/^\s*<!--\s*slide\s*-->\s*$/im)
            .map((slide) => slide.trim())
            .filter(Boolean);
          if (slides.length) {
            segments.push({ kind: 'carousel', slides });
          }
          i = j + 1;
          continue;
        }
      } else {
        outerFenceChar = fence[0] as '`' | '~';
        outerFenceLen = fence.length;
      }
    }

    mdBuffer.push(line);
    i += 1;
  }

  flushMarkdown();
  return segments;
}

/**
 * Inspect the opening marker of a rendered blockquote element's first paragraph
 * to detect GitHub / Antigravity alerts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`,
 * `[!WARNING]`, `[!CAUTION]`).
 */
export function parseAlertMarker(text: string): { kind: AlertKind; rest: string } | null {
  const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]+|$)([\s\S]*)$/i.exec(text);
  if (!match) return null;
  return {
    kind: match[1].toLowerCase() as AlertKind,
    rest: match[2],
  };
}

/**
 * Extract ATX headings (`#`..`######`) outside fenced code blocks for the
 * Artifact view's Table of Contents.
 */
export function extractMarkdownHeadings(source: string): ArtifactHeading[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const out: ArtifactHeading[] = [];
  const seen = new Map<string, number>();

  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar) {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      fenceChar = fence[1][0] as '`' | '~';
      fenceLen = fence[1].length;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (!heading) continue;
    const level = heading[1].length;
    const text = heading[2]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*_~]/g, '')
      .trim();
    if (!text) continue;
    const base = headingSlug(text) || 'section';
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.push({ level, text, slug: count ? `${base}-${count}` : base });
  }

  return out;
}

/** True when an image alt string looks like a meaningful caption rather than a bare filename. */
export function isDescriptiveCaption(alt: string): boolean {
  const trimmed = alt.trim();
  if (!trimmed) return false;
  if (/^image\s*\d*$/i.test(trimmed)) return false;
  if (/^[^\s/\\]+\.(?:png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(trimmed)) return false;
  return true;
}

const FILE_PATH_LIKE =
  /^(?:file:\/\/|[a-z]:[\\/]|\/|\.\.?[\\/])|[\\/]|\.(?:png|jpe?g|gif|webp|bmp|svg|avif|ico|mp4|webm|mov|mp3|wav|pdf|docx?|md|txt|json|ya?ml|toml|html?|css|jsx?|tsx?|rs|py|go|java|sh|ps1)(?:[#?].*)?$/i;

function rewriteLineDestinations(line: string): string {
  // Split out inline code spans (`...`) so code examples are never rewritten.
  const parts = line.split(/(`+[^`]*`+)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(/(!?\[(?:[^\]\\]|\\.)*\])\(([^)\r\n]+)\)/g, (full, label: string, rawInner: string) => {
        const trimmed = rawInner.trim();
        if (!trimmed || trimmed.startsWith('<')) return full;

        // Preserve optional Markdown link/image title: `dest "Title"` or `dest 'Title'`.
        const titleMatch = /^(.+?)\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/.exec(trimmed);
        const dest = (titleMatch ? titleMatch[1] : trimmed).trim();
        const title = titleMatch ? ` ${titleMatch[2]}` : '';

        if (!/\s/.test(dest) || !FILE_PATH_LIKE.test(dest)) return full;
        const normalized = /^[a-z]:\\/i.test(dest) ? dest.replace(/\\/g, '/') : dest;
        return `${label}(<${normalized}>${title})`;
      });
    })
    .join('');
}

/**
 * Wrap unescaped local file paths containing spaces (such as
 * `![Art](C:/Users/SMIDS MAN/...)`) in CommonMark angle brackets `(<...>)` so
 * strict CommonMark parsers (`marked`, TipTap) recognize them as images/links
 * rather than leaving them as raw text. Code fences and inline code are untouched.
 */
export function normalizeMarkdownFileDestinations(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  return lines
    .map((line) => {
      if (fenceChar) {
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(line)) {
          fenceChar = null;
          fenceLen = 0;
        }
        return line;
      }
      const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        fenceChar = fence[1][0] as '`' | '~';
        fenceLen = fence[1].length;
        return line;
      }
      return rewriteLineDestinations(line);
    })
    .join('\n');
}
