import { useMemo } from 'react';
import { useStore } from '$lib/react/useStore';
import { mcpServers } from '$lib/stores/settings';
import { enabledServers, type McpServer } from './mcp-servers';
import { installedPlugins, type InstalledPlugin } from './plugins';
import type { ChatSkillEntry } from '$lib/components/terminal/TerminalChatRich';

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The installed plugins and connected services as `/` menu rows. Agents have no
 * command for them, so picking one writes a plain request to use it, naming the
 * servers the agent sees. Turned-off servers reach no agent and are left out.
 */
export function pluginMenuRows(plugins: InstalledPlugin[], servers: McpServer[]): ChatSkillEntry[] {
  const enabled = enabledServers(servers);
  const rows: ChatSkillEntry[] = [];
  const add = (title: string, description: string, keys: string[]) => {
    const name = `/${slug(title)}`;
    if (name === '/' || rows.some((row) => row.name === name)) return;
    const tools = keys.length ? ` (MCP server${keys.length > 1 ? 's' : ''}: ${keys.join(', ')})` : '';
    rows.push({ name, description, kind: 'plugin', source: 'Plugin', insert: `Use the ${title} plugin${tools}: ` });
  };
  for (const plugin of plugins) {
    if (plugin.origin.kind === 'skill') continue; // Listed as the skill itself.
    const keys = enabled.filter(({ server }) => plugin.serverIds.includes(server.id)).map(({ key }) => key);
    if (keys.length || plugin.skillFolders.length) add(plugin.title, plugin.description, keys);
  }
  const owned = new Set(plugins.flatMap((plugin) => plugin.serverIds));
  for (const { key, server } of enabled) {
    if (!owned.has(server.id)) add(server.name, 'Connected service', [key]);
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ProjectChatMenuRow { name: string; hint: string; insert: string; source: string }

/**
 * Skill and plugin rows for the project chat's `/` menu. Spacron wraps those
 * messages before the agent sees them, so an agent cannot expand `/name` there;
 * its own skills are asked for in words, like everything else in the list.
 */
export function projectChatMenuRows(skills: ChatSkillEntry[], plugins: ChatSkillEntry[], query: string, taken: string[]): ProjectChatMenuRow[] {
  const bare = (name: string) => name.replace(/^[/$]/, '').replace(/^skill:/, '');
  const pick = (kind: ChatSkillEntry['kind']) => skills.filter((skill) => skill.kind === kind);
  return [...pick('skill'), ...plugins, ...pick('other')]
    .map((row) => {
      const name = bare(row.name);
      return {
        name,
        hint: row.description,
        insert: row.kind === 'skill' ? `Use the "${name}" skill: ` : row.insert,
        source: row.kind === 'skill' ? 'Skill' : row.source,
      };
    })
    .filter((row) => row.name.toLowerCase().includes(query) && !taken.includes(row.name.toLowerCase()))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)));
}

export function usePluginMenuRows(): ChatSkillEntry[] {
  const plugins = useStore(installedPlugins);
  const servers = useStore(mcpServers);
  return useMemo(() => pluginMenuRows(plugins, servers), [plugins, servers]);
}
