/**
 * New servers from the official MCP Registry
 * (https://registry.modelcontextprotocol.io), checked once a day.
 *
 * Anyone can publish there, so an entry is only ever a suggestion: nothing is
 * installed or enabled until the user reviews it in the add-server form.
 */
import { invoke } from '@tauri-apps/api/core';
import { writable, get } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';
import type { McpServer } from '$lib/services/mcp-servers';

const ENDPOINT = 'https://registry.modelcontextprotocol.io/v0.1/servers';
const STORAGE_KEY = 'spacron_mcp_registry';
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const FIRST_LOOKBACK_MS = 3 * CHECK_EVERY_MS;
const MAX_PAGES = 30;
const MAX_KEPT = 600;

export interface FoundServer {
  /** The registry's reverse-DNS name, unique per server. */
  id: string;
  title: string;
  description: string;
  category: string;
  website: string | null;
  iconUrl?: string;
  published: string;
  /** Header or environment variable names the author says it needs. */
  needs: string[];
  connect:
    | { transport: 'http' | 'sse'; url: string }
    | { transport: 'stdio'; command: string; args: string[] };
}

export const FOUND_CATEGORIES: [string, string, RegExp | null][] = [
  ['security', 'Security & identity', /\b(security|vulnerab\w*|auth(entication|orization)?|identity|secrets?|compliance|fraud|encrypt\w*)\b/i],
  ['payments', 'Payments & commerce', /\b(payments?|invoic\w*|billing|checkout|shop(ping)?|commerce|marketplace|orders?|bank\w*|crypto|trading|finance|financial|stocks?)\b/i],
  ['databases', 'Databases & data', /\b(database|sql|postgres\w*|mysql|mongo\w*|redis|warehouse|dataset|data)\b/i],
  ['monitoring', 'Monitoring & analytics', /\b(monitor\w*|analytics|observability|logs?|metrics|alerts?|incidents?|seo)\b/i],
  ['cloud', 'Cloud & deploy', /\b(cloud|deploy\w*|kubernetes|docker|aws|azure|hosting|serverless|infrastructure|dns)\b/i],
  ['developer', 'Developer tools', /\b(code|coding|developers?|github|gitlab|git|ide|debug\w*|testing|ci|api|sdk|repository|compiler)\b/i],
  ['design', 'Design & content', /\b(design|images?|video|audio|music|3d|figma|content|slides?|photos?)\b/i],
  ['sales', 'Sales & support', /\b(crm|sales|leads?|customers?|support|tickets?|marketing|outreach)\b/i],
  ['productivity', 'Productivity', /\b(calendar|email|tasks?|notes?|projects?|meetings?|workflows?|documents?|slack|notion|schedul\w*)\b/i],
  ['docs', 'Search & docs', /\b(search|docs|documentation|research|knowledge|news|wiki|reference)\b/i],
  ['other', 'Other', null],
];

export function categorise(text: string): string {
  return FOUND_CATEGORIES.find(([, , pattern]) => pattern?.test(text))?.[0] ?? 'other';
}

type Json = Record<string, unknown>;
const rec = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(rec) : []);
const text = (value: unknown, max = 240): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Strict, because these end up as arguments to `npx` and `uvx`. */
const PACKAGE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const VERSION = /^[\w.+-]+$/;
const ARGUMENT = /^[\w.:@/=-]+$/;

/** Fixed arguments only; `null` when it needs a value we would have to guess. */
function packageArgs(value: unknown): string[] | null {
  const out: string[] = [];
  for (const argument of list(value)) {
    const fixed = text(argument.value, 120);
    if (!fixed) {
      if (argument.isRequired === true) return null;
      continue;
    }
    if (!ARGUMENT.test(fixed)) return null;
    if (argument.type === 'named') {
      const name = text(argument.name, 60);
      if (!ARGUMENT.test(name)) return null;
      out.push(name);
    }
    out.push(fixed);
  }
  return out;
}

function connection(server: Json): { connect: FoundServer['connect']; needs: string[] } | null {
  const needed = (entries: unknown) => list(entries).filter((e) => e.isRequired === true).map((e) => text(e.name, 60)).filter(Boolean);
  for (const remote of list(server.remotes)) {
    const url = text(remote.url, 400);
    // Plain https with nothing left to fill in.
    if (!/^https:\/\/[^\s{}]+$/.test(url)) continue;
    return { connect: { transport: remote.type === 'sse' ? 'sse' : 'http', url }, needs: needed(remote.headers) };
  }
  for (const pkg of list(server.packages)) {
    const name = text(pkg.identifier, 200);
    const version = text(pkg.version, 60);
    const args = packageArgs(pkg.packageArguments);
    if (rec(pkg.transport).type !== 'stdio' || !PACKAGE.test(name) || !VERSION.test(version) || !args) continue;
    if (list(pkg.runtimeArguments).some((argument) => argument.isRequired === true)) continue;
    const needs = needed(pkg.environmentVariables);
    if (pkg.registryType === 'npm') return { connect: { transport: 'stdio', command: 'npx', args: ['-y', `${name}@${version}`, ...args] }, needs };
    if (pkg.registryType === 'pypi') return { connect: { transport: 'stdio', command: 'uvx', args: [`${name}==${version}`, ...args] }, needs };
  }
  return null;
}

/** One registry entry, or `null` when it is withdrawn or cannot be set up here. */
export function foundServer(entry: unknown): FoundServer | null {
  const server = rec(rec(entry).server);
  const meta = rec(rec(rec(entry)._meta)['io.modelcontextprotocol.registry/official']);
  const id = text(server.name, 200);
  const how = connection(server);
  if (!id || !how || (meta.status && meta.status !== 'active')) return null;
  const title = text(server.title, 80) || id.split('/').pop()!;
  const description = text(server.description);
  const website = text(server.websiteUrl, 300) || text(rec(server.repository).url, 300);
  const iconUrl = list(server.icons)
    .map((icon) => text(icon.src, 2048))
    .find((src) => /^https:\/\/[^\s]+$/.test(src));
  return {
    id,
    title,
    description,
    category: categorise(`${title} ${description}`),
    website: /^https:\/\//.test(website) ? website : null,
    iconUrl,
    published: text(meta.publishedAt, 40),
    needs: how.needs,
    connect: how.connect,
  };
}

/** The add-server form, pre-filled. Not saved until the user says so. */
export function draftFor(found: FoundServer): McpServer {
  const base = { id: `mcp-${Date.now().toString(36)}`, name: found.title, enabled: true };
  const blank = Object.fromEntries(found.needs.map((name) => [name, '']));
  return found.connect.transport === 'stdio'
    ? { ...base, transport: 'stdio', command: found.connect.command, args: found.connect.args, env: blank }
    : { ...base, transport: found.connect.transport, url: found.connect.url, headers: blank };
}

export function mergeFound(kept: FoundServer[], fresh: FoundServer[]): FoundServer[] {
  const byId = new Map([...kept, ...fresh].map((server) => [server.id, server]));
  return [...byId.values()].sort((a, b) => b.published.localeCompare(a.published)).slice(0, MAX_KEPT);
}

export interface RegistryState {
  daily: boolean;
  checkedAt: number;
  servers: FoundServer[];
}

export const mcpRegistry = writable<RegistryState>({
  ...{ daily: true, checkedAt: 0, servers: [] },
  ...loadJson<Partial<RegistryState>>(STORAGE_KEY, {}),
});
mcpRegistry.subscribe((state) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
});

let running: Promise<void> | null = null;

async function registryPage(params: URLSearchParams): Promise<{ servers: FoundServer[]; cursor: string }> {
  const response = await invoke<{ ok: boolean; status: number; body: string }>('http_send_request', {
    method: 'GET', url: `${ENDPOINT}?${params}`, headers: { 'User-Agent': 'spacron' }, body: null,
  });
  if (!response.ok) throw new Error(`The MCP Registry answered ${response.status}`);
  const body = rec(JSON.parse(response.body));
  return {
    servers: list(body.servers).map(foundServer).filter((server): server is FoundServer => server !== null),
    cursor: text(rec(body.metadata).nextCursor, 400),
  };
}

export function searchRegistry(query: string, cursor = '') {
  const params = new URLSearchParams({ limit: '40', version: 'latest', search: query.trim() });
  if (cursor) params.set('cursor', cursor);
  return registryPage(params);
}

/** Ask the registry for everything changed since the last check. */
export function checkRegistry(now = Date.now()): Promise<void> {
  running ??= (async () => {
    const since = new Date(get(mcpRegistry).checkedAt || now - FIRST_LOOKBACK_MS).toISOString();
    const fresh: FoundServer[] = [];
    let cursor = '';
    for (let page = 0; page < MAX_PAGES; page += 1) {
      // Nothing about the user goes out: only the date of the last check.
      const params = new URLSearchParams({ limit: '100', version: 'latest', updated_since: since });
      if (cursor) params.set('cursor', cursor);
      const results = await registryPage(params);
      fresh.push(...results.servers);
      cursor = results.cursor;
      if (!cursor) break;
    }
    mcpRegistry.update((state) => ({ ...state, checkedAt: now, servers: mergeFound(state.servers, fresh) }));
  })().finally(() => { running = null; });
  return running;
}

export function isCheckDue(state: RegistryState, now = Date.now()): boolean {
  return state.daily && now - state.checkedAt >= CHECK_EVERY_MS;
}

let watching = false;

/** Check when due, while the app is open. A failed check is retried next hour. */
export function startRegistryWatch(): void {
  if (watching) return;
  watching = true;
  const tick = () => {
    if (isCheckDue(get(mcpRegistry))) void checkRegistry().catch((e) => console.warn('[mcp] Registry check failed:', e));
  };
  // After start-up has settled.
  setTimeout(tick, 30_000);
  setInterval(tick, 60 * 60 * 1000);
}
