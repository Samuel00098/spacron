/** Chrome's User-Agent on this engine: the native one without the app and `Electron/` tokens. */
export function chromeUserAgent(nativeUserAgent: string): string {
  return nativeUserAgent.replace(/\s+(?:Electron|Spacron)\/\S+/gi, '').trim();
}

/**
 * Google's sign-in page rejects a browser that says it is Chrome but is not
 * ("This browser or app may not be secure"). With the native User-Agent it
 * serves a simpler sign-in page that works, so that one site gets it.
 */
export function googleSignInHeaders(
  requestHeaders: Record<string, string>,
  url: string,
  nativeUserAgent: string,
): Record<string, string> {
  if (!nativeUserAgent || !url.startsWith('https://accounts.google.com/')) return requestHeaders;
  const name = Object.keys(requestHeaders).find((key) => key.toLowerCase() === 'user-agent');
  return name ? { ...requestHeaders, [name]: nativeUserAgent } : requestHeaders;
}
