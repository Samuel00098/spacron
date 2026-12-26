import { describe, expect, it, vi } from 'vitest';
import { importCookie, storeId } from './profileTools';

vi.mock('electron', () => ({}));
vi.mock('electron-chrome-web-store', () => ({ downloadExtension: vi.fn() }));

describe('browser profile tools', () => {
  it('accepts store listing links and IDs, rejecting arbitrary downloads and paths', () => {
    const id = 'fmkadmapgofadopljbjfkapdkoienihi';
    expect(storeId(id)).toBe(id);
    expect(storeId('https://chromewebstore.google.com/detail/react/' + id + '?hl=en')).toBe(id);
    expect(storeId('https://chrome.google.com/webstore/detail/' + id)).toBe(id);
    for (const invalid of ['../' + id, 'https://example.org/detail/react/' + id, id + '0']) {
      expect(() => storeId(invalid)).toThrow();
    }
  });

  it('preserves host scope and skips expired, partitioned or invalid cookies', () => {
    const row = { domain: 'site.test', name: 'test', value: 'fixture', secure: true, path: '/app', httpOnly: true };
    expect(importCookie(row)).toMatchObject({ url: 'https://site.test/', domain: undefined, path: '/app', httpOnly: true });
    expect(importCookie({ ...row, domain: '.site.test' })?.domain).toBe('.site.test');
    expect(importCookie({ ...row, expirationDate: 1 })).toBeNull();
    expect(importCookie({ ...row, partitionKey: {} })).toBeNull();
    expect(importCookie({ ...row, domain: 'site.test@other.test' })).toBeNull();
  });
});
