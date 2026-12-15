'use client';

import { useState } from 'react';
import { getAgentBrand } from '@/lib/agentBrands';

type ShowcaseTab = 'chats' | 'worktrees' | 'browser';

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

const TABS: { id: ShowcaseTab; label: string }[] = [
  { id: 'chats', label: 'Chats' },
  { id: 'worktrees', label: 'Worktrees' },
  { id: 'browser', label: 'Browser' },
];

export default function WorkspaceShowcase() {
  const [tab, setTab] = useState<ShowcaseTab>('chats');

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
            {t.label}
          </button>
        ))}
      </div>

      <div className="terminal showcase-window" role="tabpanel">
        <div className="terminal-bar showcase-bar">
          <div className="showcase-crumb">
            <img src="/icon.png" width="18" height="18" alt="" />
            <span className="showcase-pill">Spacron</span>
          </div>
          <div className="showcase-bar-right">
            <span className="showcase-status-dot" aria-hidden="true" />
            <span>Local</span>
          </div>
        </div>

        <div className="showcase-shell">
          <aside className="showcase-sidebar" aria-hidden="true">
            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Project</span>
              <div className="showcase-nav-item showcase-project">
                <span className="showcase-project-avatar">S</span>
                <strong>my-app</strong>
                <span className="showcase-status-dot" />
              </div>
              <div className="showcase-project-chats">
                <div className={`showcase-agent-mini${tab === 'chats' ? ' is-on' : ''}`}>
                  <BrandGlyph command="claude" name="Claude Code" />
                  <span>Auth fix</span>
                  <span className="mini-tag ok">Done</span>
                </div>
                <div className={`showcase-agent-mini${tab === 'worktrees' ? ' is-on' : ''}`}>
                  <BrandGlyph command="codex" name="Codex" />
                  <span>Rate limiter</span>
                  <span className="mini-tag wt">wt</span>
                </div>
                <div className={`showcase-agent-mini${tab === 'browser' ? ' is-on' : ''}`}>
                  <BrandGlyph command="agy" name="Antigravity" />
                  <span>UI preview</span>
                  <span className="mini-tag live">Live</span>
                </div>
              </div>
            </div>

            <div className="showcase-nav-group">
              <span className="showcase-nav-label">More</span>
              <div className="showcase-nav-item">Scheduled Bots</div>
              <div className="showcase-nav-item">Phone Companion</div>
            </div>
          </aside>

          <div className="showcase-stage">
            {tab === 'chats' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <BrandGlyph command="codex" name="Codex" />
                    <strong>Auth fix</strong>
                    <span className="pane-meta">/ my-app</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Review diff</span>
                  </div>
                </div>
                <div className="pane-feed">
                  <div className="msg-row user">
                    <span className="msg-role">You</span>
                    <p>Fix the login redirect loop and add a quick test.</p>
                  </div>
                  <div className="handoff-pill">
                    <BrandGlyph command="claude" name="Claude Code" />
                    <span>Claude Code</span>
                    <span className="handoff-arrow">&rarr;</span>
                    <BrandGlyph command="codex" name="Codex" />
                    <span>Switched agent</span>
                  </div>
                  <div className="msg-row assistant">
                    <span className="msg-role">Codex</span>
                    <p>Fixed the callback check in <code>auth.ts</code> and verified 11 passing tests.</p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">11 tests passed</span>
                      <span className="stat-chip">2 files changed</span>
                    </div>
                  </div>
                  <div className="pane-composer">
                    <span className="composer-placeholder">Message Codex or switch agent...</span>
                    <span className="composer-send">Send</span>
                  </div>
                </div>
              </div>
            )}

            {tab === 'worktrees' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <strong>Git Worktrees</strong>
                    <span className="pane-meta">Isolated branches</span>
                  </div>
                  <span className="action-pill">Bring in</span>
                </div>
                <div className="wt-list">
                  <div className="wt-card is-selected">
                    <div className="wt-top">
                      <BrandGlyph command="codex" name="Codex" />
                      <strong>wt/rate-limiter</strong>
                      <span className="wt-diff">+118 -14</span>
                    </div>
                    <p className="wt-desc">3 files updated · all tests passing</p>
                    <div className="wt-files">
                      <code>api/rateLimiter.ts</code>
                      <code>api/middleware.ts</code>
                    </div>
                  </div>
                  <div className="wt-card">
                    <div className="wt-top">
                      <BrandGlyph command="claude" name="Claude Code" />
                      <strong>wt/auth-fix</strong>
                      <span className="wt-diff">+42 -9</span>
                    </div>
                    <p className="wt-desc">Ready to review and merge</p>
                  </div>
                </div>
              </div>
            )}

            {tab === 'browser' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="browser-url">
                    <span className="url-lock" aria-hidden="true">●</span>
                    <span>http://localhost:3000</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Design Mode</span>
                    <span className="mode-pill">Screenshot</span>
                  </div>
                </div>
                <div className="browser-canvas">
                  <div className="browser-wire">
                    <div className="wire-nav" />
                    <div className="wire-selected">
                      <span className="wire-tag">&lt;Hero /&gt;</span>
                      <div className="wire-title">Live App Preview</div>
                      <div className="wire-line" />
                      <div className="wire-line short" />
                    </div>
                    <div className="browser-takeover-pill">
                      <span className="showcase-status-dot" aria-hidden="true" />
                      <span>Agent browsing · Take over</span>
                    </div>
                  </div>
                  <div className="browser-inspector">
                    <span className="showcase-nav-label">Built-in Chromium</span>
                    <p>Preview your app live, keep saved logins, and let agents inspect the page right inside Spacron.</p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">Live preview</span>
                      <span className="stat-chip">Take over anytime</span>
                    </div>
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
