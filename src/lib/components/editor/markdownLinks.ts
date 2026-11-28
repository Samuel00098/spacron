/** Where a link written in a Markdown file leads. */
export type MarkdownLink =
  | { kind: 'web'; url: string }
  | { kind: 'mail'; url: string }
  | { kind: 'anchor'; slug: string }
  | { kind: 'file'; path: string };

export function headingSlug(text: string): string {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-');
}

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** Resolve `href` as written in the file at `filePath`; null for anything not worth opening. */
export function resolveMarkdownLink(href: string, filePath: string): MarkdownLink | null {
  const link = href.trim();
  if (!link) return null;
  if (link.startsWith('#')) return { kind: 'anchor', slug: decode(link.slice(1)).toLowerCase() };
  if (/^https?:\/\//i.test(link)) return { kind: 'web', url: link };
  if (/^www\./i.test(link)) return { kind: 'web', url: `https://${link}` };
  if (/^mailto:/i.test(link)) return { kind: 'mail', url: link };

  const target = decode(link.split(/[?#]/)[0]).replace(/\\/g, '/');
  const isDrivePath = /^[a-z]:\//i.test(target);
  // Any other scheme (javascript:, data:, file: …) is left alone.
  if (!target || (!isDrivePath && /^[a-z][a-z0-9+.-]*:/i.test(target))) return null;

  const folder = filePath.replace(/\\/g, '/').replace(/\/[^/]*$/, '');
  const joined = isDrivePath || target.startsWith('/') ? target : `${folder}/${target}`;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return { kind: 'file', path: parts.join('/') };
}
