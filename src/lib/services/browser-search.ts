export const browserSearchEngines = {
  google: { label: 'Google', home: 'https://www.google.com/', query: 'https://www.google.com/search?q=' },
  bing: { label: 'Bing', home: 'https://www.bing.com/', query: 'https://www.bing.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', home: 'https://duckduckgo.com/', query: 'https://duckduckgo.com/?q=' },
  brave: { label: 'Brave Search', home: 'https://search.brave.com/', query: 'https://search.brave.com/search?q=' },
};

export type BrowserSearchEngine = 'default' | keyof typeof browserSearchEngines;

export function resolveBrowserSearchEngine(engine: BrowserSearchEngine, electron: boolean) {
  if (engine !== 'default' && Object.prototype.hasOwnProperty.call(browserSearchEngines, engine)) {
    return browserSearchEngines[engine];
  }
  return electron ? browserSearchEngines.google : browserSearchEngines.duckduckgo;
}

export function browserAddressTarget(input: string, engine: BrowserSearchEngine, electron: boolean): string | null {
  const value = input.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^about:blank$/i.test(value)) return 'about:blank';
  const host = value.split(/[/?#]/, 1)[0];
  if (!/\s/.test(host)) {
    if (/^(?:localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d+)?$/i.test(host)) {
      return 'http://' + value;
    }
    if (/^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+\.?(?::\d+)?$/u.test(host)) return 'https://' + value;
  }
  return resolveBrowserSearchEngine(engine, electron).query + encodeURIComponent(value);
}

/**
 * Canonical key for comparing whether two browser URLs refer to the same page
 * (case-insensitive host, default ports stripped, trailing path slash normalized).
 */
export function canonicalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hostname = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === 'http:' && parsed.port === '80')
      || (parsed.protocol === 'https:' && parsed.port === '443')
    ) {
      parsed.port = '';
    }
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}
