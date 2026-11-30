/**
 * Agents that switch their own MCP servers (`commands/agent_mcp.rs`). Checked
 * with a dummy server on 2026-11-30: Antigravity, Copilot and Grok save the
 * switch for every project, Cursor for the folder it was run in.
 */
import { invoke } from '@tauri-apps/api/core';
import { isSpacronKey } from '$lib/services/mcp-servers';

export const CLI_MCP_AGENTS = [
  // `sources` are the config files the same servers would otherwise be listed from.
  { agent: 'agy', label: 'Antigravity', perProject: false, sources: ['agy'] },
  { agent: 'copilot', label: 'Copilot', perProject: false, sources: ['copilot'] },
  { agent: 'grok', label: 'Grok', perProject: false, sources: ['grok'] },
  { agent: 'cursor-agent', label: 'Cursor', perProject: true, sources: ['cursor', '.cursor/mcp.json'] },
] as const;

export type CliMcpAgent = typeof CLI_MCP_AGENTS[number]['agent'];

export interface CliMcpServer {
  name: string;
  on: boolean;
}

/** Spacron's own entries are left out: Spacron rewrites them, so use its switches. */
export function parseCliMcpList(agent: CliMcpAgent, output: string): CliMcpServer[] {
  const text = output.replace(/\u001b\[[0-9;]*m/g, '');
  let servers: CliMcpServer[] = [];
  if (agent === 'copilot' || agent === 'grok') {
    const start = text.search(/[[{]/);
    if (start < 0) return [];
    const parsed = JSON.parse(text.slice(start));
    const entries: { name: string; enabled?: boolean; disabled?: boolean }[] = Array.isArray(parsed)
      ? parsed
      : Object.entries(parsed.mcpServers ?? {}).map(([name, value]) => ({ ...(value as object), name }));
    servers = entries.map((entry) => ({ name: entry.name, on: entry.enabled !== false && entry.disabled !== true }));
  } else if (agent === 'agy') {
    servers = text.split(/\r?\n/).flatMap((line) => {
      const [name, , status] = line.trim().split(/\s{2,}/);
      return status === 'enabled' || status === 'disabled' ? [{ name, on: status === 'enabled' }] : [];
    });
  } else {
    servers = text.split(/\r?\n/).flatMap((line) => {
      const match = /^([\w.@/-][\w .:@/-]*?): (.+)$/.exec(line.trim());
      return match ? [{ name: match[1], on: !/^disabled\b/i.test(match[2]) }] : [];
    });
  }
  return servers.filter((server) => server.name && !isSpacronKey(server.name));
}

export async function listCliMcpServers(agent: CliMcpAgent, cwd: string | null): Promise<CliMcpServer[]> {
  return parseCliMcpList(agent, await invoke<string>('agent_mcp_cli', { agent, action: 'list', name: null, cwd }));
}

export async function setCliMcpServer(agent: CliMcpAgent, name: string, on: boolean, cwd: string | null): Promise<void> {
  await invoke('agent_mcp_cli', { agent, action: on ? 'enable' : 'disable', name, cwd });
}
