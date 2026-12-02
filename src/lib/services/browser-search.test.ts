import { describe, expect, it } from 'vitest';
import { browserAddressTarget } from './browser-search';

describe('browser address bar', () => {
  it('uses the chosen provider for plain text in Electron', () => {
    expect(browserAddressTarget('dark mode guide', 'google', true)).toBe('https://www.google.com/search?q=dark%20mode%20guide');
    expect(browserAddressTarget('dark mode guide', 'duckduckgo', true)).toBe('https://duckduckgo.com/?q=dark%20mode%20guide');
    expect(browserAddressTarget('dark mode guide', 'brave', true)).toBe('https://search.brave.com/search?q=dark%20mode%20guide');
  });

  it('opens explicit addresses and development hosts independently of the provider', () => {
    expect(browserAddressTarget('https://example.org/a?b=c', 'bing', true)).toBe('https://example.org/a?b=c');
    expect(browserAddressTarget('localhost:5173/#app', 'bing', true)).toBe('http://localhost:5173/#app');
    expect(browserAddressTarget('example.org?q=foo', 'bing', true)).toBe('https://example.org?q=foo');
  });
});
