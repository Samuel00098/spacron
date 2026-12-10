'use client';

import { useState } from 'react';
import { getAgentBrand } from '@/lib/agentBrands';

type ShowcaseTab = 'project-chats' | 'standalone' | 'worktrees' | 'browser' | 'bots';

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
  { id: 'project-chats', label: 'Project Chats', hint: 'Ctrl+Shift+N' },
  { id: 'standalone', label: 'Standalone', hint: 'Alt+Shift+C' },
  { id: 'worktrees', label: 'Worktrees & Diffs', hint: 'Ctrl+Shift+R' },
  { id: 'browser', label: 'Chromium', hint: 'Ctrl+Shift+V' },
  { id: 'bots', label: 'Bots & SOUL.md', hint: 'Alt+Shift+B' },
];

export default function WorkspaceShowcase() {
  const [tab, setTab] = useState<ShowcaseTab>('project-chats');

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
          <div className="showcase-crumb">
            <img src="/icon.png" width="18" height="18" alt="" />
            <span className="showcase-pill">Spacron</span>
          </div>
          <div className="showcase-bar-right">
            <span className="showcase-status-dot" aria-hidden="true" />
            <span>Rust daemon · local</span>
          </div>
        </div>

        <div className="showcase-shell">
          <aside className="showcase-sidebar" aria-hidden="true">
            <div className="showcase-search">
              <span>Search projects &amp; chats</span>
              <span className="showcase-search-kbd">Ctrl+Shift+K</span>
            </div>

            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Standalone Chats</span>
              <div className={`showcase-nav-item${tab === 'standalone' ? ' is-on' : ''}`}>Launch notes &amp; spec</div>
              <div className="showcase-nav-item">Pricing copy audit</div>
            </div>

            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Bots</span>
              <div className={`showcase-nav-item${tab === 'bots' ? ' is-on' : ''}`}>PR Review Digest</div>
              <div className="showcase-nav-item">Sentry Error Watch</div>
            </div>

            <div className="showcase-nav-group">
              <span className="showcase-nav-label">Projects</span>
              <div className="showcase-nav-item showcase-project">
                <span className="showcase-project-avatar">S</span>
                <strong>Sample project</strong>
                <span className="showcase-archive-badge">2</span>
                <span className="showcase-status-dot" />
              </div>
              <div className="showcase-project-chats">
                <div className={`showcase-agent-mini${tab === 'project-chats' ? ' is-on' : ''}`}>
                  <BrandGlyph command="claude" name="Claude Code" />
                  <span>Project search</span>
                  <span className="mini-tag ok">Done</span>
                </div>
                <div className={`showcase-agent-mini${tab === 'worktrees' ? ' is-on' : ''}`}>
                  <BrandGlyph command="codex" name="Codex" />
                  <span>Rate limiter</span>
                  <span className="mini-tag wt">wt</span>
                </div>
                <div className={`showcase-agent-mini${tab === 'browser' ? ' is-on' : ''}`}>
                  <BrandGlyph command="agy" name="Antigravity" />
                  <span>Checkout polish</span>
                  <span className="mini-tag live">Live</span>
                </div>
              </div>
            </div>
          </aside>

          <div className="showcase-stage">
            {tab === 'project-chats' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <BrandGlyph command="codex" name="Codex" />
                    <strong>Project search</strong>
                    <span className="pane-meta">/ Sample project</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Wide</span>
                    <span className="mode-pill">Review diff</span>
                    <span className="mode-pill">/side</span>
                  </div>
                </div>
                <div className="pane-feed">
                  <div className="msg-row user">
                    <span className="msg-role">You</span>
                    <p>Add search across all open project chats and show an archive badge when chats are archived.</p>
                  </div>
                  <div className="handoff-pill">
                    <BrandGlyph command="claude" name="Claude Code" />
                    <span>Claude Code</span>
                    <span className="handoff-arrow">&rarr;</span>
                    <BrandGlyph command="codex" name="Codex" />
                    <span>Codex · Context handed over</span>
                  </div>
                  <div className="msg-row assistant">
                    <span className="msg-role">Codex · High reasoning · 4 tools · 16.4k tokens</span>
                    <p>
                      Wired unified search into the top sidebar bar, added the clickable archive menu on project rows,
                      and verified 11 tests. Click the diff summary to review each file in the right sidebar.
                    </p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">11 tests passed</span>
                      <span className="stat-chip">4 files · +96 -18 · Open turn diff</span>
                    </div>
                  </div>
                  <div className="pane-composer">
                    <span className="composer-placeholder">Message Codex or switch agent mid-chat...</span>
                    <span className="composer-send">Queue follow-up</span>
                  </div>
                </div>
              </div>
            )}

            {tab === 'standalone' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <BrandGlyph command="claude" name="Claude Code" />
                    <strong>Launch notes &amp; spec</strong>
                    <span className="pane-meta">Standalone · scratch workspace</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Files</span>
                    <span className="mode-pill">Browser</span>
                    <span className="action-pill">Move to project</span>
                  </div>
                </div>
                <div className="standalone-split">
                  <div className="standalone-chat-col">
                    <div className="msg-row user">
                      <span className="msg-role">You</span>
                      <p>Draft the v5.3 release brief and outline the migration checklist in Markdown.</p>
                    </div>
                    <div className="msg-row assistant">
                      <span className="msg-role">Claude Code · 2 files written</span>
                      <p>
                        Created <code>release-brief.md</code> and <code>checklist.md</code>. Add inline comments on any
                        section in the Files pane and send them back as a prompt.
                      </p>
                    </div>
                  </div>
                  <div className="standalone-files-col">
                    <span className="showcase-nav-label">Files side pane</span>
                    <div className="file-tree-item is-active">release-brief.md</div>
                    <div className="file-tree-item">checklist.md</div>
                    <div className="artifact-comment-box">
                      <span className="artifact-comment-tag">Artifact comment · L14</span>
                      <p>&ldquo;Tighten the worktree section and mention auto-continue after limits.&rdquo;</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'worktrees' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="pane-title">
                    <strong>Turn Diff Review &amp; Worktrees</strong>
                    <span className="pane-meta">Right sidebar · Sessions</span>
                  </div>
                  <span className="action-pill">Bring in to main</span>
                </div>
                <div className="wt-list">
                  <div className="wt-card is-selected">
                    <div className="wt-top">
                      <BrandGlyph command="codex" name="Codex" />
                      <strong>wt/rate-limiter</strong>
                      <span className="wt-diff">+118 -14</span>
                    </div>
                    <p className="wt-desc">Worktree project chat · turn diff open in right sidebar · 3 files verified</p>
                    <div className="wt-files">
                      <code>api/rateLimiter.ts</code>
                      <code>api/middleware.ts</code>
                      <code>api/rateLimiter.test.ts</code>
                    </div>
                  </div>
                  <div className="wt-card">
                    <div className="wt-top">
                      <BrandGlyph command="claude" name="Claude Code" />
                      <strong>wt/project-search</strong>
                      <span className="wt-diff">+96 -18</span>
                    </div>
                    <p className="wt-desc">Isolated Git worktree · typecheck &amp; tests clean · ready to bring in</p>
                  </div>
                  <div className="wt-card">
                    <div className="wt-top">
                      <BrandGlyph command="cursor-agent" name="Cursor" />
                      <strong>Quota failover · 4% headroom</strong>
                      <span className="wt-diff">Auto-handoff</span>
                    </div>
                    <p className="wt-desc">Continues in current checkout, main, or isolated worktree before limits hit</p>
                  </div>
                </div>
              </div>
            )}

            {tab === 'browser' && (
              <div className="showcase-pane">
                <div className="pane-head">
                  <div className="browser-url">
                    <span className="url-lock" aria-hidden="true">●</span>
                    <span>http://localhost:3000/download</span>
                  </div>
                  <div className="pane-badges">
                    <span className="mode-pill is-on">Design Mode</span>
                    <span className="mode-pill">PNG Snapshot</span>
                    <span className="mode-pill">Open external</span>
                  </div>
                </div>
                <div className="browser-canvas">
                  <div className="browser-wire">
                    <div className="wire-nav" />
                    <div className="wire-selected">
                      <span className="wire-tag">&lt;DownloadCard /&gt; · 480 × 512</span>
                      <div className="wire-title">Download Spacron</div>
                      <div className="wire-line" />
                      <div className="wire-line short" />
                    </div>
                    <div className="browser-takeover-pill">
                      <span className="showcase-status-dot" aria-hidden="true" />
                      <span>Agent browsing · Take over</span>
                    </div>
                  </div>
                  <div className="browser-inspector">
                    <span className="showcase-nav-label">Human-like control</span>
                    <p>Gliding cursor, natural clicks &amp; typing, Design Mode context capture, and safe permission defaults.</p>
                    <div className="msg-chips">
                      <span className="stat-chip ok">Encrypted logins</span>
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
                    <span className="pane-meta">SOUL.md · Bot Browser · Files side pane</span>
                  </div>
                  <span className="action-pill">+ Bot Builder</span>
                </div>
                <div className="bot-grid">
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>PR Review Digest</strong>
                      <span className="mini-tag ok">SOUL.md · 09:00</span>
                    </div>
                    <p>GitHub connector · summarizes open reviews, tool counts, failing checks, and blockers.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Inbox Triage</strong>
                      <span className="mini-tag">Weekdays 07:30</span>
                    </div>
                    <p>Gmail connector · groups urgent threads, drafts replies, and renders inline HTML briefs.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Sentry Error Watch</strong>
                      <span className="mini-tag live">Daily 09:00</span>
                    </div>
                    <p>Sentry connector · ranks new regressions by affected users and opens reports in Files.</p>
                  </div>
                  <div className="bot-item">
                    <div className="bot-item-head">
                      <strong>Competitor Watch</strong>
                      <span className="mini-tag">Bot Browser</span>
                    </div>
                    <p>Browses tracked URLs in its own partition with human-like control and logs diffs.</p>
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
