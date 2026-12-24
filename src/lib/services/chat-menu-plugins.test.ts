import { expect, it } from 'vitest';
import type { McpServer } from './mcp-servers';
import { pluginMenuRows, projectChatMenuRows } from './chat-menu-plugins';
import type { InstalledPlugin } from './plugins';

const server = (id: string, name: string, enabled = true): McpServer => ({ id, name, transport: 'http', url: `https://${id}.example.com/mcp`, enabled });
const plugin = (over: Partial<InstalledPlugin>): InstalledPlugin => ({
  id: 'p', name: 'p', title: 'P', description: 'Does P', path: '', origin: { kind: 'folder' } as InstalledPlugin['origin'],
  serverIds: [], skillFolders: [], claudeOnly: [], icon: null, homepage: null, installedAt: 0, ...over,
});

it('lists plugins and connected services an agent can use', () => {
  const rows = pluginMenuRows(
    [
      plugin({ id: 'docs', title: 'Google Docs', serverIds: ['docs'] }),
      plugin({ id: 'hf', title: 'Hyperframes', skillFolders: ['spacron-hf-gsap'] }),
      plugin({ id: 'off', title: 'Turned Off', serverIds: ['off'] }),
      plugin({ id: 'mine', title: 'My Skill', skillFolders: ['x'], origin: { kind: 'skill' } as InstalledPlugin['origin'] }),
    ],
    [server('docs', 'google-docs'), server('off', 'off', false), server('vercel', 'Vercel')],
  );
  expect(rows.map((row) => row.name)).toEqual(['/google-docs', '/hyperframes', '/vercel']);
  expect(rows[0]).toMatchObject({ kind: 'plugin', insert: 'Use the Google Docs plugin (MCP server: spacron-google-docs): ' });
  expect(rows[1].insert).toBe('Use the Hyperframes plugin: ');
});

it('asks for skills in words in the project chat, without repeating its own commands', () => {
  const entry = (name: string, kind: 'skill' | 'other' | 'plugin' | 'builtin', source: string, insert = `${name} `) => ({ name, kind, source, insert, description: '' });
  const skills = [entry('$ship', 'skill', 'user'), entry('/plan', 'skill', 'user'), entry('/compact', 'builtin', ''), entry('$reel', 'other', 'from Claude', 'Use the "reel" skill from Claude: read "x" and follow it. ')];
  const plugins = [entry('/vercel', 'plugin', 'Plugin', 'Use the Vercel plugin: ')];
  expect(projectChatMenuRows(skills, plugins, '', ['plan']).map((row) => [row.name, row.insert, row.source])).toEqual([
    ['ship', 'Use the "ship" skill: ', 'Skill'],
    ['vercel', 'Use the Vercel plugin: ', 'Plugin'],
    ['reel', 'Use the "reel" skill from Claude: read "x" and follow it. ', 'from Claude'],
  ]);
  expect(projectChatMenuRows(skills, plugins, 're', []).map((row) => row.name)).toEqual(['reel']);
});
