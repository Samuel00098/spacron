/**
 * Plugins: Claude Code / Codex plugin folders, as Spacron uses them.
 *
 * A plugin can carry MCP servers, skills, and Claude Code-only parts
 * (commands, sub-agents, hooks, language servers). Spacron gives:
 *
 * - its **MCP servers** to every agent CLI and the chat, as ordinary rows of
 *   the user's server list tagged `pluginId` — so they go through the same
 *   writers, sign-in proxy and pruning as any other server;
 * - its **skills** to Claude Code and Codex, copied into their user skill
 *   folders as `spacron-<plugin>-<skill>` (`commands/plugins.rs`);
 * - the Claude Code-only parts are listed, not run.
 *
 * Files are fetched, unpacked and read in Rust; this module decides what to do
 * with them and keeps the installed list.
 */
import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { mcpServers } from '$lib/stores/settings';
import { sameServer, serverKey, validateServer, type McpServer } from './mcp-servers';
import { notifyMcpOAuthChanged } from './mcp-oauth';
import { MCP_CATEGORIES, type McpCatalogCategory } from './mcp-catalog';

export interface PluginSkill {
  name: string;
  description: string;
}

/** What `commands/plugins.rs` reads out of a plugin folder. */
export interface PluginSummary {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string | null;
  homepage: string | null;
  author: string | null;
  path: string;
  mcpServers: Record<string, Record<string, unknown>>;
  /** `${NAME}` placeholders the user has to fill in. */
  variables: string[];
  skills: PluginSkill[];
  claudeOnly: string[];
  /** Slash commands and sub-agents: native in Claude Code, skills everywhere else. */
  commands: string[];
  agents: string[];
  icon: string | null;
}

export interface MarketplacePlugin {
  name: string;
  title: string;
  description: string;
  category: string | null;
  /** Topics to group by when the category says nothing. */
  keywords?: string[];
  homepage: string | null;
  author: string | null;
  installable: boolean;
  nativeId?: string;
  iconUrl?: string | null;
}

export interface Marketplace {
  name: string;
  owner: string | null;
  plugins: MarketplacePlugin[];
}

export interface MarketplaceSource {
  id: string;
  /** Repository reference or official catalog URL. */
  source: string;
  name: string;
  /** Shipped with Spacron; can be hidden but not deleted. */
  builtin?: boolean;
  provider?: 'antigravity' | 'copilot' | 'cursor';
}

export type PluginOrigin =
  | { kind: 'marketplace'; marketplace: string; source: string }
  | { kind: 'archive' }
  | { kind: 'folder' }
  | { kind: 'skill' }
  | { kind: 'created' }
  | { kind: 'builtin' };

export interface InstalledPlugin {
  id: string;
  name: string;
  title: string;
  description: string;
  path: string;
  origin: PluginOrigin;
  /** Ids of the server rows this plugin added. */
  serverIds: string[];
  /** Skill folders written into Claude Code's and Codex's skill dirs. */
  skillFolders: string[];
  claudeOnly: string[];
  icon: string | null;
  homepage: string | null;
  installedAt: number;
}

export const DEFAULT_MARKETPLACES: MarketplaceSource[] = [
  { id: 'claude-official', source: 'anthropics/claude-plugins-official', name: 'Claude plugins', builtin: true },
  { id: 'openai-curated', source: 'openai/plugins', name: 'Codex plugins', builtin: true },
  { id: 'antigravity-official', source: 'https://antigravity.google/docs/marketplace/', name: 'Antigravity plugins', builtin: true, provider: 'antigravity' },
  { id: 'copilot-official', source: 'github/awesome-copilot', name: 'Copilot plugins', builtin: true, provider: 'copilot' },
  { id: 'cursor-official', source: 'cursor/plugins', name: 'Cursor plugins', builtin: true, provider: 'cursor' },
];

// ---------------------------------------------------------------------------
// Persistent state (own keys: the settings store belongs to Settings)
// ---------------------------------------------------------------------------

function stored<T>(key: string, fallback: T, restore: (value: T) => T = (value) => value) {
  let initial = fallback;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (raw) initial = restore(JSON.parse(raw) as T);
  } catch {
    // Unreadable storage: start from the default.
  }
  const store = writable<T>(initial);
  store.subscribe((value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage unavailable (private window, tests): the session still works.
    }
  });
  return store;
}

export const installedPlugins = stored<InstalledPlugin[]>('spacron.installedPlugins', []);
export function restoreMarketplaces(saved: MarketplaceSource[]): MarketplaceSource[] {
  if (!Array.isArray(saved)) return DEFAULT_MARKETPLACES;
  const defaults = new Set(DEFAULT_MARKETPLACES.map((market) => marketplaceId(market.source)));
  const builtinIds = new Set(DEFAULT_MARKETPLACES.map((market) => market.id));
  return [...DEFAULT_MARKETPLACES, ...saved.filter((market) =>
    !builtinIds.has(market.id) && !defaults.has(marketplaceId(market.source)),
  )];
}

export const pluginMarketplaces = stored('spacron.pluginMarketplaces', DEFAULT_MARKETPLACES, restoreMarketplaces);

// ---------------------------------------------------------------------------
// Turning a plugin's MCP servers into server rows
// ---------------------------------------------------------------------------

/** Replace `${NAME}` with the user's values, everywhere in a JSON value. */
export function fillVariables<T>(value: T, values: Record<string, string>): T {
  if (typeof value === 'string') {
    return value.replace(/\$\{(?:env:|user_config\.)?([A-Za-z0-9_]+)\}/g, (match, name: string) =>
      name in values ? values[name] : match,
    ) as T;
  }
  if (Array.isArray(value)) return value.map((v) => fillVariables(v, values)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillVariables(v, values)])) as T;
  }
  return value;
}

const asStringMap = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  // An empty value (a `${VAR:-}` default) means "not set": sending an empty
  // Authorization header would fail where omitting it works.
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string' && val.trim()) out[k] = val;
  return Object.keys(out).length ? out : undefined;
};

/**
 * One entry of a plugin's `mcpServers` as a server row, or null when it is not
 * a shape Spacron can run. Plugins spell the transport several ways
 * (`http`, `streamable-http`, `url`, `sse`, `stdio`, or nothing).
 */
export function pluginServerRow(pluginId: string, key: string, spec: Record<string, unknown>, name: string): McpServer | null {
  const type = String(spec.type ?? spec.transport ?? '').toLowerCase();
  const url = [spec.url, spec.serverUrl, spec.httpUrl].find((u): u is string => typeof u === 'string' && !!u.trim());
  const base = { id: `mcp-plugin-${pluginId}-${key}-${Date.now().toString(36)}`, name, enabled: true, pluginId };
  if (typeof spec.command === 'string' && spec.command.trim()) {
    return {
      ...base,
      transport: 'stdio',
      command: spec.command,
      args: Array.isArray(spec.args) ? spec.args.map(String) : [],
      env: asStringMap(spec.env),
    };
  }
  if (!url) return null;
  return { ...base, transport: type === 'sse' ? 'sse' : 'http', url, headers: asStringMap(spec.headers) };
}

/** A name for a plugin's server that does not collide with the user's list. */
function serverName(plugin: PluginSummary, key: string, taken: McpServer[]): string {
  const candidates = [key, `${plugin.name}-${key}`];
  for (const name of candidates) {
    if (!taken.some((s) => serverKey(s) === serverKey({ name }))) return name;
  }
  let n = 2;
  while (taken.some((s) => serverKey(s) === serverKey({ name: `${plugin.name}-${key}-${n}` }))) n += 1;
  return `${plugin.name}-${key}-${n}`;
}

export interface InstallProgress {
  (message: string): void;
}

export interface InstallResult {
  plugin: InstalledPlugin;
  /** Servers added without a sign-in because it failed (the agents can still sign in). */
  warnings: string[];
}

/**
 * Install a plugin Rust has already put on disk: add its servers (signing in
 * to the ones that need it, in the user's browser), copy its skills to the
 * agents, and record it. Throws `cancelled:` when the user cancels a sign-in;
 * nothing is left half-installed in that case.
 */
export async function installPlugin(
  summary: PluginSummary,
  origin: PluginOrigin,
  values: Record<string, string>,
  progress: InstallProgress = () => {},
): Promise<InstallResult> {
  const existing = get(installedPlugins).find((p) => p.id === summary.id);
  if (existing) await uninstallPlugin(existing, { keepFiles: true });

  const warnings: string[] = [];
  const rows: McpServer[] = [];
  const current = get(mcpServers);
  for (const [key, spec] of Object.entries(summary.mcpServers ?? {})) {
    const filled = fillVariables(spec, values);
    const row = pluginServerRow(summary.id, key, filled, serverName(summary, key, [...current, ...rows]));
    if (!row) {
      warnings.push(`${key}: not a server shape Spacron can run, skipped.`);
      continue;
    }
    // Already there from the catalog, another plugin or by hand: reuse it,
    // never add the same server twice.
    const existing = sameServer(row, current);
    if (existing) {
      warnings.push(`${existing.name} was already installed, so it was kept as is.`);
      continue;
    }
    if (validateServer(row, [...current, ...rows])) {
      warnings.push(`${key}: ${validateServer(row, [...current, ...rows])}`);
      continue;
    }
    if (row.transport !== 'stdio' && !row.headers && row.url?.startsWith('https://')) {
      const needsSignIn = await invoke<boolean>('mcp_oauth_needs_sign_in', { url: row.url }).catch(() => false);
      if (needsSignIn) {
        progress(`Sign in to ${row.name} in your browser…`);
        try {
          await invoke('mcp_oauth_sign_in', { key: serverKey(row), url: row.url, name: row.name });
          row.oauth = true;
          notifyMcpOAuthChanged();
        } catch (e) {
          const message = String(e);
          if (/^cancelled:|^timeout:/.test(message)) throw new Error(message);
          warnings.push(`${row.name}: sign-in failed (${message}). Added anyway; agents can sign in themselves.`);
        }
      }
    }
    rows.push(row);
  }

  progress('Installing skills…');
  const skillFolders = (summary.skills.length || summary.commands.length || summary.agents.length)
    ? await invoke<string[]>('plugin_enable_skills', { pluginId: summary.id, path: summary.path })
    : [];

  mcpServers.set([...get(mcpServers), ...rows]);
  const plugin: InstalledPlugin = {
    id: summary.id,
    name: summary.name,
    title: summary.title,
    description: summary.description,
    path: summary.path,
    origin,
    serverIds: rows.map((r) => r.id),
    skillFolders,
    claudeOnly: summary.claudeOnly,
    icon: summary.icon,
    homepage: summary.homepage,
    installedAt: Date.now(),
  };
  installedPlugins.set([...get(installedPlugins).filter((p) => p.id !== plugin.id), plugin]);
  return { plugin, warnings };
}

/**
 * Whether a marketplace plugin is already installed: as a plugin (from any
 * marketplace, an archive or a folder), or as a server of the same name from
 * the catalog or by hand. Matched by name, since a listing does not say which
 * servers a plugin carries until it is downloaded.
 */
export function isPluginInstalled(name: string, installed: InstalledPlugin[], servers: McpServer[]): boolean {
  const key = serverKey({ name });
  return installed.some((p) => p.name === name || p.id === name) || servers.some((s) => serverKey(s) === key);
}

/**
 * Plugins installed before commands and sub-agents were shared recorded them
 * as "Claude Code only". Re-copy their parts so every agent gets them, and
 * fix the record. Runs once per such plugin; failures leave it as it was.
 */
export async function upgradeLegacyPlugins(): Promise<void> {
  const stale = get(installedPlugins).filter((p) => p.claudeOnly.some((part) => /command|sub-agent/.test(part)));
  await resyncPlugins(stale);
}

/**
 * Re-copy every installed plugin's skills, commands and sub-agents into the
 * agents' skill folders. Run once at startup, so an agent installed since the
 * plugin was (Kiro, Antigravity, droid, Gemini get their folders only when
 * present) receives them, and so earlier copies pick up current naming.
 */
export async function syncPluginSkills(): Promise<void> {
  await resyncPlugins(get(installedPlugins));
}

export async function importSharedSkill(path: string): Promise<InstalledPlugin> {
  const summary = await invoke<PluginSummary>('plugin_import_skill', { path });
  try {
    const { plugin } = await installPlugin(summary, { kind: 'skill' }, {});
    return plugin;
  } catch (error) {
    await invoke('plugin_disable_skills', { pluginId: summary.id }).catch(() => {});
    await invoke('plugin_delete_files', { path: summary.path }).catch(() => {});
    throw error;
  }
}

export interface BundledSkill {
  id: string;
  description: string;
  installedCopies: number;
}

export const listBundledSkills = () => invoke<BundledSkill[]>('bundled_skills_list');
export const setBundledSkillInstalled = (id: string, installed: boolean) =>
  invoke<BundledSkill[]>('bundled_skill_set_installed', { id, installed });

async function resyncPlugins(plugins: InstalledPlugin[]): Promise<void> {
  for (const plugin of plugins) {
    try {
      const summary = await readPluginFolder(plugin.path);
      const skillFolders = await invoke<string[]>('plugin_enable_skills', { pluginId: plugin.id, path: plugin.path });
      installedPlugins.set(
        get(installedPlugins).map((p) => (p.id === plugin.id ? { ...p, claudeOnly: summary.claudeOnly, skillFolders } : p)),
      );
    } catch (e) {
      console.warn(`[plugins] Could not share ${plugin.title}'s commands with every agent:`, e);
    }
  }
}

/** Remove a plugin's servers and skills, and its downloaded files. */
export async function uninstallPlugin(plugin: InstalledPlugin, options: { keepFiles?: boolean } = {}): Promise<void> {
  mcpServers.set(get(mcpServers).filter((s) => s.pluginId !== plugin.id && !plugin.serverIds.includes(s.id)));
  await invoke('plugin_disable_skills', { pluginId: plugin.id }).catch(() => {});
  // Files Spacron downloaded or unpacked; Rust refuses anything outside its own store.
  if (!options.keepFiles && plugin.origin.kind !== 'created' && plugin.origin.kind !== 'folder') {
    await invoke('plugin_delete_files', { path: plugin.path }).catch(() => {});
  }
  installedPlugins.set(get(installedPlugins).filter((p) => p.id !== plugin.id));
}

// ---------------------------------------------------------------------------
// Rust calls
// ---------------------------------------------------------------------------

export const fetchMarketplace = (source: string) => invoke<Marketplace>('plugin_marketplace_fetch', { source });

const marketplacePart = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function catalogMarkup(html: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

export function parseAntigravityCatalog(html: string): Marketplace {
  const plugins = new Map<string, MarketplacePlugin>();
  for (const card of catalogMarkup(html).querySelectorAll<HTMLElement>('[data-mp-card][data-plugin-id]')) {
    const { pluginId, marketplace, shelf } = card.dataset;
    if (!pluginId || !marketplacePart.test(pluginId) ||
        (marketplace !== 'antigravity-plugins-official' && marketplace !== 'antigravity-plugins-partners')) continue;
    const nativeId = `${pluginId}@${marketplace}`;
    plugins.set(nativeId, {
      name: nativeId,
      nativeId,
      title: card.querySelector('.mp-card-title')?.textContent?.trim() || pluginId,
      description: card.querySelector('.mp-card-desc')?.textContent?.trim() || '',
      category: shelf ?? null,
      homepage: null,
      iconUrl: catalogIconUrl(card.querySelector('img[data-plugin-logo]'), 'https://antigravity.google'),
      author: card.querySelector('.mp-source-badge')?.textContent?.trim() || null,
      installable: false,
    });
  }
  if (!plugins.size) throw new Error('Antigravity did not return a readable plugin catalog.');
  return { name: 'Antigravity plugins', owner: 'Google', plugins: [...plugins.values()] };
}

function catalogIconUrl(image: Element | null, base: string): string | null {
  const src = image?.getAttribute('src');
  if (!src) return null;
  try {
    const url = new URL(src, base);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export async function fetchMarketplaceListing(market: MarketplaceSource): Promise<Marketplace> {
  if (market.provider === 'antigravity') {
    const html = await invoke<string>('plugin_provider_catalog', { provider: market.provider });
    return parseAntigravityCatalog(html);
  }
  return fetchMarketplace(market.source);
}

export async function openPluginListing(url: string): Promise<void> {
  const { useLayoutStore } = await import('$lib/stores/zustand/layout');
  useLayoutStore.getState().dismissSettingsForBrowser();
  await invoke('preview_open_in_browser', { url });
}

export function nativePluginInstallCommand(market: MarketplaceSource, plugin: MarketplacePlugin, catalog: Marketplace): string | null {
  if (market.provider === 'copilot' && marketplacePart.test(plugin.name) && marketplacePart.test(catalog.name)) {
    return `copilot plugin install ${plugin.name}@${catalog.name}`;
  }
  if (market.provider === 'antigravity' && plugin.nativeId &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]*@antigravity-plugins-(official|partners)$/.test(plugin.nativeId)) {
    return `agy plugin install ${plugin.nativeId}`;
  }
  return null;
}
export const downloadMarketplacePlugin = (source: string, plugin: string) =>
  invoke<PluginSummary>('plugin_install_from_marketplace', { source, plugin });
export const unpackArchive = (path: string) => invoke<PluginSummary>('plugin_install_archive', { path });
export const readPluginFolder = (path: string) => invoke<PluginSummary>('plugin_read_folder', { path });
export interface InstalledAntigravityPlugin {
  name: string;
  path: string;
  version: string | null;
}
export const listAntigravityPlugins = () => invoke<InstalledAntigravityPlugin[]>('plugin_antigravity_installed');
export const createPluginFolder = (parent: string | null, name: string, description: string) =>
  invoke<PluginSummary>('plugin_create', { parent, name, description });

const listingIcons = new Map<string, Promise<string | null>>();
const publicIcons = new Map<string, Promise<string | null>>();

export function publicListingIcon(iconUrl?: string | null, website?: string | null): Promise<string | null> {
  if (!iconUrl && !website) return Promise.resolve(null);
  const key = JSON.stringify([iconUrl ?? null, website ?? null]);
  let hit = publicIcons.get(key);
  if (!hit) {
    hit = invoke<string | null>('plugin_public_icon', { iconUrl: iconUrl ?? null, website: website ?? null }).catch(() => null);
    publicIcons.set(key, hit);
  }
  return hit;
}
/**
 * A marketplace plugin's icon as a data URL (the webview cannot load remote
 * images): its own icon file, else its website's, else its GitHub owner's
 * avatar. Fetched once per session.
 */
export function listingIcon(source: string, plugin: string, homepage?: string | null): Promise<string | null> {
  const key = `${source}|${plugin}`;
  let hit = listingIcons.get(key);
  if (!hit) {
    hit = invoke<string | null>('plugin_listing_icon', { source, plugin, homepage: homepage ?? null }).catch(() => null);
    listingIcons.set(key, hit);
  }
  return hit;
}

/** `owner/repo` or a github.com link → a stable id for the marketplace list. */
export function marketplaceId(source: string): string {
  return source
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//, '')
    .replace(/\.git$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Whole-word topics for each group, first match wins. Cursor files nearly all
 * of its plugins under "integrations", so their tags decide instead.
 */
const TOPIC_GROUPS: [McpCatalogCategory, string[]][] = ([
  ['security', 'security identity privacy vpn passwords compliance kyc'],
  ['payments', 'payments payment finance accounting invoicing invoices bookkeeping billing banking crypto trading investing stocks shopping ecommerce commerce expenses payroll tax taxes'],
  ['sales', 'crm sales marketing advertising ads seo support leads outreach social prospecting customer customers helpdesk'],
  ['monitoring', 'analytics monitoring observability logs metrics bi'],
  ['databases', 'database databases sql spreadsheets warehouse'],
  ['design', 'design video images image media music audio 3d creative photos presentations slides animation writing'],
  ['cloud', 'cloud hosting deployment infrastructure devops domains'],
  ['developer', 'developer coding code git github testing ci api developers'],
  ['productivity', 'productivity meetings calendar scheduling email notes tasks project product automation workflow workflows forms messaging communication communications documents files transcripts microsoft hr hiring recruiting operations collaboration memory erp pdf esignature itsm'],
  ['docs', 'research documentation docs knowledge education learning search science papers news'],
] as [McpCatalogCategory, string][]).map(([group, words]) => [group, words.split(' ')]);

/**
 * A marketplace's own category, mapped onto the catalog's groups so plugins
 * from Claude's and Codex's marketplaces read the same way as the catalog.
 * Claude uses lowercase slugs ("development", "database"), Codex title case
 * ("Developer Tools"); anything unrecognised lands in "Other".
 */
export function pluginGroup(category: string | null | undefined, keywords: string[] = []): McpCatalogCategory | 'other' {
  const c = (category ?? '').toLowerCase();
  const rules: [RegExp, McpCatalogCategory][] = [
    [/secur|identity|auth|compliance/, 'security'],
    [/deploy|cloud|infra|hosting|devops/, 'cloud'],
    [/data|database|sql|storage/, 'databases'],
    [/monitor|observ|analytic|logging/, 'monitoring'],
    [/design|creativ|media|image|video|location|map/, 'design'],
    [/sales|crm|marketing|support|customer/, 'sales'],
    [/payment|commerce|finance|billing|shop/, 'payments'],
    [/learn|research|doc|search|education|math|knowledge/, 'docs'],
    [/dev|cod|test|migration|engineer|build/, 'developer'],
    [/product|automation|communication|business|collab|office|workflow/, 'productivity'],
  ];
  const topics = new Set(keywords.flatMap((k) => { const t = k.toLowerCase().trim(); return [t, ...t.split(/[\s_-]+/)]; }));
  if (topics.has('google-workspace')) return 'google';
  return rules.find(([pattern]) => pattern.test(c))?.[1]
    ?? TOPIC_GROUPS.find(([, words]) => words.some((word) => topics.has(word)))?.[0]
    ?? 'other';
}

/** The marketplace groups in display order, with "Other" last. */
export const PLUGIN_GROUPS: { id: McpCatalogCategory | 'other'; label: string }[] = [
  ...MCP_CATEGORIES.filter((g) => g.id !== 'popular'),
  { id: 'other', label: 'Other' },
];
