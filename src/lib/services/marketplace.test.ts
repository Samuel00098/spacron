import { describe, expect, it, vi } from 'vitest';
import {
  detectMarketplaceInstalled,
  extractDependencyNames,
  fetchNpmRegistryInfo,
  parseNpmRegistryPayload,
} from './marketplace';

describe('marketplace detection', () => {
  it('matches config markers, workflow prefixes and dependency names', () => {
    const installed = detectMarketplaceInstalled({
      paths: ['vercel.json', '.github/workflows/ci.yml', 'src/app.ts'],
      dependencies: ['vitest', '@sentry/react'],
    });
    expect(installed.vercel).toEqual({ installed: true, via: ['vercel.json'] });
    expect(installed['github-actions'].installed).toBe(true);
    expect(installed['github-actions'].via).toEqual(['.github/workflows/ci.yml']);
    expect(installed.vitest.installed).toBe(true);
    expect(installed.sentry.installed).toBe(true);
    expect(installed.playwright.installed).toBe(false);
    expect(installed.supabase.installed).toBe(false);
  });

  it('extracts dependencies from npm, Cargo and requirements manifests', () => {
    const names = extractDependencyNames({
      'package.json': JSON.stringify({
        dependencies: { react: '^19' },
        devDependencies: { vitest: '^3' },
      }),
      'Cargo.toml': '[dependencies]\nserde = "1"\n[dev-dependencies]\ntokio = "1"',
      'requirements.txt': '# comment\nfastapi>=0.1\n-r other.txt\nhttpx',
    });
    expect(names).toEqual(['fastapi', 'httpx', 'react', 'serde', 'tokio', 'vitest']);
  });

  it('tolerates malformed manifests', () => {
    expect(extractDependencyNames({ 'package.json': '{bad' })).toEqual([]);
  });
});

describe('npm registry lookup', () => {
  it('parses the latest document', () => {
    const info = parseNpmRegistryPayload(
      JSON.stringify({
        name: 'vitest',
        version: '3.0.0',
        description: 'test',
        license: 'MIT',
        deprecated: 'old',
      }),
    );
    expect(info).toEqual({
      name: 'vitest',
      version: '3.0.0',
      description: 'test',
      license: 'MIT',
      homepage: null,
      deprecated: true,
    });
    expect(parseNpmRegistryPayload('nope')).toBeNull();
  });

  it('only fetches on an explicit call with a valid package name', async () => {
    const http = vi.fn(async () => ({ status: 200, ok: true, body: '{"name":"vite","version":"6"}' }));
    const invalid = await fetchNpmRegistryInfo('not a package', http);
    expect(invalid.ok).toBe(false);
    expect(http).not.toHaveBeenCalled();
    const ok = await fetchNpmRegistryInfo('vite', http);
    expect(ok.ok).toBe(true);
    expect(http).toHaveBeenCalledWith({
      method: 'GET',
      url: 'https://registry.npmjs.org/vite/latest',
      headers: { Accept: 'application/json' },
    });
  });

  it('encodes scoped package names for the registry', async () => {
    const http = vi.fn(async () => ({ status: 200, ok: true, body: '{"name":"@sentry/react","version":"8"}' }));
    await fetchNpmRegistryInfo('@sentry/react', http);
    expect(http).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://registry.npmjs.org/@sentry/react/latest' }),
    );
  });
});
