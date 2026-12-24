import { PluginSection, usePluginSections } from './PluginSection';
import { useEffect, useMemo, useRef, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { AgentBrandMark } from './useAgentBrand';
import { useStore } from '$lib/react/useStore';
import { get } from '$lib/stores/storeCompat';
import { activeProject } from '$lib/stores/workspace';
import { closeSettings } from '$lib/stores/layout';
import { commandForStructuredAgent } from '$lib/services/structured-chat/panes';
import { pickDefaultStructuredAgent } from '$lib/services/structured-chat/agent-catalog';
import { sendToSharedAgentChat } from '$lib/services/shared-agent-send';
import {
  createPluginFolder,
  downloadMarketplacePlugin,
  fetchMarketplace,
  fetchMarketplaceListing,
  importSharedSkill,
  installPlugin,
  installedPlugins,
  listBundledSkills,
  isPluginInstalled,
  listAntigravityPlugins,
  marketplaceId,
  nativePluginInstallCommand,
  openPluginListing,
  PLUGIN_GROUPS,
  pluginGroup,
  pluginMarketplaces,
  publicListingIcon,
  readPluginFolder,
  setBundledSkillInstalled,
  listingIcon,
  uninstallPlugin,
  unpackArchive,
  upgradeLegacyPlugins,
  type InstalledPlugin,
  type BundledSkill,
  type InstalledAntigravityPlugin,
  type Marketplace,
  type MarketplacePlugin,
  type MarketplaceSource,
  type PluginOrigin,
  type PluginSummary,
} from '$lib/services/plugins';
import { PLUGIN_CREATOR_ICON, PLUGIN_CREATOR_ID, buildPluginRequest, writePluginCreator } from '$lib/services/plugin-creator';
import { MCP_CATALOG, catalogIconFor, installedFrom } from '$lib/services/mcp-catalog';
import { mcpServers } from '$lib/stores/settings';
import type { McpServer } from '$lib/services/mcp-servers';

const quiet = (message: string) => /^(Error: )?(cancelled|timeout):/.test(message);
const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, '');

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

/** A plugin's icon: its own (manifest or homepage), else a lettered tile. */
export function PluginIcon({
  title,
  icon,
  iconUrl,
  homepage,
  listing,
  small = false,
}: {
  title: string;
  icon?: string | null;
  iconUrl?: string | null;
  homepage?: string | null;
  /** Where the plugin is listed, for looking its icon up. */
  listing?: { source: string; plugin: string } | null;
  small?: boolean;
}) {
  const key = JSON.stringify([icon, iconUrl, homepage, listing?.source, listing?.plugin]);
  const [loaded, setLoaded] = useState<{ key: string; src: string | null } | null>(null);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const src = (loaded?.key === key ? loaded.src : null) ?? icon;
  const showImage = src && src !== brokenSrc;
  useEffect(() => {
    if ((icon && icon !== brokenSrc) || (!listing && !iconUrl && !homepage) || !ref.current) return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      const request = listing ? listingIcon(listing.source, listing.plugin, homepage) : publicListingIcon(iconUrl, homepage);
      void request.then((data) => { if (active) setLoaded({ key, src: data }); });
    });
    observer.observe(ref.current);
    return () => { active = false; observer.disconnect(); };
  }, [key, icon, iconUrl, brokenSrc, homepage, listing?.source, listing?.plugin]);
  return (
    <span ref={ref} className={`mcp-catalog-icon ${showImage ? 'is-image' : 'is-letter'}${small ? ' is-small' : ''}`} aria-hidden="true">
      {showImage ? <img src={src} alt="" draggable={false} onError={() => setBrokenSrc(src)} /> :
        <span className="mcp-catalog-letter">{title.charAt(0).toUpperCase()}</span>}
    </span>
  );
}

const MARKETPLACE_MARKS: Record<string, string> = {
  'claude-official': 'claude',
  'openai-curated': 'codex',
  'antigravity-official': 'agy',
  'copilot-official': 'copilot',
  'cursor-official': 'cursor-agent',
};

const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M12 5v14M5 12h14" strokeLinecap="round" />
  </svg>
);

const ChevronIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export type AddAction = 'create' | 'marketplace' | 'archive' | 'custom';

/** The header's Add button and its menu. */
export function AddMenu({ onPick }: { onPick: (action: AddAction) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  const items: { id: AddAction; label: string; icon: string }[] = [
    { id: 'create', label: 'Create plugin', icon: 'M12 3l2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z' },
    { id: 'marketplace', label: 'Add a marketplace', icon: 'M12 5v14M5 12h14' },
    { id: 'archive', label: 'Upload plugin archive', icon: 'M7 3h7l5 5v13H7zM14 3v5h5M12 18v-6M9 15l3-3 3 3' },
    { id: 'custom', label: 'Add custom MCP server', icon: 'M5 12h4l2-5 3 10 2-5h3' },
  ];
  return (
    <div className={`mcp-add${open ? ' is-open' : ''}`} ref={ref}>
      <button className="mcp-add-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Add <ChevronIcon />
      </button>
      {open && (
        <div className="mcp-add-menu" role="menu">
          {items.map((item) => (
            <button
              key={item.id}
              role="menuitem"
              className="mcp-add-item"
              onClick={() => { setOpen(false); onPick(item.id); }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d={item.icon} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Install review: what a plugin brings, its variables, Install / Cancel
// ---------------------------------------------------------------------------

/** What a server will reach or run, shown before anything is installed. */
function describeServer(spec: Record<string, unknown>): string {
  if (typeof spec.command === 'string') {
    const args = Array.isArray(spec.args) ? spec.args.map(String).join(' ') : '';
    return `runs: ${spec.command} ${args}`.trim();
  }
  const url = [spec.url, spec.serverUrl, spec.httpUrl].find((u) => typeof u === 'string');
  return typeof url === 'string' ? url : 'unsupported server shape';
}

export function InstallReview({
  summary,
  origin,
  onDone,
  onCancel,
}: {
  summary: PluginSummary;
  origin: PluginOrigin;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const servers = Object.keys(summary.mcpServers ?? {});
  const missing = summary.variables.filter((v) => !values[v]?.trim());

  const install = async () => {
    setError('');
    setBusy('Installing…');
    try {
      const { warnings } = await installPlugin(summary, origin, values, setBusy);
      onDone(warnings.length ? `Installed ${summary.title}. ${warnings.join(' ')}` : `Installed ${summary.title}.`);
    } catch (e) {
      const message = errorText(e);
      setBusy(null);
      if (!quiet(message)) setError(message);
    }
  };

  return (
    <div className="mcp-sheet">
      <div className="mcp-sheet-head">
        <PluginIcon
          title={summary.title}
          icon={catalogIconFor(summary.name) ?? summary.icon}
          homepage={summary.homepage}
          listing={origin.kind === 'marketplace' ? { source: origin.source, plugin: summary.name } : null}
        />
        <div className="mcp-catalog-text">
          <div className="mcp-catalog-name">
            <span className="mcp-catalog-title">{summary.title}</span>
            {summary.version && <span className="mcp-catalog-badge">v{summary.version}</span>}
          </div>
          <div className="mcp-sheet-desc">{summary.description || 'No description.'}</div>
        </div>
      </div>
      <ul className="mcp-sheet-list">
        <li>
          <strong>{servers.length} MCP server{servers.length === 1 ? '' : 's'}</strong>
          {servers.length ? ' shared with compatible agents and Spacron chat:' : ''}
          {servers.length > 0 && (
            <ul className="mcp-sheet-servers">
              {Object.entries(summary.mcpServers).map(([key, spec]) => (
                <li key={key}>
                  <span className="mcp-sheet-server-name">{key}</span>
                  <code>{describeServer(spec)}</code>
                </li>
              ))}
            </ul>
          )}
        </li>
        <li>
          <strong>{summary.skills.length} skill{summary.skills.length === 1 ? '' : 's'}</strong>
          {summary.skills.length ? ` for every agent that reads skills: ${summary.skills.map((s) => s.name).join(', ')}` : ''}
        </li>
        {(summary.commands.length > 0 || summary.agents.length > 0) && (
          <li>
            <strong>
              {summary.commands.length} command{summary.commands.length === 1 ? '' : 's'} and {summary.agents.length} sub-agent
              {summary.agents.length === 1 ? '' : 's'}
            </strong>
            : native in Claude Code, and shared as skills with every other agent
          </li>
        )}
        {summary.claudeOnly.length > 0 && (
          <li className="is-muted">Spacron skips provider-specific components such as {summary.claudeOnly.join(', ')}.</li>
        )}
      </ul>
      {summary.variables.length > 0 && (
        <div className="mcp-sheet-vars">
          <p className="mcp-catalog-panel-label">This plugin needs these values. They are saved with its servers.</p>
          {summary.variables.map((name) => (
            <label key={name} className="mcp-sheet-var">
              <span>{name}</span>
              <input
                type={/KEY|TOKEN|SECRET|PASSWORD/i.test(name) ? 'password' : 'text'}
                value={values[name] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
              />
            </label>
          ))}
        </div>
      )}
      {error && <p className="mcp-catalog-error">{error}</p>}
      <div className="mcp-sheet-actions">
        <span className="mcp-sheet-status">{busy}</span>
        <button className="settings-secondary" onClick={onCancel} disabled={!!busy && !busy.startsWith('Sign in')}>Cancel</button>
        <button className="settings-primary" onClick={() => void install()} disabled={!!busy || missing.length > 0}>
          Install
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add a marketplace / Create plugin panels
// ---------------------------------------------------------------------------

export function AddMarketplacePanel({ onDone, onCancel }: { onDone: (m: MarketplaceSource) => void; onCancel: () => void }) {
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const add = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const existing = get(pluginMarketplaces).find((market) => marketplaceId(market.source) === marketplaceId(source));
      if (existing) {
        onDone(existing);
        return;
      }
      const listing = await fetchMarketplace(source.trim());
      const entry: MarketplaceSource = { id: marketplaceId(source), source: source.trim(), name: listing.name };
      pluginMarketplaces.set([...get(pluginMarketplaces).filter((m) => m.id !== entry.id), entry]);
      onDone(entry);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mcp-sheet">
      <h4 className="mcp-sheet-title">Add a marketplace</h4>
      <p className="mcp-sheet-desc">
        A GitHub repository that lists plugins in <code>.claude-plugin/marketplace.json</code> (Claude Code) or{' '}
        <code>.agents/plugins/marketplace.json</code> (Codex), or a supported Cursor, Antigravity, or GitHub Copilot marketplace manifest.
      </p>
      <div className="mcp-catalog-panel-row">
        <input
          autoFocus
          value={source}
          placeholder="owner/repo or https://github.com/owner/repo"
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && source.trim()) void add(); if (e.key === 'Escape') onCancel(); }}
        />
        <button className="settings-primary" disabled={!source.trim() || busy} onClick={() => void add()}>
          {busy ? 'Checking…' : 'Add'}
        </button>
        <button className="settings-secondary" onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="mcp-catalog-error">{error}</p>}
    </div>
  );
}

export function CreatePluginPanel({ onDone, onCancel }: { onDone: (message: string) => void; onCancel: () => void }) {
  const project = useStore(activeProject);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const parent = project ? `${project.root_path.replace(/[\\/]+$/, '')}/plugins` : null;

  const create = async (withAi: boolean) => {
    setBusy(true);
    setError('');
    try {
      const summary = await createPluginFolder(parent, name.trim(), description.trim());
      await installPlugin(summary, { kind: 'created' }, {});
      if (withAi && project) {
        closeSettings();
        await sendToSharedAgentChat({
          command: commandForStructuredAgent(pickDefaultStructuredAgent()),
          projectId: project.id, cwd: project.root_path,
          text: buildPluginRequest(summary.title, summary.path, goal),
        });
        return;
      }
      onDone(`Created ${summary.title} at ${summary.path}. Edit its files, then reinstall it from Your plugins.`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <div className="mcp-sheet">
      <h4 className="mcp-sheet-title">Create plugin</h4>
      <p className="mcp-sheet-desc">
        {parent
          ? <>Made in this project at <code>plugins/</code>, so you can edit and commit it.</>
          : 'No project is open, so it is made in Spacron\'s own plugin folder.'}{' '}
        Describe what it should do and the chat builds it with the Plugin Creator.
      </p>
      <div className="mcp-sheet-form">
        <label className="mcp-sheet-var"><span>Name</span>
          <input autoFocus value={name} placeholder="Release notes" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="mcp-sheet-var"><span>Description</span>
          <input value={description} placeholder="One sentence: what it lets an agent do" onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="mcp-sheet-var"><span>What should it do?</span>
          <textarea rows={3} value={goal} placeholder="e.g. Use Linear and GitHub to write release notes from merged PRs" onChange={(e) => setGoal(e.target.value)} />
        </label>
      </div>
      {error && <p className="mcp-catalog-error">{error}</p>}
      <div className="mcp-sheet-actions">
        <span className="mcp-sheet-status">{busy ? 'Creating…' : ''}</span>
        <button className="settings-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="settings-secondary" onClick={() => void create(false)} disabled={busy || !name.trim()}>Create empty</button>
        <button
          className="settings-primary"
          onClick={() => void create(true)}
          disabled={busy || !name.trim() || !goal.trim() || !project}
        >
          Build with AI
        </button>
      </div>
    </div>
  );
}

/** Upload: a .zip, or a plugin folder. Resolves to a summary ready to review. */
export async function pickPluginSource(kind: 'archive' | 'folder'): Promise<{ summary: PluginSummary; origin: PluginOrigin } | null> {
  const picked = await openDialog(
    kind === 'archive'
      ? { multiple: false, filters: [{ name: 'Plugin archive', extensions: ['zip'] }], title: 'Choose a plugin archive' }
      : { multiple: false, directory: true, title: 'Choose a plugin folder' },
  );
  const path = Array.isArray(picked) ? picked[0] : picked;
  if (!path) return null;
  return kind === 'archive'
    ? { summary: await unpackArchive(path), origin: { kind: 'archive' } }
    : { summary: await readPluginFolder(path), origin: { kind: 'folder' } };
}

// ---------------------------------------------------------------------------
// Marketplaces tab
// ---------------------------------------------------------------------------

function InstalledAntigravityPlugins({ query, onReview }: {
  query: string;
  onReview: (summary: PluginSummary, origin: PluginOrigin) => void;
}) {
  const imported = useStore(installedPlugins);
  const [plugins, setPlugins] = useState<InstalledAntigravityPlugin[] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setPlugins(null);
    setError('');
    void listAntigravityPlugins()
      .then((rows) => { if (active) setPlugins(rows); })
      .catch((e) => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [refresh]);

  const review = async (plugin: InstalledAntigravityPlugin) => {
    setReading(plugin.path);
    setError('');
    try {
      onReview(await readPluginFolder(plugin.path), { kind: 'folder' });
    } catch (e) {
      setError(`${plugin.name}: ${errorText(e)}`);
    } finally {
      setReading(null);
    }
  };
  const section = usePluginSections(query);
  const matching = plugins?.filter((plugin) => plugin.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <PluginSection label="Installed in Antigravity" icon="other" count={matching?.length ?? 0}
      {...section('antigravity', true)}
      action={<button className="settings-secondary mcp-small-button" aria-label="Refresh installed Antigravity plugins" onClick={() => setRefresh((n) => n + 1)}>Refresh</button>}>
      {error && <p className="mcp-catalog-error" role="alert">{error}</p>}
      {!plugins && !error && <p className="mcp-catalog-empty" role="status">Checking installed plugins…</p>}
      {plugins && !matching?.length && (
        <p className="mcp-catalog-empty">{plugins.length ? 'No installed plugins match your search.' : 'No installed plugins found in Antigravity.'}</p>
      )}
      <div className="mcp-catalog-grid">
        {matching?.map((plugin) => (
          <div className="mcp-catalog-item" key={plugin.path}>
            <div className="mcp-catalog-row">
              <PluginIcon title={plugin.name} icon={catalogIconFor(plugin.name)} />
              <div className="mcp-catalog-text">
                <div className="mcp-catalog-title">{plugin.name}</div>
                {plugin.version && <div className="mcp-catalog-desc">v{plugin.version}</div>}
              </div>
              {imported.some((item) => item.path === plugin.path) ? (
                <span className="agents-row-badge" data-tone="ready">Imported</span>
              ) : (
                <button className="settings-secondary mcp-small-button" disabled={!!reading} aria-label={`Import ${plugin.name}`} onClick={() => void review(plugin)}>
                  {reading === plugin.path ? 'Reading…' : 'Import'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </PluginSection>
  );
}

export function MarketplacesTab({
  query,
  selected,
  onSelect,
  onReview,
}: {
  query: string;
  selected: string | null;
  onSelect: (id: string) => void;
  onReview: (summary: PluginSummary, origin: PluginOrigin) => void;
}) {
  const markets = useStore(pluginMarketplaces);
  const installed = useStore(installedPlugins);
  const servers = useStore(mcpServers);
  const current = markets.find((m) => m.id === selected) ?? markets[0] ?? null;
  const [listing, setListing] = useState<Record<string, Marketplace | { error: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<{ market: string; plugin: string } | null>(null);

  useEffect(() => {
    if (!current || listing[current.id]) return;
    fetchMarketplaceListing(current)
      .then((m) => setListing((l) => ({ ...l, [current.id]: m })))
      .catch((e) => setListing((l) => ({ ...l, [current.id]: { error: errorText(e) } })));
  }, [current, listing]);

  const data = current ? listing[current.id] : undefined;
  const plugins = useMemo(() => {
    if (!data || 'error' in data) return [];
    const q = query.trim().toLowerCase();
    return data.plugins.filter((p) => !q || `${p.title} ${p.name} ${p.description} ${p.category ?? ''} ${p.keywords?.join(' ') ?? ''}`.toLowerCase().includes(q));
  }, [data, query]);

  const section = usePluginSections(query);
  const groups = useMemo(
    () =>
      PLUGIN_GROUPS.map((g) => ({ ...g, plugins: plugins.filter((p) => pluginGroup(p.category, p.keywords) === g.id) })).filter(
        (g) => g.plugins.length > 0,
      ),
    [plugins],
  );

  const download = async (market: MarketplaceSource, plugin: MarketplacePlugin) => {
    setBusy(plugin.name);
    setError('');
    try {
      const summary = await downloadMarketplacePlugin(market.source, plugin.name);
      onReview(summary, { kind: 'marketplace', marketplace: market.id, source: market.source });
    } catch (e) {
      setError(`${plugin.title}: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const removeMarket = (m: MarketplaceSource) => {
    pluginMarketplaces.set(get(pluginMarketplaces).filter((x) => x.id !== m.id));
  };

  if (!current) return <p className="mcp-catalog-empty">No marketplaces. Add one from the Add menu.</p>;
  return (
    <div>
      <div className="mcp-market-pills" role="tablist" aria-label="Marketplaces">
        {markets.map((m) => (
          <button
            key={m.id}
            role="tab"
            aria-selected={m.id === current.id}
            className={`mcp-pill mcp-market-pill${m.id === current.id ? ' is-active' : ''}`}
            onClick={() => onSelect(m.id)}
          >
            {MARKETPLACE_MARKS[m.id] && <AgentBrandMark command={MARKETPLACE_MARKS[m.id]} name={m.name} className="mcp-market-mark" />}
            {m.name}
          </button>
        ))}
      </div>
      <div className="mcp-market-meta">
        <span className="shell-hint">{current.source}</span>
        <span className="mcp-market-meta-actions">
          {(current.provider === 'antigravity' || current.provider === 'cursor') && (
            <button
              className="settings-secondary mcp-small-button"
              onClick={() => {
                setError('');
                const url = current.provider === 'cursor' ? 'https://cursor.com/marketplace' : current.source;
                void openPluginListing(url).catch((e) => setError(errorText(e)));
              }}
            >
              Open full catalog
            </button>
          )}
          {current.provider === 'antigravity' && (
            <button
              className="settings-secondary mcp-small-button"
              onClick={async () => {
                setError('');
                try {
                  const picked = await pickPluginSource('folder');
                  if (picked) onReview(picked.summary, picked.origin);
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            >
              Import plugin folder
            </button>
          )}
          <button className="settings-secondary mcp-small-button" onClick={() => setListing((l) => { const n = { ...l }; delete n[current.id]; return n; })}>Refresh</button>
          {!current.builtin && <button className="settings-secondary mcp-small-button" onClick={() => removeMarket(current)}>Remove marketplace</button>}
        </span>
      </div>
      {current.provider === 'antigravity' ? (
        <p className="mcp-market-warning">Copy a command to install in Antigravity. Import the plugin folder to share compatible MCP servers and skills in Spacron.</p>
      ) : (
        <p className="mcp-market-warning">Only install plugins you trust: a plugin can run programs and reach services on your behalf.</p>
      )}
      {error && <p className="mcp-catalog-error">{error}</p>}
      {current.provider === 'antigravity' && <InstalledAntigravityPlugins query={query} onReview={onReview} />}
      {!data && <p className="mcp-catalog-empty">Loading {current.name}…</p>}
      {data && 'error' in data && <p className="mcp-catalog-error">{data.error}</p>}
      {data && !('error' in data) && (
        <>
          {groups.map((group, index) => (
            <PluginSection key={group.id} label={group.label} icon={group.id} count={group.plugins.length}
              {...section(`${current.id}:${group.id}`, index === 0)}>
              <div className="mcp-catalog-grid">
                  {group.plugins.map((plugin) => {
            const pluginName = plugin.nativeId ? plugin.name.split('@')[0] : plugin.name;
            const isInstalled = isPluginInstalled(pluginName, installed, servers);
            const nativeCommand = nativePluginInstallCommand(current, plugin, data);
            const commandCopied = copied?.market === current.id && copied.plugin === plugin.name;
            const canDownload = plugin.installable && !isInstalled && !busy;
            return (
              <div className="mcp-catalog-item" key={plugin.name}>
                <div
                  className={`mcp-catalog-row${canDownload ? ' is-clickable' : ''}`}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest('button, input, a, label')) return;
                    if (canDownload) void download(current, plugin);
                  }}
                >
                  <PluginIcon
                    title={plugin.title}
                    icon={plugin.iconUrl ? null : catalogIconFor(pluginName)}
                    iconUrl={plugin.iconUrl}
                    homepage={plugin.homepage}
                    listing={current.provider === 'antigravity' ? undefined : { source: current.source, plugin: plugin.name }}
                  />
                  <div className="mcp-catalog-text">
                    <div className="mcp-catalog-name">
                      <span className="mcp-catalog-title">{plugin.title}</span>
                    </div>
                    <div className="mcp-catalog-desc">{plugin.description}</div>
                  </div>
                  {isInstalled ? (
                    <span className="agents-row-badge" data-tone="ready">Installed</span>
                  ) : !plugin.installable && nativeCommand ? (
                    <button
                      className="settings-secondary mcp-small-button"
                      disabled={!nativeCommand}
                      aria-label={commandCopied ? `Install command copied for ${plugin.title}` : `Copy install command for ${plugin.title}`}
                      onClick={async () => {
                        if (!nativeCommand) return;
                        setError('');
                        setCopied(null);
                        try {
                          await writeText(nativeCommand);
                          setCopied({ market: current.id, plugin: plugin.name });
                        } catch (e) {
                          setError(errorText(e));
                        }
                      }}
                    >
                      {commandCopied ? 'Copied' : 'Copy command'}
                    </button>
                  ) : busy === plugin.name ? (
                    <span className="mcp-sheet-status">Downloading…</span>
                  ) : (
                    <button
                      className="mcp-catalog-action"
                      aria-label={plugin.installable ? `Install ${plugin.title}` : `${plugin.title} is not hosted on GitHub, so Spacron cannot download it`}
                      disabled={!plugin.installable || !!busy}
                      onClick={() => void download(current, plugin)}
                    >
                      <PlusIcon />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
              </div>
            </PluginSection>
          ))}
          {!plugins.length && <p className="mcp-catalog-empty">No plugins match “{query}”.</p>}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Your plugins tab
// ---------------------------------------------------------------------------

/** Where an installed plugin is listed, for its icon. */
const listingOf = (p: InstalledPlugin) =>
  p.origin.kind === 'marketplace' ? { source: p.origin.source, plugin: p.name } : null;

const pluginSources = [
  ['marketplace', 'Marketplaces'],
  ['folder', 'From folders'],
  ['archive', 'From archives'],
  ['created', 'Created here'],
  ['builtin', 'Built in'],
] as const;

export function SharedSkills() {
  const skills = useStore(installedPlugins).filter((plugin) => plugin.origin.kind === 'skill');
  const [catalog, setCatalog] = useState<BundledSkill[] | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void listBundledSkills().then(
      (entries) => { if (active) setCatalog(entries); },
      (err) => {
        if (!active) return;
        const message = errorText(err);
        setCatalogError(message.includes('Unknown RPC command: bundled_skills_list')
          ? 'This build does not have the skill installer yet. Relaunch the development app or update the installed app when the feature is released.'
          : `Could not load built-in skills. ${message}`);
      },
    );
    return () => { active = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function add(directory: boolean) {
    void run(async () => {
      const path = await openDialog({
        directory,
        multiple: false,
        title: directory ? 'Choose a folder containing SKILL.md' : 'Choose SKILL.md',
        filters: directory ? undefined : [{ name: 'Agent skill', extensions: ['md'] }],
      });
      if (typeof path !== 'string') return;
      const skill = await importSharedSkill(path);
      setNotice(`${skill.title} is ready for new agent sessions.`);
    });
  }

  function remove(skill: InstalledPlugin) {
    void run(async () => {
      await uninstallPlugin(skill);
      setRemoving(null);
      setNotice(`Removed ${skill.title} from shared skills.`);
    });
  }

  return <>
    <p className="shell-hint">Install a built-in skill or import your own. Start a new session with a supported local agent to load it.</p>
    {catalogError && <p className="shell-hint" role="alert">{catalogError}</p>}
    {catalog === null && !catalogError && <p className="shell-hint" role="status">Loading built-in skills…</p>}
    {catalog && <div className="agent-list" aria-label="Built-in skills">
      {catalog.map((skill) => {
        const title = skill.id.charAt(0).toUpperCase() + skill.id.slice(1).replace(/-/g, ' ');
        const installed = skill.installedCopies > 0;
        return <div className="agent-row" key={skill.id}>
          <div className="agent-meta">
            <div className="agent-name-row">
              <span className="agent-name">{title}</span>
              {installed && <span className="mcp-catalog-badge">Installed</span>}
            </div>
            <small className="shell-hint">{skill.description}</small>
            {installed && <small className="shell-hint"><code>spacron-mcp-{skill.id}</code></small>}
          </div>
          <button type="button" className={installed ? 'settings-secondary' : 'settings-primary'} disabled={busy}
            aria-label={`${installed ? 'Uninstall' : 'Install'} ${title}`}
            onClick={() => void run(async () => {
              setCatalog(await setBundledSkillInstalled(skill.id, !installed));
              setNotice(installed ? `Uninstalled ${title}.` : `${title} is ready for new agent sessions.`);
            })}>
            {installed ? 'Uninstall' : 'Install'}
          </button>
        </div>;
      })}
    </div>}
    {skills.length > 0 && <div className="agent-list">
      {skills.map((skill) => <div className="agent-row" key={skill.id}>
        <div className="agent-meta">
          <div className="agent-name-row"><span className="agent-name">{skill.title}</span></div>
          <small className="shell-hint">{skill.description}</small>
          {skill.skillFolders[0] && <small className="shell-hint"><code>{skill.skillFolders[0]}</code></small>}
        </div>
        {removing === skill.id ? <>
          <button type="button" className="settings-secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button>
          <button type="button" className="settings-danger" disabled={busy} onClick={() => remove(skill)}>Confirm removal</button>
        </> : <button type="button" className="settings-secondary" disabled={busy} aria-label={`Remove ${skill.title}`} onClick={() => setRemoving(skill.id)}>Remove</button>}
      </div>)}
    </div>}
    <div className="settings-action-row" aria-label="Import a custom skill">
      <button type="button" className="settings-primary" disabled={busy} onClick={() => add(false)}>Add SKILL.md</button>
      <button type="button" className="settings-secondary" disabled={busy} onClick={() => add(true)}>Add skill folder</button>
    </div>
    {notice && <p className="shell-hint" role="status">{notice}</p>}
    {error && <p className="shell-hint" role="alert">{error}</p>}
  </>;
}

export function YourPluginsTab({
  query,
  onReview,
  onNotice,
}: {
  query: string;
  onReview: (summary: PluginSummary, origin: PluginOrigin) => void;
  onNotice: (message: string) => void;
}) {
  const installed = useStore(installedPlugins);
  const [busy, setBusy] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  // Older installs listed commands and sub-agents as Claude Code only; share
  // them with every agent now.
  useEffect(() => { void upgradeLegacyPlugins(); }, []);
  const list = installed.filter((p) => p.origin.kind !== 'skill' && (!q || `${p.title} ${p.description}`.toLowerCase().includes(q)));
  const section = usePluginSections(query);
  const hasCreator = installed.some((p) => p.id === PLUGIN_CREATOR_ID);

  const reinstall = async (p: InstalledPlugin) => {
    setBusy(p.id);
    try {
      onReview(await readPluginFolder(p.path), p.origin);
    } catch (e) {
      onNotice(`${p.title}: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const addCreator = async () => {
    setBusy(PLUGIN_CREATOR_ID);
    try {
      // One click installs it: Spacron wrote it, so there is nothing to review.
      const { plugin } = await installPlugin(await writePluginCreator(), { kind: 'builtin' }, {});
      onNotice(`Installed ${plugin.title}. Any agent can now build a plugin when you ask.`);
    } catch (e) {
      onNotice(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      {!hasCreator && !q && (
        <div className="mcp-catalog-item mcp-creator-promo">
          <div className="mcp-catalog-row">
            <PluginIcon title="Plugin Creator" icon={`data:image/svg+xml,${encodeURIComponent(PLUGIN_CREATOR_ICON)}`} />
            <div className="mcp-catalog-text">
              <div className="mcp-catalog-name"><span className="mcp-catalog-title">Plugin Creator</span><span className="mcp-catalog-badge">Built in</span></div>
              <div className="mcp-catalog-desc">Build plugins with your agents.</div>
            </div>
            <button className="mcp-catalog-action" aria-label="Add Plugin Creator" disabled={!!busy} onClick={() => void addCreator()}>
              <PlusIcon />
            </button>
          </div>
        </div>
      )}
      {list.length === 0 ? (
        <p className="mcp-catalog-empty">
          {q ? 'No matching plugins.' : 'Use Add to install or create a plugin.'}
        </p>
      ) : (
        pluginSources.map(([source, label]) => {
          const entries = list.filter(plugin => plugin.origin.kind === source);
          if (!entries.length) return null;
          return (
            <PluginSection key={source} label={label} icon={source} count={entries.length} {...section(source, true)}>
              <div className="mcp-plugin-list">
                {entries.map((p) => (
                  <div className="mcp-plugin-row" key={p.id}>
                    <PluginIcon title={p.title} icon={catalogIconFor(p.name) ?? p.icon} homepage={p.homepage} listing={listingOf(p)} />
                    <div className="mcp-catalog-text">
                      <div className="mcp-catalog-name">
                        <span className="mcp-catalog-title">{p.title}</span>
                      </div>
                      <div className="mcp-catalog-desc">
                        {p.serverIds.length} server{p.serverIds.length === 1 ? '' : 's'} · {p.skillFolders.length} skill{p.skillFolders.length === 1 ? '' : 's'}
                        {p.claudeOnly.length ? ` · Skipped: ${p.claudeOnly.join(', ')}` : ''}
                        {p.claudeOnly.some((part) => /command|sub-agent/.test(part)) ? ' · Reinstall to share its commands with every agent' : ''}
                      </div>
                    </div>
                    <button className="settings-secondary mcp-catalog-text-button" disabled={busy === p.id} onClick={() => void reinstall(p)}>
                      Reinstall
                    </button>
                    <button
                      className="settings-secondary mcp-catalog-text-button"
                      onClick={() => void uninstallPlugin(p).then(() => onNotice(`Removed ${p.title}.`))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </PluginSection>
          );
        })
      )}
    </div>
  );
}

/** The icon for a row of the user's server list: its catalog entry's, its plugin's, or a letter. */
export function ServerIcon({ server }: { server: McpServer }) {
  const plugins = useStore(installedPlugins);
  // The catalog's tile for this service however the row was added, so a
  // server from a plugin or typed by hand looks the same as the catalog's.
  const entry = server.catalogId
    ? MCP_CATALOG.find((e) => e.id === server.catalogId)
    : MCP_CATALOG.find((e) => installedFrom(e, [server]) === server);
  if (entry?.icon) {
    return (
      <span className="mcp-catalog-icon is-image is-small" aria-hidden="true">
        <img src={`/mcp-icons/${entry.icon}`} alt="" draggable={false} />
      </span>
    );
  }
  const plugin = server.pluginId ? plugins.find((p) => p.id === server.pluginId) : undefined;
  return (
    <span className="mcp-server-icon">
      <PluginIcon title={plugin?.title ?? server.name ?? '?'} icon={plugin?.icon} homepage={plugin?.homepage} listing={plugin ? listingOf(plugin) : null} />
    </span>
  );
}

export type { MarketplaceSource };
