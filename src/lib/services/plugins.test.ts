import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { fillVariables, marketplaceId, pluginServerRow } = await import('./plugins');

describe('agent marketplaces', () => {
  it('adds new built-in catalogs without losing user marketplaces or duplicating the same source', async () => {
    const { restoreMarketplaces } = await import('./plugins');
    const custom = { id: 'team', source: 'team/plugins', name: 'Team plugins' };
    const restored = restoreMarketplaces([
      custom,
      { id: 'copilot-copy', source: 'https://github.com/github/awesome-copilot', name: 'Copilot' },
      { id: 'cursor-official', source: 'https://cursor.com/marketplace', name: 'Cursor plugins', builtin: true },
    ]);
    expect(restored.map((market) => market.id)).toEqual([
      'claude-official', 'openai-curated', 'antigravity-official', 'copilot-official', 'cursor-official', 'team',
    ]);
    expect(restored).toContain(custom);
    expect(restored.find((market) => market.id === 'cursor-official')?.source).toBe('cursor/plugins');
  });

  it('copies provider-specific commands only for valid plugin identifiers', async () => {
    const { DEFAULT_MARKETPLACES, nativePluginInstallCommand } = await import('./plugins');
    const antigravity = DEFAULT_MARKETPLACES.find((market) => market.provider === 'antigravity')!;
    const copilot = DEFAULT_MARKETPLACES.find((market) => market.provider === 'copilot')!;
    const plugin = { name: 'firebase', title: 'Firebase', description: '', category: null, homepage: null, author: null, installable: false };
    const catalog = { name: 'awesome-copilot', owner: 'GitHub', plugins: [plugin] };
    expect(nativePluginInstallCommand(antigravity, { ...plugin, nativeId: 'firebase@antigravity-plugins-official' }, catalog))
      .toBe('agy plugin install firebase@antigravity-plugins-official');
    expect(nativePluginInstallCommand(copilot, plugin, catalog)).toBe('copilot plugin install firebase@awesome-copilot');
    expect(nativePluginInstallCommand(copilot, { ...plugin, name: 'bad&name' }, catalog)).toBeNull();
  });
});

describe('plugin servers', () => {
  it('reads every transport spelling plugins use', () => {
    expect(pluginServerRow('p', 'a', { type: 'http', url: 'https://a.dev/mcp' }, 'a')).toMatchObject({ transport: 'http', url: 'https://a.dev/mcp', pluginId: 'p' });
    expect(pluginServerRow('p', 'b', { type: 'streamable-http', url: 'https://b.dev/mcp' }, 'b')?.transport).toBe('http');
    expect(pluginServerRow('p', 'c', { type: 'sse', url: 'https://c.dev/sse' }, 'c')?.transport).toBe('sse');
    expect(pluginServerRow('p', 'd', { serverUrl: 'https://d.dev/mcp' }, 'd')?.url).toBe('https://d.dev/mcp');
    expect(pluginServerRow('p', 'e', { command: 'npx', args: ['-y', 'x@1'], env: { A: '1' } }, 'e')).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'x@1'],
      env: { A: '1' },
    });
    expect(pluginServerRow('p', 'f', { type: 'http' }, 'f')).toBeNull();
  });

  it('drops headers left empty by a ${VAR:-} default', () => {
    const row = pluginServerRow('p', 'a', { type: 'http', url: 'https://a.dev', headers: { Authorization: '', X: 'y' } }, 'a');
    expect(row?.headers).toEqual({ X: 'y' });
  });

  it('fills the user\'s values into placeholders, leaving unknown ones', () => {
    const spec = { headers: { Authorization: 'Bearer ${TOKEN}' }, args: ['${env:HOST}/x', '${OTHER}'] };
    expect(fillVariables(spec, { TOKEN: 't', HOST: 'h' })).toEqual({
      headers: { Authorization: 'Bearer t' },
      args: ['h/x', '${OTHER}'],
    });
  });

  it('gives a marketplace a stable id however its source is written', () => {
    expect(marketplaceId('anthropics/claude-plugins-official')).toBe('anthropics-claude-plugins-official');
    expect(marketplaceId('https://github.com/Anthropics/claude-plugins-official.git')).toBe('anthropics-claude-plugins-official');
  });
});

describe('marketplace groups', () => {
  it('maps both marketplaces\' categories onto the catalog groups', async () => {
    const { pluginGroup } = await import('./plugins');
    const expected: Record<string, string> = {
      // Claude's slugs
      development: 'developer', database: 'databases', monitoring: 'monitoring', security: 'security',
      deployment: 'cloud', design: 'design', productivity: 'productivity', automation: 'productivity',
      learning: 'docs', testing: 'developer', migration: 'developer', location: 'design', math: 'docs',
      // Codex's titles
      'Developer Tools': 'developer', Productivity: 'productivity', Creativity: 'design', Communication: 'productivity',
      'Education & Research': 'docs', 'Data & Analytics': 'databases', Finance: 'payments',
      'Business & Operations': 'productivity', 'Scientific Research': 'docs', Security: 'security',
    };
    for (const [category, group] of Object.entries(expected)) expect(pluginGroup(category), category).toBe(group);
    expect(pluginGroup(null)).toBe('other');
    // Cursor's catch-all category: the tags decide, whole words only.
    expect(pluginGroup('integrations', ['zoho', 'accounting', 'mcp'])).toBe('payments');
    expect(pluginGroup('integrations', ['Project Management'])).toBe('productivity');
    expect(pluginGroup('integrations', ['mcp', 'metadata', 'author'])).toBe('other');
    expect(pluginGroup('developer-tools', ['finance'])).toBe('developer');
    expect(pluginGroup('productivity', ['google-workspace'])).toBe('google');
  });
});

describe('marketplace installed state', () => {
  it('counts a plugin as installed from any route', async () => {
    const { isPluginInstalled } = await import('./plugins');
    const plugin = { id: 'linear', name: 'linear' } as never;
    expect(isPluginInstalled('linear', [plugin], [])).toBe(true);
    expect(isPluginInstalled('linear', [], [{ id: 'a', name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', enabled: true }])).toBe(true);
    expect(isPluginInstalled('stripe', [plugin], [])).toBe(false);
  });
});
