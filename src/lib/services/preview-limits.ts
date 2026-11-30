/**
 * Sites the embedded preview cannot show, so it can say so instead of leaving
 * a broken page. Each was loaded through the preview proxy on 2026-11-30:
 * single-page apps that read the address and see the proxy's path, or services
 * that refuse a proxied visitor.
 */
const LIMITED: [RegExp, string][] = [
  [/(^|\.)(x|twitter)\.com$/, 'X'],
  [/(^|\.)medium\.com$/, 'Medium'],
  [/(^|\.)vercel\.com$/, 'Vercel'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)stackoverflow\.com$/, 'Stack Overflow'],
  [/(^|\.)npmjs\.com$/, 'npm'],
  [/^(www\.|m\.)?youtube\.com$/, 'YouTube'],
];

/** The site's name when it is known not to work here, else null. */
export function previewLimit(url: string): string | null {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    // YouTube's embed player is made for frames and does work.
    if (pathname.startsWith('/embed/')) return null;
    // Brave forwards result clicks through a page that cannot finish in a preview.
    if (hostname === 'search.brave.com' && pathname.startsWith('/go/')) return "Brave's result link";
    return LIMITED.find(([host]) => host.test(hostname))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether a page's "I replaced the previous one" applies to the tab's current
 * history entry. It does not when it replaced a redirect hop that never made it
 * into history (Brave's `/go/` page does this).
 */
export function replacesEntry(current: string | undefined, replace: unknown, from: unknown): boolean {
  if (replace !== true) return false;
  if (typeof from !== 'string' || !from) return true;
  const bare = (url: string) => {
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      return parsed.href;
    } catch {
      return url;
    }
  };
  return bare(from) === bare(current ?? '');
}
