import { expect, it } from 'vitest';
import { chromeUserAgent, googleSignInHeaders } from '../../../electron/browser/googleSignIn';

const native = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Spacron/6.0.0 Chrome/144.0.0.0 Electron/45.0.0 Safari/537.36';
const chrome = chromeUserAgent(native);

it('looks like Chrome to ordinary sites', () => {
  expect(chrome).toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36');
  const headers = { 'User-Agent': chrome };
  for (const url of ['https://github.com/login', 'https://www.google.com/', 'https://accounts.google.com.evil.test/', 'http://accounts.google.com/']) {
    expect(googleSignInHeaders(headers, url, native)).toBe(headers);
  }
});

it('sends the native User-Agent to Google sign-in, whatever the header case', () => {
  expect(googleSignInHeaders({ 'user-agent': chrome, Accept: '*/*' }, 'https://accounts.google.com/v3/signin', native))
    .toEqual({ 'user-agent': native, Accept: '*/*' });
});
