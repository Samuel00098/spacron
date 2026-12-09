/**
 * Shared helpers for signing in to remote MCP servers (OAuth 2.1) across both
 * the Catalog and Settings > MCP > Your servers.
 */
import { writable } from '$lib/stores/storeCompat';
import { MCP_CATALOG } from './mcp-catalog';
import { serverKey, type McpServer } from './mcp-servers';

/** Bumped after any OAuth sign-in or sign-out so every MCP pane refreshes status. */
export const mcpOAuthRevision = writable(0);

export function notifyMcpOAuthChanged(): void {
  mcpOAuthRevision.update((n) => n + 1);
}

/** True when the server carries at least one non-empty static request header. */
export function hasManualHeaders(server: Pick<McpServer, 'headers'>): boolean {
  if (!server.headers) return false;
  return Object.entries(server.headers).some(([key, value]) => key.trim().length > 0 && value.trim().length > 0);
}

/**
 * Whether a server row in Settings > MCP > Your servers can use Spacron's
 * browser OAuth sign-in flow.
 *
 * Any remote `https://` server without manual static headers qualifies (except
 * catalog entries explicitly marked `auth: 'none'`, like Context7/Exa).
 */
export function supportsOAuthSignIn(server: McpServer): boolean {
  if (server.transport === 'stdio') return false;
  const url = server.url?.trim() ?? '';
  if (!url.startsWith('https://')) return false;
  if (server.oauth) return true;
  if (hasManualHeaders(server)) return false;
  if (server.catalogId) {
    const entry = MCP_CATALOG.find((item) => item.id === server.catalogId);
    if (entry?.auth === 'none') return false;
  }
  return true;
}

/** Catalog-specified OAuth scopes for a server row, when it came from a catalog entry with ownClient. */
export function catalogOAuthScopes(server: Pick<McpServer, 'catalogId'>): string[] | null {
  if (!server.catalogId) return null;
  const entry = MCP_CATALOG.find((item) => item.id === server.catalogId);
  return entry?.ownClient?.scopes ?? null;
}

/** Errors that are the user's own doing (cancel/timeout) and need no alarm. */
export function isQuietOAuthFailure(message: string): boolean {
  return /^(Error:\s*)?(cancelled|timeout):/.test(message);
}

/** Sign-in found no dynamic registration and no saved own OAuth client. */
export function isNeedsOAuthClient(message: string): boolean {
  return /^(Error:\s*)?needs_client:/.test(message);
}

/** Clean a Rust/Tauri invoke error for display in the UI. */
export function formatOAuthError(error: unknown): string {
  return String(error instanceof Error ? error.message : error)
    .replace(/^Error:\s*/, '')
    .replace(/^needs_client:\s*/, '');
}

/** Mark an installed server row as signed in through Spacron's OAuth proxy. */
export function markServerSignedIn(servers: McpServer[], serverId: string): McpServer[] {
  return servers.map((server) =>
    server.id === serverId ? { ...server, oauth: true, headers: undefined } : server,
  );
}

export interface ReconcileServerOAuthResult {
  server: McpServer;
  /** Old grant key to sign out when a signed-in server's URL was changed. */
  revokeKey: string | null;
  /** True when Spacron should probe `mcp_oauth_needs_sign_in` after saving. */
  shouldProbeSignIn: boolean;
}

/**
 * Reconcile a server's `oauth` flag when adding or editing it in Your servers:
 *
 * - Switching to stdio or adding manual static headers clears `oauth` so
 *   Spacron's proxy does not silently override the user's headers.
 * - Changing a signed-in server's URL clears `oauth` and schedules signing out
 *   the old grant (whose stored `resource` still points at the previous URL).
 * - Brand-new remote HTTPS servers without headers (or ones whose URL changed
 *   or whose manual headers were just removed) should probe OAuth automatically.
 */
export function reconcileEditedServerOAuth(
  previous: McpServer | undefined,
  candidate: McpServer,
): ReconcileServerOAuthResult {
  const manualHeaders = candidate.transport !== 'stdio' && hasManualHeaders(candidate);
  const nextUrl = candidate.transport === 'stdio' ? '' : (candidate.url?.trim() ?? '');
  const prevUrl = previous && previous.transport !== 'stdio' ? (previous.url?.trim() ?? '') : '';
  const urlChanged = !!previous && prevUrl !== nextUrl;
  const headersRemoved = !!previous && hasManualHeaders(previous) && !manualHeaders;

  let oauth = candidate.oauth;
  let revokeKey: string | null = null;

  if (candidate.transport === 'stdio' || manualHeaders) {
    oauth = undefined;
  } else if (urlChanged) {
    oauth = undefined;
    if (previous?.oauth) {
      revokeKey = serverKey(previous);
    }
  }

  const server: McpServer = {
    ...candidate,
    headers: manualHeaders ? candidate.headers : undefined,
    oauth: oauth || undefined,
  };

  const shouldProbeSignIn =
    supportsOAuthSignIn(server)
    && !server.oauth
    && (!previous || urlChanged || headersRemoved);

  return { server, revokeKey, shouldProbeSignIn };
}
