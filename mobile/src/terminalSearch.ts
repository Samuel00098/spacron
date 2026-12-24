export type Match = { line: number; start: number; end: number };

// Some characters change length in lower case, which would shift the positions.
const fold = (text: string) => text.replace(/[^\x00-\x7f]|[A-Z]/g, (char) => {
  const lower = char.toLowerCase();
  return lower.length === char.length ? lower : char;
});

export function findMatches(lines: { text: string }[][], query: string): Match[] {
  const search = fold(query);
  if (!search.trim()) return [];
  return lines.flatMap((spans, line) => {
    const text = fold(spans.map((span) => span.text).join(''));
    const found: Match[] = [];
    for (let at = text.indexOf(search); at >= 0; at = text.indexOf(search, at + search.length)) {
      found.push({ line, start: at, end: at + search.length });
    }
    return found;
  });
}

/** Splits styled spans at the matches and marks the matched parts. */
export function highlight<T extends { text: string }>(spans: T[], matches: Match[]): (T & { match?: Match })[] {
  if (!matches.length) return spans;
  const parts: (T & { match?: Match })[] = [];
  let offset = 0;
  for (const span of spans) {
    const end = offset + span.text.length;
    let at = offset;
    for (const match of matches) {
      const from = Math.max(at, match.start);
      const to = Math.min(end, match.end);
      if (from >= to) continue;
      if (from > at) parts.push({ ...span, text: span.text.slice(at - offset, from - offset) });
      parts.push({ ...span, text: span.text.slice(from - offset, to - offset), match });
      at = to;
    }
    if (at < end) parts.push({ ...span, text: span.text.slice(at - offset) });
    offset = end;
  }
  return parts;
}
