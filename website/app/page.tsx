import Link from 'next/link';
import { getChangelogContent, parseChangelog } from '@/lib/changelog';
import { getAgentBrand } from '@/lib/agentBrands';
import WorkspaceShowcase from './WorkspaceShowcase';

/**
 * Hero headline split into words so CSS can cascade them in one by one.
 * `{word}` renders as a highlighted chip; trailing punctuation stays outside.
 */
function heroWords(line: string) {
  return line.split(' ').map((tok) => {
    const chip = tok.match(/^\{(.+)\}([^}]*)$/);
    return chip ? { w: chip[1], tail: chip[2] } : tok;
  });
}

type HeroToken = ReturnType<typeof heroWords>[number];

function HeroToken({ tok, i, wi }: { tok: HeroToken; i: number; wi: number }) {
  const style = { ['--wi' as string]: wi };
  return (
    <>
      {i > 0 && ' '}
      {typeof tok === 'object' ? (
        <>
          <span className="hero-chip" style={style}>{tok.w}</span>
          {tok.tail && <span className="hero-word" style={style}>{tok.tail}</span>}
        </>
      ) : (
        <span className="hero-word" style={style}>{tok}</span>
      )}
    </>
  );
}

const HERO_LINES = [
  { words: heroWords('One {workspace}.'), muted: false },
  { words: heroWords('Every coding {agent}.'), muted: false },
  { words: heroWords('Built to {ship} locally.'), muted: true },
];

const HERO_LINE_OFFSETS = HERO_LINES.map((_, i) =>
  HERO_LINES.slice(0, i).reduce((n, line) => n + line.words.length, 0),
);

const agentCards = [
  { name: 'Claude Code', cmd: 'claude' },
  { name: 'Codex', cmd: 'codex' },
  { name: 'Antigravity', cmd: 'agy' },
  { name: 'Cursor', cmd: 'cursor-agent' },
  { name: 'OpenCode', cmd: 'opencode' },
  { name: 'Gemini', cmd: 'gemini' },
  { name: 'GitHub Copilot', cmd: 'copilot' },
  { name: 'Grok', cmd: 'grok' },
  { name: 'Pi AI Agent', cmd: 'pi' },
  { name: 'DeepSeek', cmd: 'dsh' },
  { name: 'Cline', cmd: 'cline' },
  { name: 'Aider', cmd: 'aider' },
  { name: 'Qwen Code', cmd: 'qwen' },
  { name: 'Factory Droid', cmd: 'droid' },
  { name: 'Goose', cmd: 'goose' },
  { name: 'Amp', cmd: 'amp' },
  { name: 'Kimi', cmd: 'kimi' },
  { name: 'Hermes Agent', cmd: 'hermes' },
  { name: 'Cody', cmd: 'cody' },
  { name: 'Devin', cmd: 'devin' },
  { name: 'Mistral Vibe', cmd: 'vibe' },
];

const heroFloaters = [
  { cmd: 'claude', name: 'Claude Code', x: 3, y: 16, size: 58, delay: 0 },
  { cmd: 'codex', name: 'Codex', x: 91, y: 12, size: 52, delay: -2.5 },
  { cmd: 'cursor-agent', name: 'Cursor', x: 10, y: 54, size: 46, delay: -5 },
  { cmd: 'agy', name: 'Antigravity', x: 85, y: 48, size: 56, delay: -1.2 },
  { cmd: 'gemini', name: 'Gemini', x: 15, y: 0, size: 42, delay: -7.3 },
  { cmd: 'copilot', name: 'GitHub Copilot', x: 2, y: 80, size: 44, delay: -3.8 },
  { cmd: 'opencode', name: 'OpenCode', x: 93, y: 76, size: 46, delay: -6.1 },
];

function AgentIcon({ command, name, className = '' }: { command: string; name: string; className?: string }) {
  const brand = getAgentBrand(command, name);
  return (
    <span
      className={`agent-icon${className ? ` ${className}` : ''}`}
      style={{ color: brand.color === 'mono' ? 'var(--text)' : brand.color }}
      aria-hidden="true"
    >
      {brand.mark}
    </span>
  );
}

const agentNotes = [
  { cls: 'live', text: '35+ CLI & ACP presets, including MiniMax Code & custom agents' },
  { cls: '', text: 'Your subscriptions, your accounts, zero markup' },
  { cls: 'live', text: 'Mid-chat agent switching & automatic quota failover' },
  { cls: '', text: 'Manual-first · works cleanly with zero AI' },
];

const fleetRows = [
  { mark: '●', branch: 'wt/stripe-billing', who: 'Claude Code', command: 'claude', state: '✓ 42 tests passing · Bring in', pending: false },
  { mark: '◆', branch: 'wt/rate-limiter', who: 'Codex', command: 'codex', state: '✓ turn diff ready · Review', pending: false },
  { mark: '◆', branch: 'main · docs/api.md', who: 'Cursor', command: 'cursor-agent', state: '● reviewing diff', pending: true },
  { mark: '◆', branch: 'main · web/pricing', who: 'Antigravity', command: 'agy', state: '✓ screenshot verified', pending: false },
];

const mcpRows = [
  { name: 'MCP Registry, OAuth & Per-Agent Controls', detail: 'Discover servers, sign in with OAuth from Settings, and toggle globally or per project across supported CLIs.' },
  { name: 'ACP Auto-Discovery & Permissions', detail: 'Detects ACP chat agents like MiniMax Code and custom CLIs automatically, reading live permission modes straight from each session.' },
  { name: 'Plugin Marketplaces, Shared Skills & Token Doctor', detail: 'Share skills across agents, spot expensive runs, and keep long sessions lean with Token Saver and auto-compact.' },
  { name: 'Remote Control From Your Phone', detail: 'Pick up active Claude Code and Codex chats from their mobile apps with live RC indicators.' },
];

const deckCards = [
  {
    tag: 'Shell',
    name: 'Right-Sidebar PTY Terminals',
    body: 'Multi-tab xterm.js shells backed by the local Rust daemon (Ctrl+`), plus one-key terminal agents (Ctrl+Shift+A) with WebGL rendering.',
  },
  {
    tag: 'Code & Docs',
    name: 'CodeMirror 6 & Markdown Artifacts',
    body: 'Right-sidebar editor (Ctrl+E) with 15+ languages, LSP diagnostics, Vim mode, plus flush Markdown artifact views with inline comments you send straight to agents.',
  },
  {
    tag: 'Git & Planning',
    name: 'Source Control, Diffs & Tasks',
    body: 'Inspect turn diffs in the right sidebar (Ctrl+Shift+R), stage, commit, and push (Alt+Shift+G), alongside a Tasks board wired to GitHub and Linear.',
  },
  {
    tag: 'Speech',
    name: 'Voice, Dictation & Read Aloud',
    body: 'Press Ctrl+Shift+M for offline Whisper or Parakeet dictation with personal spelling corrections, resumable Gemini Live voice, or local TTS.',
  },
  {
    tag: 'Media',
    name: 'Library & Media Generations',
    body: 'Generate images, videos, and bot voice-overs with your configured providers and browse or edit assets in the Library (Alt+Shift+I).',
  },
  {
    tag: 'APIs',
    name: 'HTTP Client',
    body: 'Craft and send HTTP requests (Ctrl+Shift+H), inspect headers and payloads, and keep project request flows next to your backend code.',
  },
  {
    tag: 'Data',
    name: 'SQLite Database Explorer',
    body: 'Browse tables, inspect schemas, and run SQL queries directly in the right sidebar (Ctrl+Shift+D) without reaching for another desktop app.',
  },
  {
    tag: 'Infra',
    name: 'Docker Containers',
    body: 'Start, stop, inspect logs, and manage Docker Compose services (Ctrl+Shift+C) without leaving the window.',
  },
  {
    tag: 'Devices',
    name: 'Mobile & 3D Device Viewer',
    body: 'Stream and drive Android devices, emulators, or a macOS iOS Simulator (Alt+Shift+M) with tap, swipe, and keyboard input.',
  },
  {
    tag: 'Canvas & Utils',
    name: 'Sketch, Toolbox & Env Manager',
    body: 'Whiteboard on an Excalidraw canvas (Alt+Shift+S), decode JWTs, format JSON (Ctrl+Shift+X), and manage .env files safely (Ctrl+Shift+E).',
  },
  {
    tag: 'Servers',
    name: 'Remote Workspaces',
    body: 'Deploy spacron-server to your own VPS and attach remote files, terminals, bots, and agents with state preserved across reconnects.',
  },
  {
    tag: 'Shell UX',
    name: 'Tabbed Sidebar, Themes & Glass',
    body: 'Tabbed right sidebar for all dev tools, Narrow/Wide/Full chat widths, adaptive light and dark themes, and custom wallpapers with glass contrast.',
  },
];

const architecturePillars = [
  {
    title: 'Electron shell + local Rust daemon',
    body: 'Chromium powers a real in-app browser and crisp React 19 UI, while a local Rust daemon handles PTY terminals, Git worktrees, file watching, MCP, and offline speech models.',
  },
  {
    title: 'Local-first & keychain-backed',
    body: 'Your code, transcripts, and encrypted browser logins stay on your machine. Provider keys live in your OS keychain, never proxied through a Spacron cloud.',
  },
  {
    title: 'Manual-first by design',
    body: 'Every action has a manual path. Risky operations ask for approval, Inbox tracks completions without hijacking focus, and the IDE runs smoothly with zero AI configured.',
  },
];

const GENERIC_CHANGELOG_HEADINGS = /^(added|changed|fixed|removed|deprecated|security)$/i;

export default async function HomePage() {
  const allEntries = parseChangelog(await getChangelogContent());
  const latestVersion = allEntries[0]?.version ?? '5.2';
  const entries = allEntries.slice(0, 3);
  const insights = entries.map((entry) => {
    const bullets = [...entry.body.matchAll(/^\s*[-*]\s+(.{20,160})/gm)]
      .map((m) => m[1].replace(/\*\*/g, '').replace(/`/g, '').replace(/\s+/g, ' ').trim());
    const firstParagraph = entry.body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 25 && !l.startsWith('#') && !l.startsWith('-') && !l.startsWith('*'));
    const firstHeading = entry.body.match(/^###\s+(.+)$/m)?.[1]?.trim();
    const heading = firstHeading && !GENERIC_CHANGELOG_HEADINGS.test(firstHeading) ? firstHeading : undefined;
    const rawTitle = heading ?? bullets[0] ?? `Spacron v${entry.version}`;
    const cleanTitle = rawTitle.replace(/\s*[\u2014\u2013]\s*/g, ': ');
    const rawExcerpt = firstParagraph ?? (heading ? bullets[0] ?? '' : bullets[1] ?? '');
    const cleanExcerpt = rawExcerpt.replace(/\s*[\u2014\u2013]\s*/g, ': ');
    return { version: entry.version, date: entry.date, title: cleanTitle, excerpt: cleanExcerpt };
  });

  return (
    <>
      <div className="hero-glow" aria-hidden="true" />

      <section className="hero">
        <div className="hero-floaters" aria-hidden="true">
          {heroFloaters.map((f) => (
            <span
              className="hero-floater"
              key={f.cmd}
              style={{
                left: `${f.x}%`,
                top: `${f.y}%`,
                ['--size' as string]: `${f.size}px`,
                ['--float-delay' as string]: `${f.delay}s`,
              }}
            >
              <AgentIcon command={f.cmd} name={f.name} />
            </span>
          ))}
        </div>

        <span className="hero-badge" data-reveal="scale">
          <span className="hero-badge-dot" aria-hidden="true" />
          v{latestVersion} · Local-first desktop workspace
        </span>

        <h1 className="hero-title" aria-label="One workspace. Every coding agent. Built to ship locally.">
          {HERO_LINES.map((line, li) => (
            <span className={`hero-line${line.muted ? ' muted' : ''}`} key={li}>
              {line.words.map((tok, i) => (
                <HeroToken key={i} tok={tok} i={i} wi={HERO_LINE_OFFSETS[li] + i} />
              ))}
            </span>
          ))}
        </h1>

        <p className="hero-lead" data-reveal style={{ ['--reveal-delay' as string]: '.45s' }}>
          Spacron puts multi-agent project chats, standalone chats, isolated Git worktrees, a tabbed CodeMirror editor
          and terminal sidebar, a real Chromium browser, scheduled bots, and 35+ coding CLIs in one fast desktop
          window. Bring the subscriptions you already pay for, switch agents mid-chat with full context handover, and
          stay in complete control.
        </p>

        <div className="hero-actions" data-reveal style={{ ['--reveal-delay' as string]: '.55s' }}>
          <Link href="/download" className="btn btn-primary">Download Spacron</Link>
          <a href="#features" className="btn btn-ghost">Explore the workspace</a>
        </div>

        <p className="hero-os" data-reveal style={{ ['--reveal-delay' as string]: '.62s' }}>
          Windows (x64 &amp; ARM64) <span className="sep">&middot;</span> macOS (Apple Silicon) <span className="sep">&middot;</span> Linux (x64 &amp; ARM64)
        </p>

        <WorkspaceShowcase />
      </section>

      <section className="section" id="agents">
        <p className="section-eyebrow" data-reveal>Your coding CLIs</p>
        <h2 className="section-title" data-reveal>Drive Every Agent You Already Use</h2>
        <p className="section-lead" data-reveal>
          No resold API keys, no artificial token limits, no vendor lock-in. Sign in with your own provider accounts,
          mix agents freely in the same repo, and let automatic failover hand off work before a quota runs dry.
        </p>

        <div className="marquee" data-reveal>
          <div className="marquee-track">
            {[...agentCards, ...agentCards].map((a, i) => (
              <div className="agents-card" key={`${a.name}-${i}`} aria-hidden={i >= agentCards.length}>
                <AgentIcon command={a.cmd} name={a.name} />
                <span className="agents-name">{a.name}</span>
                <span className="agents-cmd">{a.cmd}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="agents-notes">
          {agentNotes.map((n) => (
            <div className={`chip ${n.cls}`.trim()} key={n.text} data-reveal="scale">
              <span className="dot" />
              <span>{n.text}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="features">
        <p className="section-eyebrow" data-reveal>How Spacron works</p>
        <h2 className="section-title" data-reveal>Built for Real Engineering Workflows</h2>
        <p className="section-lead" data-reveal>
          Not a thin wrapper around a single prompt box. Every surface is built to coordinate parallel agents, verify
          results visually, and hand the keyboard right back to you.
        </p>

        <div className="feature-row" id="chat-and-terminal">
          <div className="feature-copy" data-reveal="left">
            <span className="feature-kicker">01 · Multi-agent project chats</span>
            <h3>Project Chats Right Under Every Repo</h3>
            <p>
              Open a project and land straight on its top chat, or press <code>Ctrl+Shift+N</code> to spin up another.
              Chats sit flat under each project with agent brand marks, auto-titles, live status, unread dots, clickable
              archived-chat menus, unified cross-project search (<code>Ctrl+Shift+K</code>), and <code>/side</code>{' '}
              side chats. Switch between Claude Code, Codex, Antigravity, Cursor, OpenCode, Pi, and more mid-thread with
              automatic handover briefs, choose Narrow, Wide, or Full chat width, review inline HTML visuals, or launch
              a terminal agent (<code>Ctrl+Shift+A</code>) and toggle Terminal and Chat with <code>Ctrl+Shift+J</code>.
            </p>
          </div>
          <div className="dark-panel" aria-hidden="true" data-reveal="right">
            <div className="chat-msg you">
              <span className="role">You · Project Chat · Ctrl+Shift+N for New Chat</span>
              Audit the checkout route for race conditions and render a diagram of the lock flow.
            </div>
            <div className="chat-msg bot">
              <span className="role">Claude Code &rarr; Codex · Context handed over · High reasoning</span>
              Found two concurrent write paths in <code>checkout.ts</code>, rendered the lock flow inline above, and
              passed 18 regression tests. Open the right sidebar to inspect every file diff.
            </div>
          </div>
        </div>

        <div className="feature-row flip" id="bots">
          <div className="feature-copy" data-reveal="right">
            <span className="feature-kicker">02 · Beyond the open repo</span>
            <h3>Standalone Chats &amp; Always-On Bots</h3>
            <p>
              Press <code>Alt+Shift+C</code> for a <strong>Standalone Chat</strong> outside any repository, complete
              with a resizable <strong>Files</strong> side pane, dedicated <strong>Standalone Browser</strong>,
              Markdown artifact comments, gated Computer Use, and one-click <strong>Move to project</strong> when an
              idea becomes a codebase. Or toggle <strong>Bots</strong> (<code>Alt+Shift+B</code>) to schedule recurring
              work from 40+ templates or the Bot Builder: give each bot a <code>SOUL.md</code> for its identity and
              boundaries, plus its own browser, Files pane, connectors, inline visuals, voice-overs, and media tools.
            </p>
          </div>
          <div className="dark-panel panel-list" aria-hidden="true" data-reveal="left">
            <div className="spec-row">
              <strong>Standalone Chats · Files &amp; Browser Panes</strong>
              <span>Work in a scratch folder with side-by-side Files and Browser panes, then move into any open project.</span>
            </div>
            <div className="spec-row">
              <strong>Bot SOUL.md &amp; 40+ Templates</strong>
              <span>Define a bot&apos;s voice, principles, and guardrails alongside PR digests, Gmail triage, and Sentry watch.</span>
            </div>
            <div className="spec-row">
              <strong>Connectors, Visuals &amp; Computer Use</strong>
              <span>Wire Gmail, Calendar, GitHub, Linear, Sentry, Stripe, PostHog, Canva, inline HTML visuals, or gated screen control.</span>
            </div>
          </div>
        </div>

        <div className="feature-row" id="worktrees">
          <div className="feature-copy" data-reveal="left">
            <span className="feature-kicker">03 · Isolation, diffs &amp; failover</span>
            <h3>Worktree Chats, Turn Diff Review &amp; Sessions</h3>
            <p>
              Run project chats directly on main or in isolated Git worktrees marked with a branch badge in the sidebar.
              Click any turn&apos;s change summary to open <strong>Turn Diff Review</strong> in the right sidebar (
              <code>Ctrl+Shift+R</code>), resume earlier session history cleanly in structured chats, and stage verified
              branches from <strong>Sessions</strong> (<code>Ctrl+Shift+G</code>) with <strong>Bring in</strong>. When
              a quota window runs low, configurable <strong>Agent Failover</strong> hands unfinished work to your chosen
              successor in the current checkout, main, or an isolated worktree.
            </p>
          </div>
          <div className="dark-panel" aria-hidden="true" data-reveal="right">
            {fleetRows.map((row, i) => (
              <div className={`fleet-row${row.pending ? ' is-pending' : ''}`} style={{ ['--ri' as string]: i }} key={row.branch}>
                <span className="mark">{row.mark}</span>
                <span className="branch">{row.branch}</span>
                <span className="who">
                  &middot; <AgentIcon command={row.command} name={row.who} />{row.who}
                </span>
                <span className={`state${row.pending ? ' pending' : ''}`}>{row.state}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="feature-row flip" id="browser">
          <div className="feature-copy" data-reveal="right">
            <span className="feature-kicker">04 · Embedded Chromium</span>
            <h3>A Real Browser With Human-Like Agent Control</h3>
            <p>
              Spacron embeds real Chromium tabs with persistent keychain-encrypted logins, isolated per-site partitions,
              and safe-by-default site permissions (camera, mic, location, and notifications denied automatically, with
              one-click <strong>Open in system browser</strong>). Watch agents glide the cursor, click, and type at a
              natural pace across project, standalone, and bot browsers, click <strong>Take over</strong> anytime, copy
              PNG <strong>Preview screenshots</strong>, translate pages in place, or inspect DOM nodes in{' '}
              <strong>Design Mode</strong>.
            </p>
          </div>
          <div className="dark-panel panel-list" aria-hidden="true" data-reveal="left">
            <div className="spec-row">
              <strong>Human-Like Browsing &amp; Take Over</strong>
              <span>Natural gliding cursor, clicks, and typing in the sidebar or background with a centered Take over pill.</span>
            </div>
            <div className="spec-row">
              <strong>Design Mode &amp; Preview Screenshots</strong>
              <span>Select any DOM element to package styles and markup for your agent, or snap a PNG with one click.</span>
            </div>
            <div className="spec-row">
              <strong>Encrypted Logins &amp; Safer Defaults</strong>
              <span>Keychain-backed sessions, default-deny risky permissions, in-place translation, and system browser handoff.</span>
            </div>
          </div>
        </div>

        <div className="feature-row" id="control">
          <div className="feature-copy" data-reveal="left">
            <span className="feature-kicker">05 · Tools, skills &amp; cost control</span>
            <h3>MCP, Shared Skills, Token Doctor &amp; Mobile RC</h3>
            <p>
              Manage your entire agent stack from one place. Browse the live MCP Registry and toggle servers per agent
              or per project, install plugins and shared skills once for every supported CLI, track spend and diagnose
              expensive runs with <strong>Token Doctor</strong>, and keep long sessions lean with{' '}
              <strong>Token Saver</strong> and configurable auto-compact limits.
            </p>
          </div>
          <div className="dark-panel panel-list" aria-hidden="true" data-reveal="right">
            {mcpRows.map((item) => (
              <div className="spec-row" key={item.name}>
                <strong>{item.name}</strong>
                <span>{item.detail}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section" id="deck">
        <p className="section-eyebrow" data-reveal>The complete deck</p>
        <h2 className="section-title" data-reveal>Everything Else Under the Same Roof</h2>
        <p className="section-lead" data-reveal>
          Keep your hands on the keyboard and your tools in one window. Open any surface in the tabbed right sidebar (
          <code>Ctrl+Shift+B</code>), return cleanly from stage tools like Tasks, Sketch, and Library, or jump anywhere
          via the Command Palette (<code>Ctrl+Shift+P</code>).
        </p>

        <div className="deck-grid">
          {deckCards.map((card) => (
            <div className="feature-card" key={card.name} data-reveal="scale">
              <span className="card-tag">{card.tag}</span>
              <h3>{card.name}</h3>
              <p>{card.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="architecture">
        <p className="section-eyebrow" data-reveal>Architecture &amp; ethos</p>
        <h2 className="section-title" data-reveal>Fast Native Core. Zero Cloud Dependency.</h2>
        <div className="pillars-grid">
          {architecturePillars.map((pillar) => (
            <div className="pillar-card" key={pillar.title} data-reveal="scale">
              <h3>{pillar.title}</h3>
              <p>{pillar.body}</p>
            </div>
          ))}
        </div>
      </section>

      {insights.length > 0 && (
        <section className="section" id="insights">
          <div className="section-header-row">
            <div>
              <p className="section-eyebrow" data-reveal>Latest releases</p>
              <h2 className="section-title" data-reveal>Fresh From the Changelog</h2>
            </div>
            <Link href="/changelog" className="btn btn-ghost section-more" data-reveal>
              Read full changelog →
            </Link>
          </div>
          <div className="insight-grid">
            {insights.map((insight) => (
              <Link href={`/changelog#v${insight.version}`} className="insight-card" key={insight.version} data-reveal="scale">
                <span className="insight-date">v{insight.version} &middot; {insight.date}</span>
                <h3>{insight.title}</h3>
                <p>{insight.excerpt}</p>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="final-cta">
        <h2 data-reveal="scale">One window for your code,<br />your browser, and your agents.</h2>
        <p data-reveal>Download Spacron, connect the coding CLIs you already use, and ship faster on your own machine.</p>
        <div className="hero-actions" data-reveal>
          <Link href="/download" className="btn btn-primary">Download Spacron</Link>
          <Link href="/changelog" className="btn btn-ghost">See what&apos;s new in v{latestVersion}</Link>
        </div>
      </section>
    </>
  );
}
