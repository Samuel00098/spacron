import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { Group } from './McpControls';
import { PluginIcon } from './McpPlugins';
import { catalogIconFor } from '$lib/services/mcp-catalog';
import { checkRegistry, draftFor, FOUND_CATEGORIES, mcpRegistry, searchRegistry, type FoundServer } from '$lib/services/mcp-registry';
import type { McpServer } from '$lib/services/mcp-servers';

const SHOWN_PER_CATEGORY = 40;
type SearchResult = { query: string; servers: FoundServer[]; cursor: string; loadingMore?: boolean; error?: string };

/** Servers recently published to the MCP Registry, by category. */
export function McpDiscover({ onAdd, onOpenUrl }: { onAdd: (draft: McpServer) => void; onOpenUrl: (url: string) => void }) {
  const state = useStore(mcpRegistry);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [retry, setRetry] = useState(0);
  const wanted = query.trim().toLowerCase();

  useEffect(() => {
    setResult(null);
    if (!wanted) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const page = await searchRegistry(wanted);
        if (active) setResult({ query: wanted, ...page });
      } catch {
        if (active) setResult({ query: wanted, servers: [], cursor: '', error: 'Could not search the MCP Registry.' });
      }
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [wanted, retry]);

  const search = result?.query === wanted ? result : null;
  const loadMore = async () => {
    if (!search?.cursor || search.loadingMore) return;
    const pending = { ...search, loadingMore: true, error: undefined };
    setResult(pending);
    try {
      const page = await searchRegistry(wanted, search.cursor);
      setResult((current) => current === pending ? {
        query: wanted,
        servers: [...new Map([...search.servers, ...page.servers].map((server) => [server.id, server])).values()],
        cursor: page.cursor === search.cursor ? '' : page.cursor,
      } : current);
    } catch {
      setResult((current) => current === pending ? { ...search, error: 'Could not load more results.' } : current);
    }
  };

  const check = async () => {
    setBusy(true);
    setError('');
    try {
      await checkRegistry();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const recentMatches = state.servers.filter((s) => !wanted || `${s.title} ${s.id} ${s.description}`.toLowerCase().includes(wanted));
  const matching = search ? [...new Map([...recentMatches, ...search.servers].map((server) => [server.id, server])).values()] : recentMatches;

  return (
    <>
      <p className="shell-hint" style={{ marginTop: 0 }}>
        From the official MCP Registry. Anyone can publish there and Spacron has not checked these,
        so look at the website before adding one. Nothing is added until you save it.
      </p>
      <div className="agent-row">
        <div className="agent-meta">
          <div className="agent-name-row"><span className="agent-name">Check every day</span></div>
          <small className="shell-hint">
            {state.checkedAt ? `Last checked ${new Date(state.checkedAt).toLocaleString()}` : 'Not checked yet'}
          </small>
        </div>
        <button type="button" className="settings-secondary" disabled={busy} onClick={() => void check()}>
          {busy ? 'Checking…' : 'Check now'}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={state.daily}
          aria-label="Check the MCP Registry every day"
          className={`settings-toggle${state.daily ? ' active' : ''}`}
          onClick={() => mcpRegistry.update((s) => ({ ...s, daily: !s.daily }))}
        >
          <span />
        </button>
      </div>
      {error && <p className="shell-hint" role="alert">{error}</p>}
      <input
        type="search"
        className="mcp-found-search"
        placeholder="Search the MCP Registry"
        aria-label="Search the MCP Registry"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {wanted && !search && <small className="shell-hint" role="status">Searching the MCP Registry…</small>}
      {search?.error && (
        <div role="alert">
          <small className="shell-hint">{search.error}</small>{' '}
          {!search.cursor && <button type="button" className="settings-secondary" onClick={() => setRetry((n) => n + 1)}>Retry</button>}
        </div>
      )}
      {FOUND_CATEGORIES.map(([id, label]) => {
        const servers = matching.filter((s) => s.category === id);
        if (!servers.length) return null;
        return (
          <Group key={`${wanted ? 'search' : 'recent'}-${id}`} title={label} summary={`${servers.length}`} startOpen={!!wanted}>
            {(wanted ? servers : servers.slice(0, SHOWN_PER_CATEGORY)).map((server) => (
              <div className="agent-row" key={server.id}>
                <PluginIcon
                  title={server.title}
                  icon={server.iconUrl ? null : catalogIconFor(server.title, server.website)}
                  iconUrl={server.iconUrl}
                  homepage={server.website ?? (server.connect.transport === 'stdio' ? null : server.connect.url)}
                  small
                />
                <div className="agent-meta">
                  <div className="agent-name-row">
                    <span className="agent-name">{server.title}</span>
                    <span className="mcp-catalog-badge">{server.connect.transport === 'stdio' ? 'Runs on this PC' : 'Hosted'}</span>
                  </div>
                  <small className="shell-hint">{server.description}</small>
                  <small className="shell-hint">
                    {server.id}{server.needs.length ? ` · needs ${server.needs.join(', ')}` : ''}
                  </small>
                </div>
                {server.website && (
                  <button type="button" className="settings-secondary" onClick={() => onOpenUrl(server.website!)}>Website</button>
                )}
                <button type="button" className="settings-secondary" onClick={() => onAdd(draftFor(server))}>Add…</button>
              </div>
            ))}
            {!wanted && servers.length > SHOWN_PER_CATEGORY && (
              <small className="shell-hint">Showing the newest {SHOWN_PER_CATEGORY}. Search to find others.</small>
            )}
          </Group>
        );
      })}
      {search && !search.error && matching.length === 0 && !search.cursor && <small className="shell-hint" role="status">No matching MCP servers.</small>}
      {search?.cursor && (
        <button type="button" className="settings-secondary" disabled={search.loadingMore} onClick={() => void loadMore()}>
          {search.loadingMore ? 'Loading…' : 'Load more results'}
        </button>
      )}
    </>
  );
}
