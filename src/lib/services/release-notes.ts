/**
 * Extracts update-card highlights from Markdown or GitHub's rendered HTML.
 */

export interface ReleaseHeadline {
  title: string;
  text: string;
}

export interface ReleaseHighlights {
  items: ReleaseHeadline[];
  /** Bullets that did not fit in `items`. */
  more: number;
}

/** What every release published before its notes were sent with it. */
const PLACEHOLDER = /^see the changelog\b/i;

function plain(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function releaseHighlights(notes: string | null | undefined, limit = 6): ReleaseHighlights {
  const source = (notes ?? '').replace(/\r\n/g, '\n').trim();
  if (!source || PLACEHOLDER.test(source)) return { items: [], more: 0 };
  const all: ReleaseHeadline[] = [];
  for (const line of source.split('\n')) {
    const bullet = /^[-*] +(.+)$/.exec(line)?.[1];
    if (!bullet) continue;
    const led = /^\*\*(.+?)\*\*\s*(?:[—–:-]\s*)?(.*)$/.exec(bullet);
    all.push(led ? { title: plain(led[1]), text: plain(led[2]) } : { title: '', text: plain(bullet) });
  }
  if (!all.length && /<li[\s>]/i.test(source) && typeof document !== 'undefined') {
    const template = document.createElement('template');
    template.innerHTML = source;
    for (const item of template.content.querySelectorAll('li')) {
      const lead = item.firstElementChild;
      const title = lead?.matches('strong, b') && lead === item.firstChild
        ? plain(lead.textContent ?? '')
        : '';
      if (title) lead?.remove();
      const body = (item.textContent ?? '').trim();
      all.push({ title, text: plain(title ? body.replace(/^[—–:-]\s*/, '') : body) });
    }
  }
  return { items: all.slice(0, limit), more: Math.max(0, all.length - limit) };
}
