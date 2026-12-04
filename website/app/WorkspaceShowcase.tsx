'use client';

import { useState } from 'react';
import { getAgentBrand } from '@/lib/agentBrands';

type ShowcaseTab = 'fleet' | 'worktrees' | 'browser' | 'bots';

function BrandGlyph({ command, name }: { command: string; name: string }) {
  const brand = getAgentBrand(command, name);
  return (
    <span
      className="agent-icon"
      style={{ color: brand.color === 'mono' ? 'var(--text)' : brand.color }}
      aria-hidden="true"
    >
      {brand.mark}
    </span>
  );
}

const TABS: { id: ShowcaseTab; label: string; hint: string }[] = [
  { id: 'fleet', label: 'Chat & Fleet', hint: 'Ctrl+Shift+J' },
  { id: 'worktrees', label: 'Worktrees & Review', hint: 'Ctrl+Shift+G' },
  { id: 'browser', label: 'Chromium Browser', hint: 'Ctrl+Shift+V' },
  { id: 'bots', label: 'Bots & Schedules', hint: 'Always on' },
];

export default function WorkspaceShowcase() {
  const [tab, setTab] = useState<ShowcaseTab>('fleet');

  return (
    <div className="showcase-wrap" data-reveal="scale" style={{ ['--reveal-delay' as string]: '.65s' }}>
      <div className="showcase-tabs" role="tablist" aria-label="Spacron workspace views">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`showcase-tab${tab === t.id ? ' is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            <span>{t.label}</span>
            <span className="showcase-tab-kbd">{t.hint}</span>
          </button>
        ))}
      </div>

      <div className="terminal showcase-window" role="tabpanel">
        <div className="terminal-bar showcase-bar">
          <div className="showcase-dots" aria-hidden="true">
            <span className="terminal-dot" />
            <span className="terminal-dot" />
            <span className="terminal-dot" />
          </div>
          <div className="showcase-crumb">
            <span className="showcase-pill">spacron-web</span>
            <span className="showcase-sep">/</span>
            <span className="showcase-branch">main</span>
          </div>
          <div className="showcase-bar-right">
            <span className="showcase-status-dot" aria-hidden="true" />
            <span>Rust daemon · local</span>
          </div>
        </div>

        <div className="showcase-shell">
          <aside className="showcase-sidebar" aria-hidden="true">
            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Workspace</span>
              <div className={`showcase-nav-item${tab === 'fleet' ? ' is-on' : ''}`}>Agents &amp; Chat</div>
              <div className={`showcase-nav-item${tab === 'worktrees' ? ' is-on' : ''}`}>Sessions &amp; Diffs</div>
              <div className={`showcase-nav-item${tab === 'browser' ? ' is-on' : ''}`}>Browser · Preview</div>
              <div className="showcase-nav-item">Editor · Source Control</div>
            </div>
            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Outside projects</span>
              <div className="showcase-nav-item">Standalone Chats</div>
              <div className={`showcase-nav-item${tab === 'bots' ? ' is-on' : ''}`}>Bots (4 active)</div>
            </div>
            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Active fleet</span>
              <div className="showcase-agent-mini">
                <BrandGlyph command="claude" name="Claude Code" />
                <span>Claude Code</span>
                <span className="mini-tag ok">Done</span>
              </div>
              <div className="showcase-agent-mini">
                <BrandGlyph command="codex" name="Codex" />
                <span>Codex</span>
                <span className="mini-tag live">Live</span>
              </div>
              <div className="showcase-agent-mini">
                <BrandGlyph command="agy" name="Antigravity" />
                <span>Antigravity</span>
                <span className="mini-tag">Idle</span>
              </div>
            </div>
          </aside>

          <div className="showcase-stage">
            {tab === 'fleet' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <BrandGlyph command="claude" name="Claude Code" />
                    <strong>Claude Code</strong>
                    <span className="pane-meta">Opus · High reasoning</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Chat</span>
                    <span className="mode-pill">Terminal</span>
                    <span className="mode-pill">RC on</span>
                  </div>
                </div>
                <div className="pane-feed">
                  <div className="msg-row user">
                    <span className="msg-role">You</span>
                    <p>Add Stripe webhook verification and meter API usage per team. Keep the diff focused on billing.</p>
                  </div>
                  <div className="msg-row assistant">
                    <span className="msg-role">Claude Code · 3 tools · 14.2k tokens</span>
                    <p>
                      Implemented HMAC signature verification in <code>billing/webhooks.ts</code> and added atomic
                      usage counters in <code>lib/usage.ts</code>. Ran <code>vitest</code>: 42 passing, 0 failed.
                    </p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">42 tests passed</span>
                      <span className="stat-chip">6 files · +284 -31</span>
                      <span className="stat-chip">Auto-compact at 120k</span>
                    </div>
                  </div>
                  <div className="pane-composer">
                    <span className="composer-placeholder">Queue a follow-up, attach a screenshot, or press Ctrl+Shift+M to dictate...</span>
                    <span className="composer-send">Queue follow-up</span>
                  </div>
                </div>
              </div>
            )}

            {tab === 'worktrees' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <strong>Sessions · Worktree Review</strong>
                    <span className="pane-meta">Isolated checkouts</span>
                  </div>
                  <span className="action-pill">Bring in to main</span>
                </div>
                <div className="wt-list">
                  <div className="wt-card is-selected">
                    <div className="wt-top">
                      <BrandGlyph command="claude" name="Claude Code" />
                      <strong>wt/stripe-webhooks</strong>
                      <span className="wt-diff">+284 -31</span>
                    </div>
                    <p className="wt-desc">Isolated Git worktree · 6 files changed · typecheck &amp; tests clean</p>
                    <div className="wt-files">
                      <code>billing/webhooks.ts</code>
                      <code>lib/usage.ts</code>
                      <code>billing/webhooks.test.ts</code>
                    </div>
                  </div>
                  <div className="wt-card">
                    <div className="wt-top">
                      <BrandGlyph command="codex" name="Codex" />
                      <strong>wt/rate-limiter</strong>
                      <span className="wt-diff">+118 -14</span>
                    </div>
                    <p className="wt-desc">Isolated Git worktree · running integration suite in background</p>
                  </div>
                  <div className="wt-card">
                    <div className="wt-top">
                      <BrandGlyph command="cursor-agent" name="Cursor" />
                      <strong>main · docs/api.md</strong>
                      <span className="wt-diff">+62 -8</span>
                    </div>
                    <p className="wt-desc">Main repo checkout · disjoint file charter · ready for review</p>
                  </div>
                </div>
              </div>
            )}

            {tab === 'browser' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="browser-url">
                    <span className="url-lock" aria-hidden="true">●</span>
                    <span>http://localhost:3000/pricing</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Design Mode</span>
                    <span className="mode-pill">Desktop</span>
                    <span className="mode-pill">Mobile</span>
                  </div>
                </div>
                <div className="browser-canvas">
                  <div className="browser-wire">
                    <div className="wire-nav" />
                    <div className="wire-selected">
                      <span className="wire-tag">&lt;PricingCard /&gt; · 480 × 512</span>
                      <div className="wire-title">Spacron · Personal · $49</div>
                      <div className="wire-line" />
                      <div className="wire-line short" />
                    </div>
                  </div>
                  <div className="browser-inspector">
                    <span className="showcase-nav-label">Captured context</span>
                    <p>Element styles, DOM node, and screenshot packaged for your active agent.</p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">Persistent logins</span>
                      <span className="stat-chip">In-place translate</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'bots' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <strong>Bots &amp; Schedules</strong>
                    <span className="pane-meta">Dedicated browser &amp; connectors</span>
                  </div>
                  <span className="action-pill">+ Bot Builder</span>
                </div>
                <div className="bot-grid">
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>PR Review Digest</strong>
                      <span className="mini-tag ok">Weekdays 09:00</span>
                    </div>
                    <p>GitHub connector · summarizes open reviews, failing checks, and blockers.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Inbox Triage</strong>
                      <span className="mini-tag">Weekdays 07:30</span>
                    </div>
                    <p>Gmail connector · groups urgent threads and drafts replies without sending.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Sentry Error Watch</strong>
                      <span className="mini-tag live">Daily 09:00</span>
                    </div>
                    <p>Sentry connector · ranks new regressions by affected users and traces causes.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Competitor Watch</strong>
                      <span className="mini-tag">Bot Browser</span>
                    </div>
                    <p>Browses tracked URLs in its own partition and logs pricing or feature diffs.</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
