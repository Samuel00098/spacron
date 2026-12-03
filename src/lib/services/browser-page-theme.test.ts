import { describe, expect, it } from 'vitest';
import {
  applyColorSchemeHeader,
  isSecureClientHintUrl,
  isSsrSearchEngineHost,
  responseUsesServerColorSchemeHint,
} from '../../../electron/browser/pageTheme';

describe('isSecureClientHintUrl', () => {
  it('allows HTTPS and loopback HTTP URLs', () => {
    expect(isSecureClientHintUrl('https://www.google.com/search?q=test')).toBe(true);
    expect(isSecureClientHintUrl('http://localhost:3000/app')).toBe(true);
    expect(isSecureClientHintUrl('http://127.0.0.1:5173/')).toBe(true);
    expect(isSecureClientHintUrl('http://[::1]:8080/')).toBe(true);
  });

  it('rejects non-loopback HTTP and non-HTTP(S) URLs', () => {
    expect(isSecureClientHintUrl('http://example.com/')).toBe(false);
    expect(isSecureClientHintUrl('about:blank')).toBe(false);
    expect(isSecureClientHintUrl('file:///tmp/index.html')).toBe(false);
    expect(isSecureClientHintUrl('not a url')).toBe(false);
  });
});

describe('applyColorSchemeHeader', () => {
  it('sets unquoted Sec-CH-Prefers-Color-Scheme on mainFrame and subFrame requests', () => {
    const main = applyColorSchemeHeader(
      { Accept: 'text/html' },
      'https://www.google.com/search?q=dark',
      'mainFrame',
      'dark',
    );
    expect(main.applied).toBe(true);
    expect(main.headers).toEqual({
      Accept: 'text/html',
      'Sec-CH-Prefers-Color-Scheme': 'dark',
    });

    const sub = applyColorSchemeHeader(
      { Accept: 'text/html' },
      'https://www.bing.com/embed',
      'subFrame',
      'light',
    );
    expect(sub.applied).toBe(true);
    expect(sub.headers['Sec-CH-Prefers-Color-Scheme']).toBe('light');
  });

  it('replaces existing mixed-case hint headers on subresources like xhr or script', () => {
    const res = applyColorSchemeHeader(
      { 'sec-ch-prefers-color-scheme': 'light', Accept: '*/*' },
      'https://www.google.com/async',
      'xhr',
      'dark',
    );
    expect(res.applied).toBe(true);
    expect(res.headers).toEqual({
      Accept: '*/*',
      'Sec-CH-Prefers-Color-Scheme': 'dark',
    });
  });

  it('does not add the hint to unrelated xhr or fetch requests', () => {
    const original = { Accept: 'application/json' };
    const res = applyColorSchemeHeader(
      original,
      'https://api.example.com/data',
      'xhr',
      'dark',
    );
    expect(res.applied).toBe(false);
    expect(res.headers).toBe(original);
  });

  it('skips insecure remote HTTP requests', () => {
    const original = { Accept: 'text/html' };
    const res = applyColorSchemeHeader(
      original,
      'http://example.com/',
      'mainFrame',
      'dark',
    );
    expect(res.applied).toBe(false);
    expect(res.headers).toBe(original);
  });
});

describe('responseUsesServerColorSchemeHint', () => {
  it('recognizes SSR search engine hosts cleanly', () => {
    expect(isSsrSearchEngineHost('www.google.com')).toBe(true);
    expect(isSsrSearchEngineHost('google.co.uk')).toBe(true);
    expect(isSsrSearchEngineHost('www.bing.com')).toBe(true);
    expect(isSsrSearchEngineHost('example.com')).toBe(false);
  });

  it('returns true for GET with Critical-CH: Sec-CH-Prefers-Color-Scheme on any host', () => {
    expect(
      responseUsesServerColorSchemeHint('https://example.com/', 'GET', {
        'Critical-CH': ['Sec-CH-Prefers-Color-Scheme'],
      }),
    ).toBe(true);
  });

  it('returns true for Google or Bing GET responses advertising Accept-CH or Vary', () => {
    expect(
      responseUsesServerColorSchemeHint('https://www.google.com/search?q=test', 'GET', {
        'Accept-CH': ['Sec-CH-Prefers-Color-Scheme, Sec-CH-UA-Arch'],
      }),
    ).toBe(true);
    expect(
      responseUsesServerColorSchemeHint('https://www.bing.com/search?q=test', 'get', {
        Vary: ['Accept-Encoding', 'Sec-CH-Prefers-Color-Scheme'],
      }),
    ).toBe(true);
  });

  it('returns false for non-search-engine sites with only Accept-CH, and for POST requests', () => {
    expect(
      responseUsesServerColorSchemeHint('https://example.com/', 'GET', {
        'Accept-CH': ['Sec-CH-Prefers-Color-Scheme'],
        Vary: ['Sec-CH-Prefers-Color-Scheme'],
      }),
    ).toBe(false);
    expect(
      responseUsesServerColorSchemeHint('https://www.google.com/search?q=test', 'POST', {
        'Critical-CH': ['Sec-CH-Prefers-Color-Scheme'],
      }),
    ).toBe(false);
  });
});
