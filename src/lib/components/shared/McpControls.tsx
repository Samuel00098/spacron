import { useCallback, useEffect, useState, type ReactNode } from 'react';
import './McpControls.css';
import { invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { get } from '$lib/stores/storeCompat';
import Dropdown from '$lib/components/shared/Dropdown.tsx';
import { activeProject, recentWorkspaces } from '$lib/stores/workspace';
import { agentBrowserTools, claudeMcpOff, mcpProjectOverrides, mcpServers } from '$lib/stores/settings';
import { mcpExternalOff } from '$lib/stores/mcpExternalOff';
import { CLI_MCP_AGENTS, listCliMcpServers, setCliMcpServer, type CliMcpAgent, type CliMcpServer } from '$lib/services/agent-mcp-cli';
import { listClaudeMcpServers, setClaudeMcpServer, type ClaudeMcpServer } from '$lib/services/claude-mcp';
import { serverKey } from '$lib/services/mcp-servers';
import { BROWSER_SERVER_KEY } from '$lib/stores/mcpBridge';
import {
  listExternalServers,
  overridesFor,
  projectOverrideKey,
  setClaudeDisabled,
  removeExternalServer,
  restoreExternalServer,
  withOverride,
  type McpConfigFormat,
} from '$lib/services/mcp-controls';

interface Source {
  label: string;
  format: McpConfigFormat;
  /** A home-folder config Rust knows by name, or a file inside the project. */
  agent?: string;
  file?: string;
}

const GLOBAL_SOURCES: Source[] = [
  { label: 'Claude Code', agent: 'claude', format: 'mcpServers' },
  { label: 'Codex', agent: 'codex', format: 'toml' },
  { label: 'Gemini CLI', agent: 'gemini', format: 'mcpServers' },
  { label: 'Antigravity', agent: 'agy', format: 'mcpServers' },
  { label: 'Antigravity IDE', agent: 'antigravity-ide', format: 'mcpServers' },
  { label: 'Cursor', agent: 'cursor', format: 'mcpServers' },
  { label: 'Copilot', agent: 'copilot', format: 'mcpServers' },
  { label: 'OpenCode', agent: 'opencode', format: 'mcp' },
  { label: 'Grok', agent: 'grok', format: 'toml' },
  { label: 'Droid', agent: 'droid', format: 'mcpServers' },
  { label: 'Pi', agent: 'pi', format: 'mcpServers' },
];

const PROJECT_SOURCES: Source[] = [
  { label: 'This project (.mcp.json)', file: '.mcp.json', format: 'mcpServers' },
  { label: 'This project (Cursor)', file: '.cursor/mcp.json', format: 'mcpServers' },
  { label: 'This project (Gemini)', file: '.gemini/settings.json', format: 'mcpServers' },
  { label: 'This project (OpenCode)', file: 'opencode.json', format: 'mcp' },
];

interface Row {
  id: string;
  name: string;
  summary: string;
  source: Source;
  on: boolean;
}

const read = (source: Source, root: string): Promise<string> => source.agent
  ? invoke<string>('mcp_read_global_agent_config', { agent: source.agent })
  : invoke<string>('fs_read_file', { path: `${root}/${source.file}` });

const write = (source: Source, root: string, content: string): Promise<void> => source.agent
  ? invoke('mcp_write_global_agent_config', { agent: source.agent, content })
  : invoke('fs_write_file', { path: `${root}/${source.file}`, content });

const sourceId = (source: Source, root: string) => source.agent ?? `${root}/${source.file}`;

const ALL = 'all';
const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** Every project folder Spacron knows, the open one first. */
function useProjectRoots(): { roots: string[]; open: string } {
  const project = useStore(activeProject);
  const workspaces = useStore(recentWorkspaces);
  const open = project && !project.id.startsWith('remote:') ? project.root_path : '';
  const seen = new Map<string, string>();
  for (const path of [open, ...(workspaces ?? []).flatMap((w) => w.project_paths ?? [])]) {
    if (path && !path.startsWith('remote:') && !seen.has(projectOverrideKey(path))) seen.set(projectOverrideKey(path), path);
  }
  return { roots: [...seen.values()], open };
}

/** Plugin servers and online connectors, switched with Claude's own setting. */
function ClaudeServers({ root, roots, everywhere }: { root: string; roots: string[]; everywhere: boolean }) {
  const offEverywhere = useStore(claudeMcpOff) ?? [];
  const [list, setList] = useState<ClaudeMcpServer[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  const load = () => run('list', async () => setList(await listClaudeMcpServers(root)));
  useEffect(() => { void load(); }, []);
  const toggle = (name: string, on: boolean) => run(name, async () => {
    if (everywhere) {
      const content = await invoke<string>('mcp_read_global_agent_config', { agent: 'claude' });
      const next = setClaudeDisabled(content, roots, name, !on);
      if (next === null) throw new Error('Could not safely edit the Claude Code config.');
      await invoke('mcp_write_global_agent_config', { agent: 'claude', content: next });
    } else {
      await setClaudeMcpServer(root, name, on);
    }
    if (everywhere || on) {
      claudeMcpOff.set([...offEverywhere.filter((entry) => entry !== name), ...(on ? [] : [name])]);
    }
    setList((all) => all?.map((server) => (server.name === name ? { ...server, status: on ? 'on' : 'disabled' } : server)) ?? null);
  });

  const row = (server: ClaudeMcpServer) => {
    const on = everywhere ? !offEverywhere.includes(server.name) : server.status !== 'disabled';
    return (
      <div className="agent-row" key={server.name}>
        <div className="agent-meta">
          <div className="agent-name-row"><span className="agent-name">{server.name.replace(/^(plugin:|claude\.ai )/, '')}</span></div>
          <small className="shell-hint">
            {busy === server.name ? 'Saving…' : everywhere ? (on ? 'Each project decides' : 'Off in all projects') : on ? server.status.replace('-', ' ') : 'Off'}
          </small>
        </div>
        <SwitchButton label={`${server.name} in Claude Code`} checked={on} disabled={busy !== ''} onChange={(next) => void toggle(server.name, next)} />
      </div>
    );
  };
  const kinds: [string, ClaudeMcpServer[]][] = [
    ['Claude plugin servers', (list ?? []).filter((s) => s.name.startsWith('plugin:'))],
    ['Claude online connectors', (list ?? []).filter((s) => s.name.startsWith('claude.ai '))],
    ['Other Claude servers', (list ?? []).filter((s) => !/^(plugin:|claude\.ai |spacron-)/.test(s.name))],
  ];

  return (
    <>
      <p className="shell-hint">
        {everywhere
          ? 'A switch here applies to every project.'
          : `A switch here applies to ${folderName(root)} only.`}
      </p>
      <button type="button" className="settings-secondary" disabled={busy !== ''} onClick={() => void load()}>
        {busy === 'list' ? 'Asking Claude…' : 'Refresh'}
      </button>
      {error && <p className="shell-hint" role="alert">{error}</p>}
      {kinds.filter(([, servers]) => servers.length > 0).map(([title, servers]) => (
        <Group key={title} title={title} summary={`${servers.length}`}>
          {servers.map(row)}
        </Group>
      ))}
    </>
  );
}

/** A drop-down section. Its content is built on first opening, then kept. */
function Group({ title, summary, startOpen = false, children }: { title: string; summary: string; startOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  const [opened, setOpened] = useState(startOpen);
  return (
    <div className="mcp-group">
      <button type="button" className="mcp-group-head" aria-expanded={open} onClick={() => { setOpen(!open); setOpened(true); }}>
        <span className="mcp-group-chevron" aria-hidden="true">›</span>
        <span className="mcp-group-title">{title}</span>
        <small className="shell-hint">{summary}</small>
        <small className="mcp-group-action">{open ? 'Hide' : 'Show details'}</small>
      </button>
      {opened && <div className="mcp-group-body agent-list" hidden={!open}>{children}</div>}
    </div>
  );
}

type CliLists = Partial<Record<CliMcpAgent, CliMcpServer[]>>;

/** Servers an agent manages itself, switched with that agent's own command. */
function useCliServers(root: string) {
  const [lists, setLists] = useState<CliLists>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLists({});
    setLoading(true);
    // Cursor saves its switch per folder, so it is only asked about one project.
    const agents = CLI_MCP_AGENTS.filter((entry) => !entry.perProject || root);
    void Promise.all(agents.map(async ({ agent, perProject }) => {
      // A rejected call means the agent is not installed: leave it out.
      const list = await listCliMcpServers(agent, perProject ? root : null).catch(() => null);
      if (live && list) setLists((all) => ({ ...all, [agent]: list }));
    })).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [root]);

  async function toggle(agent: CliMcpAgent, name: string, on: boolean, cwd: string | null) {
    setBusy(`${agent}:${name}`);
    setError('');
    try {
      await setCliMcpServer(agent, name, on, cwd);
      const list = await listCliMcpServers(agent, cwd);
      setLists((all) => ({ ...all, [agent]: list }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  return { lists, loading, busy, error, toggle };
}

/** Every MCP server agents can see, with a switch for each. */
export function McpControls() {
  const servers = useStore(mcpServers);
  const browserOn = useStore(agentBrowserTools);
  const overrides = useStore(mcpProjectOverrides);
  const off = useStore(mcpExternalOff);
  const { roots, open } = useProjectRoots();
  const [picked, setPicked] = useState<string | null>(null);
  const scope = picked ?? (open || ALL);
  const root = scope === ALL ? '' : scope;
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const cli = useCliServers(root);
  // Agents that answered for themselves, so their files are not listed twice.
  const covered = new Set<string>(CLI_MCP_AGENTS.filter((entry) => cli.lists[entry.agent]).flatMap((entry) => entry.sources));
  // Entries already switched off from here stay listed so they can be restored.
  const fileRows = rows.filter((row) => !row.on || !covered.has(row.source.agent ?? row.source.file ?? ''));

  const scan = useCallback(async () => {
    const sources = [...GLOBAL_SOURCES, ...(root ? PROJECT_SOURCES : [])];
    const found = await Promise.all(sources.map(async (source) => {
      const content = await read(source, root).catch(() => '');
      return listExternalServers(content, source.format).map((server): Row => ({
        id: `${sourceId(source, root)}::${server.name}`, ...server, source, on: true,
      }));
    }));
    const on = found.flat();
    const present = new Set(on.map((row) => row.id));
    const saved = Object.entries((get(mcpExternalOff) ?? {})).filter(([id]) => !present.has(id)).flatMap(([id, entry]): Row[] => {
      const source = sources.find((candidate) => id === `${sourceId(candidate, root)}::${entry.name}`);
      return source ? [{ id, name: entry.name, summary: entry.summary, source, on: false }] : [];
    });
    setRows([...on, ...saved].sort((a, b) => a.name.localeCompare(b.name) || a.source.label.localeCompare(b.source.label)));
  }, [root]);

  useEffect(() => { void scan(); }, [scan]);

  async function toggle(row: Row, on: boolean) {
    setBusy(row.id);
    setError('');
    try {
      const content = await read(row.source, root).catch((e) => {
        if (on) return '';
        throw e;
      });
      if (on) {
        const entry = (get(mcpExternalOff) ?? {})[row.id];
        const next = entry ? restoreExternalServer(content, row.source.format, row.name, entry.saved) : null;
        if (next === null) throw new Error(`Could not safely edit the ${row.source.label} config.`);
        await write(row.source, root, next);
        mcpExternalOff.update(({ [row.id]: _restored, ...rest }) => rest);
      } else {
        const removed = removeExternalServer(content, row.source.format, row.name);
        if (!removed) throw new Error(`Could not safely edit the ${row.source.label} config.`);
        // Saved before the file changes, so a failed write can never lose it.
        mcpExternalOff.update((all) => ({ ...all, [row.id]: { name: row.name, summary: row.summary, saved: removed.saved } }));
        await write(row.source, root, removed.content);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      await scan();
      setBusy('');
    }
  }

  const projectOverrides = overridesFor(overrides, root);
  const managed = [
    { key: BROWSER_SERVER_KEY, name: 'Playwright browser', enabled: browserOn, set: (on: boolean) => agentBrowserTools.set(on) },
    ...servers.map((server) => ({
      key: serverKey(server),
      name: server.name || 'Unnamed server',
      enabled: server.enabled,
      set: (on: boolean) => mcpServers.set(servers.map((s) => (s.id === server.id ? { ...s, enabled: on } : s))),
    })),
  ];

  const claudeRoot = root || open || roots[0];
  const labels = [...new Set([
    ...(claudeRoot ? ['Claude Code'] : []),
    ...CLI_MCP_AGENTS.filter((entry) => cli.lists[entry.agent]?.length).map((entry) => entry.label),
    ...fileRows.map((row) => row.source.label),
  ])];

  return (
    <>
      <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
        Switch servers off to save memory. Agents already running keep theirs until you restart them.
      </p>
      <div className="agent-row">
        <div className="agent-meta">
          <div className="agent-name-row"><span className="agent-name">Settings for</span></div>
          <small className="shell-hint">
            {root ? 'Choose “Default” to follow the all-projects switch.' : 'The switches below apply to every project without its own choice.'}
          </small>
        </div>
        <Dropdown
          ariaLabel="Which project these switches are for"
          value={scope}
          options={[
            { value: ALL, label: 'All projects' },
            ...roots.map((path) => ({ value: path, label: path === open ? `${folderName(path)} (open)` : folderName(path) })),
          ]}
          onChange={setPicked}
        />
      </div>

      <Group title="Spacron servers" summary={`${managed.filter((row) => projectOverrides[row.key] ?? row.enabled).length} of ${managed.length} on`}>
        {managed.map((row) => {
          const override = projectOverrides[row.key];
          const differing = Object.keys(overrides ?? {}).filter((key) => overrides[key][row.key] !== undefined);
          return (
            <div className="agent-row" key={row.key}>
              <div className="agent-meta">
                <div className="agent-name-row"><span className="agent-name">{row.name}</span></div>
                <small className="shell-hint">
                  {(override ?? row.enabled) ? 'On' : 'Off'}{root ? ` in ${folderName(root)}` : ''}
                  {!root && differing.length > 0 && ` · ${differing.length} project${differing.length === 1 ? ' has its' : 's have their'} own choice`}
                </small>
              </div>
              {!root && differing.length > 0 && (
                <button
                  type="button"
                  className="settings-secondary"
                  onClick={() => mcpProjectOverrides.set(differing.reduce((all, path) => withOverride(all, path, row.key, null), overrides))}
                >
                  Use this everywhere
                </button>
              )}
              {root ? (
                <Dropdown
                  ariaLabel={`${row.name} in ${folderName(root)}`}
                  value={override === undefined ? 'default' : override ? 'on' : 'off'}
                  options={[
                    { value: 'default', label: `Project: default (${row.enabled ? 'on' : 'off'})` },
                    { value: 'on', label: 'Project: on' },
                    { value: 'off', label: 'Project: off' },
                  ]}
                  onChange={(value) => mcpProjectOverrides.set(
                    withOverride(overrides, root, row.key, value === 'default' ? null : value === 'on'),
                  )}
                />
              ) : (
                <SwitchButton label={`${row.name} in all projects`} checked={row.enabled} onChange={row.set} />
              )}
            </div>
          );
        })}
      </Group>

      <p className="shell-hint" style={{ margin: '18px 0 8px' }}>
        Each agent's own servers and plugins. {cli.loading ? 'Still asking some agents…' : ''}
      </p>
      {(error || cli.error) && <p className="shell-hint" role="alert">{error || cli.error}</p>}
      {labels.map((label) => {
        const files = fileRows.filter((row) => row.source.label === label);
        const entry = CLI_MCP_AGENTS.find((candidate) => candidate.label === label);
        const own = (entry && cli.lists[entry.agent]) || [];
        const total = files.length + own.length;
        const on = files.filter((row) => row.on).length + own.filter((server) => server.on).length;
        const claude = label === 'Claude Code';
        return (
          <Group
            key={`${scope}:${label}`}
            title={label}
            summary={claude ? 'plugins, connectors and servers' : `${on} of ${total} on`}
          >
            {entry && own.map((server) => {
              const id = `${entry.agent}:${server.name}`;
              return (
                <div className="agent-row" key={id}>
                  <div className="agent-meta">
                    <div className="agent-name-row"><span className="agent-name">{server.name}</span></div>
                    <small className="shell-hint">
                      {cli.busy === id ? 'Saving…' : `${server.on ? 'On' : 'Off'} ${entry.perProject ? 'in this project' : 'in all projects'}`}
                    </small>
                  </div>
                  <SwitchButton
                    label={`${server.name} in ${label}`}
                    checked={server.on}
                    disabled={cli.busy !== ''}
                    onChange={(next) => void cli.toggle(entry.agent, server.name, next, entry.perProject ? root : null)}
                  />
                </div>
              );
            })}
            {files.map((row) => (
              <div className="agent-row" key={row.id}>
                <div className="agent-meta">
                  <div className="agent-name-row"><span className="agent-name">{row.name}</span></div>
                  <small className="shell-hint">{row.summary}</small>
                </div>
                <SwitchButton label={`${row.name} in ${label}`} checked={row.on} disabled={busy !== ''} onChange={(next) => void toggle(row, next)} />
              </div>
            ))}
            {claude && claudeRoot && <ClaudeServers root={claudeRoot} roots={roots} everywhere={!root} />}
          </Group>
        );
      })}
    </>
  );
}

function SwitchButton({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`settings-toggle${checked ? ' active' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
