# MCP sign-in (OAuth) and the agent proxy (2026-10-12)

Catalog "Sign-in" servers, plugin servers, and custom remote HTTPS servers in
Settings > MCP > Your servers are signed in once from Settings > MCP
(`commands/mcp_oauth.rs`); agents and the chat then reach them through
`/proxy/<key>` on Spacron's MCP server, which adds a fresh token.
`services/mcp-oauth.ts` (`mcpOAuthRevision`) keeps Catalog and Your servers
sign-in badges in sync; changing a signed-in server's URL clears `oauth` and
revokes the old grant so `/proxy/<key>` never forwards to a stale URL.
`resolve_scopes` appends `offline_access` when the authorization server
advertises it and protected-resource metadata omits it (needed for Ory Hydra
servers such as Tripo Studio to issue refresh tokens).

Invariants that span files:

- **One key everywhere.** The grant file name, the proxy path segment and the
  config key are all `serverKey(server)` (`spacron-<name>`). Renaming a signed-in
  server orphans its grant; the row then shows "Not signed in".
- **The proxy target comes from the grant, never the request.** The grant stores
  the URL the user signed in to; `/proxy/<key>` forwards only there.
- **403, not 401, when not signed in.** A 401 makes Claude Code/Codex start their
  own OAuth discovery against 127.0.0.1, which has nothing to offer.
- Tokens are never written into agent configs: they expire in ~1h and a running
  agent would keep a dead one. That is the whole reason for the proxy.

Verified live 2026-10-12: all 20 sign-in catalog servers answer 401 with RFC 9728
metadata and offer dynamic registration; Linear accepted a registration with a
`127.0.0.1` loopback redirect and served its authorize page. A full browser
sign-in and a proxied tool call have NOT been run end to end yet — suspect the
proxy's header forwarding first if one fails.

## Own OAuth clients (Google, 2026-10-13)

Google's authorization server has no dynamic registration, so the Google
Workspace catalog entries carry `ownClient`. The contract spans
`mcp_oauth.rs` and `McpCatalog.tsx`:

- No registration endpoint and no saved client → the sign-in fails with the
  `needs_client:` prefix; the UI answers by asking for a client ID/secret and
  calling sign-in again with them.
- A pasted client is saved per authorization-endpoint host
  (`mcp-oauth/clients/<host>.json`) only after a successful token exchange,
  so every later Google server signs in without asking and a typo is never
  kept.
- `accounts.google.com` gets `access_type=offline&prompt=consent`, or Google
  issues no refresh token and the grant dies after an hour.
- The user's client must be type **Desktop app**: Google's guide says Web
  application, but a Web client cannot use the random loopback port.

NOT verified end to end: no real Google client was available. Endpoints,
metadata and the missing registration endpoint were probed live; whether
Google accepts the RFC 8707 `resource` parameter was not (it rejects the
dummy client first). Suspect that first if a real sign-in fails.

Related: [[mcp-server-list]].
