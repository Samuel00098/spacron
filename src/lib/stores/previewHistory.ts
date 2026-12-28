import { writable, get } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';

/**
 * Persistent browsing state for the web preview, kept in localStorage so the
 * panel can recall where the user was after a reload or app restart:
 *
 *  - `browsingHistory` — a flat, most-recent-first log of visited pages, used to
 *    power the "history" dropdown that lets the user jump back to any prior page
 *    (beyond a single tab's linear back/forward stack).
  *  - scroll positions — the last scroll offset per URL, restored after the page
   *    (re)loads in the cross-origin preview iframe. These are plain module state
   *    (not a reactive store) because scroll fires constantly and triggering
   *    re-renders on every wheel tick would be wasteful. They're flushed to
   *    localStorage on a short debounce instead.
 */

export type HistoryEntry = {
  url: string;
  title: string;
  ts: number;
  profile?: string;
  favicon?: string;
};

/** Bots share one browser sign-in, so their visits share one list too. */
export const BOT_HISTORY = 'bots';

export type ScrollPos = { x: number; y: number };

const HISTORY_KEY = 'spacron_preview_history';
const SCROLL_KEY = 'spacron_preview_scroll';
const HISTORY_LIMIT = 200;
const SCROLL_LIMIT = 400;

function isRecordableUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  if (trimmed === 'about:blank') return false;
  if (trimmed === '/') return false;
  return true;
}

// ── Browsing history ──────────────────────────────────────────────────────
export const browsingHistory = writable<HistoryEntry[]>(
  loadJson<HistoryEntry[]>(HISTORY_KEY, [])
);

browsingHistory.subscribe((entries) => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries));
  } catch {}
});

/**
 * Record a visit. Collapses an immediately repeated URL into a single entry
 * (just refreshing its timestamp/title) so reloads and back/forward churn don't
 * flood the list, and caps the log at HISTORY_LIMIT.
 */
export function recordHistoryVisit(url: string, title: string, profile?: string) {
  if (!isRecordableUrl(url)) return;
  browsingHistory.update((entries) => {
    const cleanTitle = (title || '').trim() || url;
    const first = entries.find(entry => entry.profile === profile);
    let count = 1;
    const rest = entries.filter(entry => {
      if (entry.profile !== profile) return true;
      if (entry === first && entry.url === url) return false;
      return ++count <= HISTORY_LIMIT;
    });
    const favicon = first?.url === url ? first.favicon : undefined;
    return [{ url, title: cleanTitle, ts: Date.now(), profile, ...(favicon && { favicon }) }, ...rest];
  });
}

export function removeHistoryEntry(url: string, profile?: string) {
  browsingHistory.update((entries) => entries.filter((entry) => entry.profile !== profile || entry.url !== url));
}

export function clearProfileHistory(profile?: string) {
  browsingHistory.update(entries => entries.filter(entry => entry.profile !== profile));
}

export function clearBrowsingHistory() {
  clearProfileHistory();
  clearProfileHistory(BOT_HISTORY);
}

// ── Sites for the new tab page ────────────────────────────────────────────
/** Larger inline icons would crowd localStorage. */
const FAVICON_LIMIT = 8192;

function siteUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || /^\/local-file(\/|$)/.test(parsed.pathname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Remember a site's icon on its latest visit, so clearing history clears it too. */
export function recordHistoryFavicon(url: string | undefined, favicon: string | undefined, profile?: string) {
  if (!favicon || favicon.length > FAVICON_LIMIT || !/^(https:\/\/|data:image\/)/i.test(favicon)) return;
  const origin = siteUrl(url ?? '')?.origin;
  if (!origin) return;
  const visit = get(browsingHistory).find((entry) => entry.profile === profile && siteUrl(entry.url)?.origin === origin);
  if (!visit || visit.favicon === favicon) return;
  browsingHistory.update((entries) => entries.map((entry) => (entry === visit ? { ...entry, favicon } : entry)));
}

/** "github.com" becomes "GitHub" when a page title spells it that way. */
function siteLabel(host: string, title: string): string {
  const parts = host.split('.');
  if (parts.length !== 2) return host;
  const [name] = parts;
  const at = name.length > 2 ? title.toLowerCase().indexOf(name) : -1;
  const spelled = at >= 0 ? title.slice(at, at + name.length) : name;
  return spelled[0].toUpperCase() + spelled.slice(1);
}

export type VisitedSite = { url: string; name: string; label: string; favicon?: string; visits: number };

/** Sites by number of visits, most recent first when tied. */
export function visitedSites(entries: HistoryEntry[], limit = 18): VisitedSite[] {
  const sites = new Map<string, VisitedSite>();
  for (const entry of [...entries].sort((a, b) => b.ts - a.ts)) {
    const parsed = siteUrl(entry.url);
    if (!parsed) continue;
    const name = parsed.host.replace(/^www\./, '');
    const site = sites.get(name);
    if (site) {
      site.visits += 1;
      site.favicon ??= entry.favicon;
    } else {
      sites.set(name, { url: `${parsed.origin}/`, name, label: siteLabel(name, entry.title ?? ''), favicon: entry.favicon, visits: 1 });
    }
  }
  return [...sites.values()].sort((a, b) => b.visits - a.visits).slice(0, limit);
}

// ── Per-URL scroll position ───────────────────────────────────────────────
const scrollPositions: Record<string, ScrollPos> = loadJson<Record<string, ScrollPos>>(
  SCROLL_KEY,
  {}
);

let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null;
function persistScrollSoon() {
  if (scrollSaveTimer !== null) clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => {
    scrollSaveTimer = null;
    try {
      // Trim oldest-inserted keys if the map grows unbounded.
      const keys = Object.keys(scrollPositions);
      if (keys.length > SCROLL_LIMIT) {
        for (const key of keys.slice(0, keys.length - SCROLL_LIMIT)) {
          delete scrollPositions[key];
        }
      }
      localStorage.setItem(SCROLL_KEY, JSON.stringify(scrollPositions));
    } catch {}
  }, 400);
}

export function saveScrollPosition(url: string, pos: ScrollPos) {
  if (!isRecordableUrl(url)) return;
  const x = Number(pos.x) || 0;
  const y = Number(pos.y) || 0;
  // Don't bother storing a fresh "top of page" — it just adds noise and would
  // override a meaningful position if the page briefly reports 0 during reflow.
  if (x === 0 && y === 0 && !scrollPositions[url]) return;
  scrollPositions[url] = { x, y };
  persistScrollSoon();
}

export function getScrollPosition(url: string): ScrollPos | null {
  return scrollPositions[url] ?? null;
}
