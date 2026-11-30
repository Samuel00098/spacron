import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { get } from '$lib/stores/storeCompat';
import { checkRegistry, draftFor, foundServer, isCheckDue, mcpRegistry, searchRegistry } from './mcp-registry';

const entry = (server: Record<string, unknown>, status = 'active') => ({
  server: { name: 'com.example/tool', description: 'Search your database', ...server },
  _meta: { 'io.modelcontextprotocol.registry/official': { status, publishedAt: '2026-11-30T00:00:00Z' } },
});
const hosted = entry({ remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp', headers: [{ name: 'Authorization', isRequired: true }] }] });

describe('MCP Registry entries', () => {
  it('keeps a published HTTPS icon when a registry search result provides one', () => {
    const found = foundServer(entry({
      remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }],
      icons: [{ src: 'http://example.com/icon.svg' }, { src: 'https://example.com/icon.png' }],
    }));
    expect(found?.iconUrl).toBe('https://example.com/icon.png');
  });

  it('keeps a hosted server, sorted into a category, with what it needs left blank', () => {
    const found = foundServer(hosted)!;
    expect(found).toMatchObject({ title: 'tool', category: 'databases', needs: ['Authorization'] });
    expect(draftFor(found)).toMatchObject({ transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: '' } });
  });

  it('pins a package to its version', () => {
    const found = foundServer(entry({ packages: [{ registryType: 'npm', identifier: '@a/b', version: '1.2.3', transport: { type: 'stdio' } }] }))!;
    expect(found.connect).toEqual({ transport: 'stdio', command: 'npx', args: ['-y', '@a/b@1.2.3'] });
  });

  it('drops anything withdrawn, unfinished, unencrypted or unsafe on a command line', () => {
    const pkg = (patch: Record<string, unknown>) => entry({ packages: [{ registryType: 'npm', identifier: 'ok', version: '1.0.0', transport: { type: 'stdio' }, ...patch }] });
    for (const bad of [
      entry({ remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }] }, 'deleted'),
      entry({ remotes: [{ type: 'streamable-http', url: 'http://example.com/mcp' }] }),
      entry({ remotes: [{ type: 'streamable-http', url: 'https://{tenant}.example.com' }] }),
      pkg({ identifier: 'a & calc' }),
      pkg({ version: '1.0.0 | x' }),
      pkg({ packageArguments: [{ type: 'positional', value: '& calc' }] }),
      pkg({ packageArguments: [{ type: 'positional', isRequired: true }] }),
      pkg({ registryType: 'oci' }),
    ]) expect(foundServer(bad)).toBeNull();
  });

  it('follows pages, remembers when it checked, and then waits a day', async () => {
    invoke
      .mockResolvedValueOnce({ ok: true, status: 200, body: JSON.stringify({ servers: [hosted], metadata: { nextCursor: 'next' } }) })
      .mockResolvedValueOnce({ ok: true, status: 200, body: JSON.stringify({ servers: [hosted], metadata: {} }) });
    const now = Date.parse('2026-11-30T12:00:00Z');
    expect(isCheckDue(get(mcpRegistry), now)).toBe(true);
    await checkRegistry(now);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][1].url).toContain('cursor=next');
    expect(get(mcpRegistry).servers).toHaveLength(1);
    expect(isCheckDue(get(mcpRegistry), now + 1000)).toBe(false);
    expect(isCheckDue(get(mcpRegistry), now + 25 * 60 * 60 * 1000)).toBe(true);
  });

  it('searches the registry independently of the recent feed and keeps pagination and icons', async () => {
    invoke.mockResolvedValueOnce({ ok: true, status: 200, body: JSON.stringify({
      servers: [{ ...hosted, server: { ...hosted.server, icons: [{ src: 'https://example.com/icon.png' }] } }],
      metadata: { nextCursor: 'next+page' },
    }) });
    const before = get(mcpRegistry);
    const page = await searchRegistry('  example/tool  ', 'previous+page');
    const params = new URL(invoke.mock.lastCall![1].url).searchParams;
    expect(params.get('search')).toBe('example/tool');
    expect(params.get('cursor')).toBe('previous+page');
    expect(params.get('version')).toBe('latest');
    expect(params.has('updated_since')).toBe(false);
    expect(page).toMatchObject({ cursor: 'next+page', servers: [{ iconUrl: 'https://example.com/icon.png' }] });
    expect(get(mcpRegistry)).toBe(before);
  });
});
