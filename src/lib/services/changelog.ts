import { isTauriRuntime } from '$lib/utils/tauri';

// VITE_SITE_URL can override the public site at build time.
const FALLBACK_SITE_URL = (import.meta.env.VITE_SITE_URL ?? 'https://www.spacron.app').replace(/\/+$/, '');

let resolvedSiteUrl: string | null = null;
let detectionPromise: Promise<string> | null = null;

export async function getSiteUrl(): Promise<string> {
  // If running in browser (web demo), we can directly use the current origin
  if (!isTauriRuntime()) {
    return window.location.origin.replace(/\/+$/, '');
  }

  // If already resolved, return it
  if (resolvedSiteUrl) {
    return resolvedSiteUrl;
  }

  // If detection is already in progress, wait for it
  if (detectionPromise) {
    return detectionPromise;
  }

  // Start detection by requesting the HEAD of the fallback URL and following redirects
  detectionPromise = (async () => {
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 3500); // 3.5s timeout
      
      const res = await fetch(FALLBACK_SITE_URL, {
        method: 'HEAD',
        signal: controller.signal,
      });
      clearTimeout(id);

      if (res.url) {
        const url = new URL(res.url);
        resolvedSiteUrl = url.origin.replace(/\/+$/, '');
        return resolvedSiteUrl;
      }
    } catch (e) {
      console.warn('Failed to resolve the Spacron website, using fallback:', e);
    }
    resolvedSiteUrl = FALLBACK_SITE_URL;
    return resolvedSiteUrl;
  })();

  return detectionPromise;
}

/**
 * Opens a page on the Spacron website (e.g. "/privacy", "/terms", "/download").
 */
export async function openSitePage(path: string, anchor = '') {
  const site = await getSiteUrl();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const url = `${site}${normalized}${anchor}`;

  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }

  const { openUrlInPreviewPanel } = await import('$lib/stores/preview');
  await openUrlInPreviewPanel(url);
}

/**
 * Opens the web changelog. Pass the release version (e.g. "0.6.4" or "v0.6.4")
 * to land directly on that release's section on the page.
 */
export async function openChangelogPage(version?: string) {
  const anchor = version ? `#v${version.replace(/^v/, '')}` : '';
  await openSitePage('/changelog', anchor);
}
