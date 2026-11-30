import { describe, expect, it } from 'vitest';
import {
  applyOverrides,
  listExternalServers,
  overridesFor,
  projectOverrideKey,
  removeExternalServer,
  restoreExternalServer,
  setClaudeDisabled,
  withOverride,
} from './mcp-controls';
import { serverKey, type McpServer } from './mcp-servers';

const blender: McpServer = { id: '1', name: 'Blender', transport: 'stdio', command: 'uvx', args: ['blender-mcp'], enabled: true };

describe('per-project overrides', () => {
  it('applies to the project and its worktrees, and nowhere else', () => {
    const all = withOverride({}, 'C:\\Work\\App', 'spacron-blender', false);
    const wanted = (root: string) => applyOverrides([blender], overridesFor(all, root), serverKey)[0].enabled;
    expect(wanted('c:/work/app/')).toBe(false);
    expect(wanted('C:/Work/App/.spacron/worktrees/fix')).toBe(false);
    expect(wanted('C:/Work/Other')).toBe(true);
    expect(projectOverrideKey('/home/Me/App')).toBe('/home/Me/App');
  });

  it('can switch on a server that is off everywhere, and be cleared', () => {
    const all = withOverride({}, '/p', 'spacron-blender', true);
    expect(applyOverrides([{ ...blender, enabled: false }], overridesFor(all, '/p'), serverKey)[0].enabled).toBe(true);
    expect(withOverride(all, '/p', 'spacron-blender', null)).toEqual({});
  });
});

describe('servers added outside Spacron', () => {
  const json = JSON.stringify({
    theme: 'dark',
    mcpServers: {
      'spacron-mcp': { url: 'http://127.0.0.1:1/x' },
      blender: { command: 'uvx', args: ['mcp-for-blender'], env: { API_KEY: 'hidden' } },
      remote: { url: 'https://user:pw@example.com/mcp?token=abc' },
    },
  });

  it('lists them without Spacron entries or secrets', () => {
    expect(listExternalServers(json, 'mcpServers')).toEqual([
      { name: 'blender', summary: 'uvx mcp-for-blender' },
      { name: 'remote', summary: 'https://example.com' },
    ]);
  });

  it('removes and restores a JSON entry exactly, leaving the rest', () => {
    const removed = removeExternalServer(json, 'mcpServers', 'blender')!;
    expect(JSON.parse(removed.content).mcpServers.blender).toBeUndefined();
    expect(JSON.parse(removed.content).theme).toBe('dark');
    const back = restoreExternalServer(removed.content, 'mcpServers', 'blender', removed.saved)!;
    expect(JSON.parse(back).mcpServers.blender).toEqual(JSON.parse(json).mcpServers.blender);
  });

  it('moves a TOML server together with its sub-tables', () => {
    const toml = [
      'model = "x"', '', '[mcp_servers.blender]', 'command = "uvx"', 'args = ["mcp-for-blender"]', '',
      '[mcp_servers.blender.env]', 'A = "1"', '', '[mcp_servers.spacron-mcp]', 'url = "u"', '', '[projects."/p"]', 'trust_level = "trusted"', '',
    ].join('\n');
    expect(listExternalServers(toml, 'toml')).toEqual([{ name: 'blender', summary: 'uvx mcp-for-blender' }]);
    const removed = removeExternalServer(toml, 'toml', 'blender')!;
    expect(removed.content).not.toContain('blender');
    expect(removed.content).toContain('[mcp_servers.spacron-mcp]');
    expect(removed.content).toContain('[projects."/p"]');
    const back = restoreExternalServer(removed.content, 'toml', 'blender', removed.saved)!;
    expect(back).toContain('[mcp_servers.blender.env]\nA = "1"');
    expect(listExternalServers(back, 'toml')).toHaveLength(1);
  });

  it('refuses a file it cannot parse, and never touches Spacron entries', () => {
    expect(removeExternalServer('{ // comment\n }', 'mcpServers', 'blender')).toBeNull();
    expect(restoreExternalServer('{ nope', 'mcpServers', 'blender', '{}')).toBeNull();
    expect(removeExternalServer(json, 'mcpServers', 'spacron-mcp')).toBeNull();
  });
});

describe('Claude Code servers across projects', () => {
  const config = JSON.stringify({ theme: 'x', projects: { 'C:/Work/App': { allowedTools: ['a'] } } });

  it('switches a server off in every named project and back on', () => {
    const off = JSON.parse(setClaudeDisabled(config, ['C:\\Work\\App', 'C:\\Work\\New'], 'plugin:x:y', true)!);
    expect(off.projects['C:/Work/App']).toEqual({ allowedTools: ['a'], disabledMcpServers: ['plugin:x:y'] });
    expect(off.projects['C:/Work/New'].disabledMcpServers).toEqual(['plugin:x:y']);
    expect(off.theme).toBe('x');
    const on = JSON.parse(setClaudeDisabled(JSON.stringify(off), ['C:/Work/App'], 'plugin:x:y', false)!);
    expect(on.projects['C:/Work/App'].disabledMcpServers).toEqual([]);
  });

  it('leaves a file it cannot parse alone', () => {
    expect(setClaudeDisabled('{ nope', ['/p'], 'a', true)).toBeNull();
  });
});
