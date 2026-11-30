import { describe, expect, it } from 'vitest';
import { parseCliMcpList } from './agent-mcp-cli';

// Shapes copied from each CLI's real output with a dummy server.
describe('reading each agent\'s own server list', () => {
  it('reads Antigravity\'s table', () => {
    const out = 'NAME          TYPE   STATUS    COMMAND/URL\ndummy         stdio  disabled  node\nblender       stdio  enabled   uvx x\nspacron-mcp   http   enabled   u\n';
    expect(parseCliMcpList('agy', out)).toEqual([{ name: 'dummy', on: false }, { name: 'blender', on: true }]);
  });

  it('reads Copilot and Grok JSON', () => {
    expect(parseCliMcpList('copilot', '{"mcpServers":{"computer-use":{"enabled":false},"github-mcp-server":{"source":"builtin"}}}'))
      .toEqual([{ name: 'computer-use', on: false }, { name: 'github-mcp-server', on: true }]);
    expect(parseCliMcpList('grok', '[{"name":"dummy","enabled":true},{"name":"spacron-mcp","enabled":true}]'))
      .toEqual([{ name: 'dummy', on: true }]);
  });

  it('reads Cursor\'s lines, and nothing from an empty message', () => {
    expect(parseCliMcpList('cursor-agent', 'dummy: disabled\nother: Error: Connection failed\n'))
      .toEqual([{ name: 'dummy', on: false }, { name: 'other', on: true }]);
    expect(parseCliMcpList('cursor-agent', 'No MCP servers configured (expected in .cursor/mcp.json or ~/.cursor/mcp.json)')).toEqual([]);
  });
});
