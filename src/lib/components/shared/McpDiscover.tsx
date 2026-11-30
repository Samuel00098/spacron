import { useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { Group } from './McpControls';
import { PluginIcon } from './McpPlugins';
import { catalogIconFor } from '$lib/services/mcp-catalog';
import { checkRegistry, draftFor, FOUND_CATEGORIES, mcpRegistry } from '$lib/services/mcp-registry';
import type { McpServer } from '$lib/services/mcp-servers';

const SHOWN_PER_CATEGORY = 40;

/** Servers recently published to the MCP Registry, by category. */
export function McpDiscover({ onAdd, onOpenUrl }: { onAdd: (draft: McpServer) => void; onOpenUrl: (url: string) => void }) {
  const state = useStore(mcpRegistry);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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

  const wanted = query.trim().toLowerCase();
  const matching = state.servers.filter((s) => !wanted || `${s.title} ${s.id} ${s.description}`.toLowerCase().includes(wanted));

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
      {state.servers.length > 0 && (
        <input
          type="search"
          className="mcp-found-search"
          placeholder={`Search ${state.servers.length} servers`}
          aria-label="Search new servers"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {FOUND_CATEGORIES.map(([id, label]) => {
        const servers = matching.filter((s) => s.category === id);
        if (!servers.length) return null;
        return (
          <Group key={id} title={label} summary={`${servers.length}`}>
            {servers.slice(0, SHOWN_PER_CATEGORY).map((server) => (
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
            {servers.length > SHOWN_PER_CATEGORY && (
              <small className="shell-hint">Showing the newest {SHOWN_PER_CATEGORY}. Search to find others.</small>
            )}
          </Group>
        );
      })}
      {state.servers.length > 0 && matching.length === 0 && <small className="shell-hint">Nothing matches.</small>}
    </>
  );
}
