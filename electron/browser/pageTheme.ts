export type PageTheme = 'light' | 'dark';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const GOOGLE_HOST_RE = /(?:^|\.)google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/i;
const BING_HOST_RE = /(?:^|\.)bing\.com$/i;
const COLOR_SCHEME_HINT_HEADER_RE = /^sec-ch-prefers-color-scheme$/i;

export function isSecureClientHintUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') {
      return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    }
    return false;
  } catch {
    return false;
  }
}

export function applyColorSchemeHeader(
  requestHeaders: Record<string, string>,
  url: string,
  resourceType: string,
  theme: PageTheme,
): { headers: Record<string, string>; applied: boolean } {
  if (!isSecureClientHintUrl(url)) {
    return { headers: requestHeaders, applied: false };
  }

  const isFrameRequest = resourceType === 'mainFrame' || resourceType === 'subFrame';
  const hasExistingHint = Object.keys(requestHeaders).some((key) =>
    COLOR_SCHEME_HINT_HEADER_RE.test(key),
  );
  if (!isFrameRequest && !hasExistingHint) {
    return { headers: requestHeaders, applied: false };
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(requestHeaders)) {
    if (!COLOR_SCHEME_HINT_HEADER_RE.test(key)) {
      headers[key] = value;
    }
  }
  headers['Sec-CH-Prefers-Color-Scheme'] = theme;
  return { headers, applied: true };
}

export function isSsrSearchEngineHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return GOOGLE_HOST_RE.test(normalized) || BING_HOST_RE.test(normalized);
}

function readJoinedHeader(
  responseHeaders: Record<string, string[]>,
  targetName: string,
): string {
  const targetLower = targetName.toLowerCase();
  const parts: string[] = [];
  for (const [key, values] of Object.entries(responseHeaders)) {
    if (key.toLowerCase() === targetLower && Array.isArray(values)) {
      parts.push(...values);
    }
  }
  return parts.join(', ').toLowerCase();
}

export function responseUsesServerColorSchemeHint(
  url: string,
  method: string,
  responseHeaders?: Record<string, string[]>,
): boolean {
  if (method.toUpperCase() !== 'GET' || !responseHeaders) {
    return false;
  }

  const criticalCh = readJoinedHeader(responseHeaders, 'critical-ch');
  if (criticalCh.includes('sec-ch-prefers-color-scheme')) {
    return true;
  }

  try {
    const hostname = new URL(url).hostname;
    if (!isSsrSearchEngineHost(hostname)) {
      return false;
    }
  } catch {
    return false;
  }

  const vary = readJoinedHeader(responseHeaders, 'vary');
  const acceptCh = readJoinedHeader(responseHeaders, 'accept-ch');
  return (
    vary.includes('sec-ch-prefers-color-scheme') ||
    acceptCh.includes('sec-ch-prefers-color-scheme')
  );
}
