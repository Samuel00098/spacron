import { describe, expect, it } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import type { McpServer } from './mcp-servers';
import {
  catalogOAuthScopes,
  formatOAuthError,
  hasManualHeaders,
  isNeedsOAuthClient,
  isQuietOAuthFailure,
  markServerSignedIn,
  mcpOAuthRevision,
  notifyMcpOAuthChanged,
  reconcileEditedServerOAuth,
  supportsOAuthSignIn,
} from './mcp-oauth';

const remote = (overrides: Partial<McpServer> = {}): McpServer => ({
  id: 'mcp-1',
  name: 'Tripo',
  transport: 'http',
  url: 'https://msapi.tripo3d.ai/mcp',
  enabled: true,
  ...overrides,
});

describe('mcp-oauth helpers', () => {
  it('allows OAuth sign-in for custom remote HTTPS servers without manual headers', () => {
    expect(supportsOAuthSignIn(remote())).toBe(true);
    expect(supportsOAuthSignIn(remote({ transport: 'sse' }))).toBe(true);
    expect(supportsOAuthSignIn(remote({ headers: {} }))).toBe(true);
  });

  it('excludes stdio, plain http, manual-header servers, and open catalog servers', () => {
    expect(supportsOAuthSignIn(remote({ transport: 'stdio', url: undefined, command: 'npx' }))).toBe(false);
    expect(supportsOAuthSignIn(remote({ url: 'http://localhost:3000/mcp' }))).toBe(false);
    expect(supportsOAuthSignIn(remote({ headers: { Authorization: 'Bearer secret' } }))).toBe(false);
    expect(supportsOAuthSignIn(remote({ catalogId: 'context7', url: 'https://mcp.context7.com/mcp' }))).toBe(false);
  });

  it('always keeps OAuth support enabled when oauth is already set', () => {
    expect(supportsOAuthSignIn(remote({ oauth: true }))).toBe(true);
    expect(supportsOAuthSignIn(remote({ catalogId: 'linear', url: 'https://mcp.linear.app/mcp' }))).toBe(true);
  });

  it('detects manual headers accurately', () => {
    expect(hasManualHeaders({ headers: undefined })).toBe(false);
    expect(hasManualHeaders({ headers: { '': 'x', Authorization: '   ' } })).toBe(false);
    expect(hasManualHeaders({ headers: { Authorization: 'Bearer abc' } })).toBe(true);
  });

  it('returns catalog OAuth scopes only for catalog servers that declare ownClient scopes', () => {
    expect(catalogOAuthScopes({ catalogId: 'gmail' })).toEqual([
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
    ]);
    expect(catalogOAuthScopes({ catalogId: 'linear' })).toBeNull();
    expect(catalogOAuthScopes({})).toBeNull();
  });

  it('classifies quiet and needs_client OAuth errors and cleans messages', () => {
    expect(isQuietOAuthFailure('cancelled: sign-in was declined')).toBe(true);
    expect(isQuietOAuthFailure('Error: timeout: timed out')).toBe(true);
    expect(isQuietOAuthFailure('sign-in failed')).toBe(false);

    expect(isNeedsOAuthClient('needs_client: no dynamic registration')).toBe(true);
    expect(isNeedsOAuthClient('Error: needs_client: missing client')).toBe(true);
    expect(isNeedsOAuthClient('invalid_client')).toBe(false);

    expect(formatOAuthError(new Error('needs_client: custom message'))).toBe('custom message');
    expect(formatOAuthError('Error: could not reach server')).toBe('could not reach server');
  });

  it('marks a server signed in and drops static headers', () => {
    const list = [
      remote({ id: 'a', headers: { 'X-Old': '1' } }),
      remote({ id: 'b', name: 'Other' }),
    ];
    const next = markServerSignedIn(list, 'a');
    expect(next[0].oauth).toBe(true);
    expect(next[0].headers).toBeUndefined();
    expect(next[1].oauth).toBeUndefined();
  });

  it('bumps mcpOAuthRevision when notifyMcpOAuthChanged is called', () => {
    const before = get(mcpOAuthRevision);
    notifyMcpOAuthChanged();
    expect(get(mcpOAuthRevision)).toBe(before + 1);
  });

  describe('reconcileEditedServerOAuth', () => {
    it('probes OAuth automatically for a brand-new remote HTTPS server without headers', () => {
      const result = reconcileEditedServerOAuth(undefined, remote());
      expect(result.shouldProbeSignIn).toBe(true);
      expect(result.revokeKey).toBeNull();
      expect(result.server.oauth).toBeUndefined();
    });

    it('does not probe OAuth for a brand-new server with manual headers or stdio', () => {
      expect(reconcileEditedServerOAuth(undefined, remote({ headers: { Authorization: 'Bearer k' } })).shouldProbeSignIn).toBe(false);
      expect(reconcileEditedServerOAuth(undefined, remote({ transport: 'stdio', url: undefined, command: 'npx' })).shouldProbeSignIn).toBe(false);
    });

    it('preserves oauth when editing a signed-in server without changing URL or adding headers', () => {
      const prev = remote({ oauth: true });
      const result = reconcileEditedServerOAuth(prev, { ...prev, name: 'Tripo Studio' });
      expect(result.server.oauth).toBe(true);
      expect(result.revokeKey).toBeNull();
      expect(result.shouldProbeSignIn).toBe(false);
    });

    it('clears oauth, revokes the old grant, and probes again when a signed-in server URL changes', () => {
      const prev = remote({ oauth: true });
      const result = reconcileEditedServerOAuth(prev, { ...prev, url: 'https://new.example.com/mcp' });
      expect(result.server.oauth).toBeUndefined();
      expect(result.revokeKey).toBe('spacron-tripo');
      expect(result.shouldProbeSignIn).toBe(true);
    });

    it('clears oauth when manual headers are added or transport switches to stdio', () => {
      const prev = remote({ oauth: true });
      const withHeaders = reconcileEditedServerOAuth(prev, { ...prev, headers: { Authorization: 'Bearer token' } });
      expect(withHeaders.server.oauth).toBeUndefined();
      expect(withHeaders.shouldProbeSignIn).toBe(false);

      const asStdio = reconcileEditedServerOAuth(prev, { ...prev, transport: 'stdio', url: undefined, command: 'npx' });
      expect(asStdio.server.oauth).toBeUndefined();
      expect(asStdio.shouldProbeSignIn).toBe(false);
    });

    it('probes OAuth when manual headers are removed from an existing remote HTTPS server', () => {
      const prev = remote({ headers: { Authorization: 'Bearer old' } });
      const result = reconcileEditedServerOAuth(prev, remote({ headers: undefined }));
      expect(result.shouldProbeSignIn).toBe(true);
      expect(result.revokeKey).toBeNull();
    });
  });
});
