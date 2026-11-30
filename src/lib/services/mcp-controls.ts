/**
 * Switching MCP servers on and off.
 *
 * Two kinds of server, two mechanisms:
 *
 * - Servers Spacron writes (Settings > MCP and the built-in browser) take a
 *   per-project override, applied when the agent configs are written.
 * - Servers added straight into an agent's own config are switched off by
 *   taking the entry out of that file and keeping it, so switching it on puts
 *   back exactly what was there. The functions here only edit text.
 */

import { isSpacronKey, type McpServer } from '$lib/services/mcp-servers';

/** Project folder -> server key -> on/off. A missing key follows the global switch. */
export type McpProjectOverrides = Record<string, Record<string, boolean>>;

/** One identity per project, shared by the project folder and its agent worktrees. */
export function projectOverrideKey(root: string): string {
  const path = root.replace(/\\/g, '/').replace(/\/\.spacron\/worktrees\/.*$/i, '').replace(/\/+$/, '');
  return /^[a-z]:/i.test(path) || path.startsWith('//') ? path.toLowerCase() : path;
}

export function overridesFor(all: McpProjectOverrides | null | undefined, root: string | null | undefined): Record<string, boolean> {
  return root ? all?.[projectOverrideKey(root)] ?? {} : {};
}

/** The server list as this project wants it. */
export function applyOverrides(servers: McpServer[], overrides: Record<string, boolean>, keyOf: (server: McpServer) => string): McpServer[] {
  return servers.map((server) => {
    const wanted = overrides[keyOf(server)];
    return wanted === undefined || wanted === server.enabled ? server : { ...server, enabled: wanted };
  });
}

/** Set an override, or clear it with `null` to follow the global switch again. */
export function withOverride(all: McpProjectOverrides, root: string, key: string, value: boolean | null): McpProjectOverrides {
  const project = projectOverrideKey(root);
  const next = { ...all[project] };
  if (value === null) delete next[key];
  else next[key] = value;
  const out = { ...all, [project]: next };
  if (!Object.keys(next).length) delete out[project];
  return out;
}

// ---------------------------------------------------------------------------
// Servers added outside Spacron
// ---------------------------------------------------------------------------

export type McpConfigFormat = 'mcpServers' | 'mcp' | 'toml';

export interface ExternalServer {
  name: string;
  /** Command or address, for telling two entries apart. Never headers or env. */
  summary: string;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

/** Query strings often carry tokens, so a summary keeps only where it points. */
function summarise(command: unknown, args: unknown, url: unknown): string {
  if (typeof url === 'string' && url) return url.replace(/^(\w+:\/\/)(?:[^/@]*@)?([^/?#]+).*$/, '$1$2');
  const argv = [command, ...(Array.isArray(args) ? args : [])].flat().filter((part): part is string => typeof part === 'string');
  return argv.join(' ')
    .replace(/((?:token|key|secret|password|auth)[\w-]*[=: ]+)\S+/gi, '$1…')
    .slice(0, 140);
}

const TOML_HEADER = /^\s*\[\[?\s*(.+?)\s*\]\]?\s*(?:#.*)?$/;

/** The server a TOML table belongs to, including its sub-tables (`.env`). */
function tomlServerName(line: string): string | null {
  const header = TOML_HEADER.exec(line)?.[1];
  const match = header ? /^mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))(?:\s*\..+)?$/.exec(header) : null;
  return match ? match[1] ?? match[2] ?? match[3] : null;
}

/** Split into runs of lines, each owned by one server or by none. */
function tomlBlocks(content: string): { name: string | null; lines: string[] }[] {
  const blocks: { name: string | null; lines: string[] }[] = [{ name: null, lines: [] }];
  for (const line of content.split('\n')) {
    if (TOML_HEADER.test(line)) blocks.push({ name: tomlServerName(line), lines: [line] });
    else blocks[blocks.length - 1].lines.push(line);
  }
  return blocks;
}

/** Parse a JSON config, or `null` when it is not one we can safely rewrite. */
function parseJson(content: string): Json | null {
  try { return record(JSON.parse(content.replace(/^\uFEFF/, ''))); } catch { return null; }
}

export function listExternalServers(content: string, format: McpConfigFormat): ExternalServer[] {
  if (!content.trim()) return [];
  if (format === 'toml') {
    const found = new Map<string, string[]>();
    for (const block of tomlBlocks(content)) {
      if (block.name) found.set(block.name, [...(found.get(block.name) ?? []), ...block.lines]);
    }
    return [...found].filter(([name]) => !isSpacronKey(name)).map(([name, lines]) => {
      const value = (key: string) => lines.map((l) => new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`).exec(l)?.[1]).find(Boolean) ?? '';
      const strings = (raw: string) => [...raw.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
      return { name, summary: summarise(strings(value('command'))[0], strings(value('args')), strings(value('url'))[0]) };
    });
  }
  const section = record(parseJson(content)?.[format]);
  return Object.entries(section ?? {}).filter(([name]) => !isSpacronKey(name)).map(([name, raw]) => {
    const entry = record(raw) ?? {};
    return { name, summary: summarise(entry.command, entry.args, entry.url ?? entry.serverUrl ?? entry.httpUrl) };
  });
}

/** Take a server out of a config. `saved` is what {@link restoreExternalServer} needs. */
export function removeExternalServer(content: string, format: McpConfigFormat, name: string): { content: string; saved: string } | null {
  if (isSpacronKey(name)) return null;
  if (format === 'toml') {
    const blocks = tomlBlocks(content);
    const mine = blocks.filter((block) => block.name === name);
    if (!mine.length) return null;
    return {
      content: blocks.filter((block) => block.name !== name).map((block) => block.lines.join('\n')).join('\n'),
      saved: mine.map((block) => block.lines.join('\n').trimEnd()).join('\n'),
    };
  }
  const config = parseJson(content);
  const section = record(config?.[format]);
  if (!config || !section || !(name in section)) return null;
  const { [name]: entry, ...rest } = section;
  return { content: `${JSON.stringify({ ...config, [format]: rest }, null, 2)}\n`, saved: JSON.stringify(entry) };
}

/**
 * Put a saved server back. An entry already there under that name wins, and
 * `null` means the file cannot be safely rewritten.
 */
export function restoreExternalServer(content: string, format: McpConfigFormat, name: string, saved: string): string | null {
  if (listExternalServers(content, format).some((server) => server.name === name)) return content;
  if (format === 'toml') return `${content.trimEnd()}\n\n${saved}\n`.replace(/^\n+/, '');
  const config = content.trim() ? parseJson(content) : {};
  if (!config) return null;
  return `${JSON.stringify({ ...config, [format]: { ...record(config[format]), [name]: JSON.parse(saved) } }, null, 2)}\n`;
}

/**
 * Switch a server in Claude Code's own per-project list (`~/.claude.json`) for
 * several projects at once. `null` when the file cannot be safely rewritten.
 */
export function setClaudeDisabled(content: string, roots: string[], name: string, off: boolean): string | null {
  const config = content.trim() ? parseJson(content) : {};
  if (!config) return null;
  const projects: Json = { ...record(config.projects) };
  for (const root of roots) {
    const wanted = projectOverrideKey(root);
    const existing = Object.keys(projects).filter((key) => projectOverrideKey(key) === wanted);
    if (!existing.length && !off) continue;
    for (const key of existing.length ? existing : [root.replace(/\\/g, '/')]) {
      const project = record(projects[key]) ?? {};
      const list = (Array.isArray(project.disabledMcpServers) ? project.disabledMcpServers : []).filter((entry) => entry !== name);
      projects[key] = { ...project, disabledMcpServers: off ? [...list, name] : list };
    }
  }
  return `${JSON.stringify({ ...config, projects }, null, 2)}\n`;
}
