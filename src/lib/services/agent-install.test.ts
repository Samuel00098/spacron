import { describe, expect, it } from 'vitest';
import { installDocsFor } from './agent-install';
import { browserSearchEngine } from '$lib/stores/settings';
import { get } from '$lib/stores/storeCompat';

describe('installDocsFor', () => {
  it('returns the CLI\'s own documentation when one is known', () => {
    const claude = installDocsFor('claude', 'Claude Code');
    expect(claude.known).toBe(true);
    expect(claude.url).toContain('docs.claude.com');
  });

  it('falls back to a search rather than guessing a URL', () => {
    // The roster carries CLIs whose docs URL has never been verified. Inventing
    // one would send someone to a parked domain and call it the install page.
    const unknown = installDocsFor('totally-made-up', 'Totally Made Up');
    expect(unknown.known).toBe(false);
    expect(unknown.url).toContain('Totally%20Made%20Up');
  });

  it('uses the configured browser search engine for missing install docs', () => {
    const previous = get(browserSearchEngine);
    try {
      browserSearchEngine.set('bing');
      expect(installDocsFor('unknown', 'Unknown').url).toBe(
        'https://www.bing.com/search?q=Unknown%20coding%20CLI%20install'
      );
    } finally {
      browserSearchEngine.set(previous);
    }
  });

  it('matches the command case-insensitively', () => {
    expect(installDocsFor('Claude', 'Claude Code').url).toBe(
      installDocsFor('claude', 'Claude Code').url
    );
  });

  it('only ever hands back an https URL', () => {
    // These land in a webview; a `javascript:` or `file:` entry slipped into
    // the map would be a navigation the user didn't ask for.
    for (const command of ['claude', 'codex', 'gemini', 'aider', 'nope']) {
      expect(installDocsFor(command, command).url.startsWith('https://')).toBe(true);
    }
  });
});
