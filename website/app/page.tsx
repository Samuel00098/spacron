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
  { cls: 'live', text: '35+ CLI presets, plus your own custom agents' },
  { cls: '', text: 'Your subscriptions, your accounts, zero markup' },
  { cls: 'live', text: 'Multi-account sign-in & automatic failover' },
  { cls: '', text: 'Manual-first · works cleanly with zero AI' },
];

const fleetRows = [
  { mark: '●', branch: 'wt/stripe-billing', who: 'Claude Code', command: 'claude', state: '✓ 42 tests passing · Bring in', pending: false },
  { mark: '◆', branch: 'wt/usage-limits', who: 'Codex', command: 'codex', state: '✓ typecheck clean', pending: false },
  { mark: '◆', branch: 'main · docs/api.md', who: 'Cursor', command: 'cursor-agent', state: '● reviewing diff', pending: true },
  { mark: '◆', branch: 'main · web/pricing', who: 'Antigravity', command: 'agy', state: '✓ screenshot verified', pending: false },
];

const mcpRows = [
  { name: 'MCP Registry & Per-Agent Controls', detail: 'Discover servers, toggle globally or per project across Claude, Codex, Antigravity, Copilot, Cursor, and Grok.' },
  { name: 'Plugin Marketplaces & Shared Skills', detail: 'Install marketplace plugins or import a local skill folder once and share it across supported agents.' },
  { name: 'Token Saver, Token Doctor & Auto-Compact', detail: 'Spot expensive sessions, tighten instructions, and summarize long chats automatically before context bloats.' },
  { name: 'Remote Control From Your Phone', detail: 'Pick up active Claude Code and Codex chats from their mobile apps with live RC indicators.' },
];

const deckCards = [
  {
    tag: 'Shell',
    name: 'PTY Terminal Grid',
    body: 'Multi-pane xterm.js terminals backed by the local Rust daemon with WebGL/Canvas rendering and drag-to-resize layouts.',
  },
  {
    tag: 'Code',
    name: 'CodeMirror 6 Editor',
    body: 'Syntax modes for 15+ languages, LSP diagnostics, Vim keybindings, multi-cursor editing, and optional ghost-text completions.',
  },
  {
    tag: 'Git & Planning',
    name: 'Source Control & Tasks',
    body: 'Inspect diffs, stage, commit, amend, and push alongside a project task board wired to GitHub and Linear issues and PRs.',
  },
  {
    tag: 'Speech',
    name: 'Voice, Dictation & Read Aloud',
    body: 'Press Ctrl+Shift+M for local offline Whisper or Parakeet dictation, use realtime voice, or listen with Edge, Kokoro, and local TTS.',
  },
  {
    tag: 'Media',
    name: 'Image & Video Generations',
    body: 'Generate images, videos, and bot voice-overs with your configured providers and preview or edit assets right inside your workspace.',
  },
  {
    tag: 'APIs',
    name: 'HTTP Client',
    body: 'Craft and send HTTP requests, inspect headers and payloads, and keep project request flows next to your backend code.',
  },
  {
    tag: 'Data',
    name: 'SQLite Database Explorer',
    body: 'Browse tables, inspect schemas, and run SQL queries directly inside your workspace without reaching for another desktop app.',
  },
  {
    tag: 'Infra',
    name: 'Docker Containers',
    body: 'Start, stop, inspect logs, and manage Docker Compose services without leaving the window.',
  },
  {
    tag: 'Devices',
    name: 'Mobile & 3D Device Viewer',
    body: 'Stream and drive Android devices, emulators, or a macOS iOS Simulator with tap, swipe, and keyboard input.',
  },
  {
    tag: 'Canvas & Utils',
    name: 'Sketch, Toolbox & Env Manager',
    body: 'Whiteboard architecture on an Excalidraw canvas, decode JWTs, test regexes, format JSON, and manage .env files safely.',
  },
  {
    tag: 'Servers',
    name: 'Remote Workspaces',
    body: 'Deploy spacron-server to your own VPS and attach remote files, terminals, and agents with state preserved across reconnects.',
  },
  {
    tag: 'Shell UX',
    name: 'Themes, Glass & Workspace Dock',
    body: 'Split or focus layouts, a dock for minimized panels, adaptive light and dark themes, and custom wallpapers with tunable glass contrast.',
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

const licensePoints = [
  { term: 'Perpetual license', note: 'Pay once, use forever. No subscription, no per-seat tax, no token upcharge.' },
  { term: 'Per-user key', note: 'One license covers every computer where you are the primary user across Windows, macOS, and Linux.' },
  { term: '12 months of updates', note: 'Every release for a full year is included; optional renewal keeps you on the newest builds.' },
  { term: 'Local-first ownership', note: 'Runs directly on your machine with the coding agent subscriptions and API keys you already own.' },
];

const GENERIC_CHANGELOG_HEADINGS = /^(added|changed|fixed|removed|deprecated|security)$/i;

const checkoutUrl = process.env.SPACRON_CHECKOUT_URL || '/download';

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
          Spacron brings your terminal, CodeMirror editor, Git worktrees, real Chromium browser, scheduled bots, and 35+
          coding CLIs into one fast desktop window. Bring the accounts you already pay for, switch between structured
          chat and raw terminal anytime, and stay in complete control.
        </p>

        <div className="hero-actions" data-reveal style={{ ['--reveal-delay' as string]: '.55s' }}>
          <a href={checkoutUrl} className="btn btn-primary">Buy Spacron · $49</a>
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
            <span className="feature-kicker">01 · Dual-mode agent panes</span>
            <h3>Structured Chat or Raw Terminal, One Toggle Away</h3>
            <p>
              Launch Claude Code, Codex, Antigravity, Cursor, OpenCode, Pi, and more in a clean structured chat with
              model and reasoning-effort pickers, image attachments, mid-turn message queueing, background task cards,
              and inline rendered HTML previews. Need the raw CLI? Press <code>Ctrl+Shift+J</code> to switch directly to
              the PTY terminal on the exact same conversation.
            </p>
          </div>
          <div className="dark-panel" aria-hidden="true" data-reveal="right">
            <div className="chat-msg you">
              <span className="role">You · Structured Chat · Ctrl+Shift+J for Terminal</span>
              Audit the checkout route for race conditions and show me a diagram of the lock flow.
            </div>
            <div className="chat-msg bot">
              <span className="role">Codex · High reasoning · Background checks active</span>
              Found two concurrent write paths in <code>checkout.ts</code>. Rendered the lock sequence above, patched
              both handlers, and queued 18 regression tests.
            </div>
          </div>
        </div>

        <div className="feature-row flip" id="worktrees">
          <div className="feature-copy" data-reveal="right">
            <span className="feature-kicker">02 · Isolation &amp; review</span>
            <h3>Main Repo Together, or Isolated Git Worktrees</h3>
            <p>
              Run agents directly in your main checkout with explicit disjoint file charters so you see every change
              live, or spawn each agent in its own isolated Git worktree and branch. Inspect every agent&apos;s diff in
              Sessions, bounce weak work back with feedback, and click <strong>Bring in</strong> to stage verified
              changes cleanly into your main branch.
            </p>
          </div>
          <div className="dark-panel" aria-hidden="true" data-reveal="left">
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

        <div className="feature-row" id="browser">
          <div className="feature-copy" data-reveal="left">
            <span className="feature-kicker">03 · Embedded Chromium</span>
            <h3>A Real Browser Inside Your Workspace</h3>
            <p>
              Spacron embeds real Chromium tabs with persistent keychain-encrypted logins and isolated per-site storage.
              Test responsive viewports, turn on <strong>Design Mode</strong> to click any element and package its
              context into a prompt, translate pages in place, or let project agents browse right in the sidebar or
              silently in the background.
            </p>
          </div>
          <div className="dark-panel panel-list" aria-hidden="true" data-reveal="right">
            <div className="spec-row">
              <strong>Design Mode Inspector</strong>
              <span>Select any DOM node and send visual context straight to an agent.</span>
            </div>
            <div className="spec-row">
              <strong>Autonomous Agent Browsing</strong>
              <span>Snap open in the right sidebar or run quietly in a background tab.</span>
            </div>
            <div className="spec-row">
              <strong>Logins, Themes &amp; Translation</strong>
              <span>Encrypted session persistence, light/dark sync, and in-place page translation.</span>
            </div>
          </div>
        </div>

        <div className="feature-row flip" id="bots">
          <div className="feature-copy" data-reveal="right">
            <span className="feature-kicker">04 · Beyond the open repo</span>
            <h3>Standalone Chats, Bots &amp; Automations</h3>
            <p>
              Start a standalone chat without opening a project, complete with its own browser and side-by-side file
              reader. Or put recurring work on autopilot with <strong>Bots</strong>: pick from 40+ templates across
              coding, research, inbox triage, Sentry monitoring, and content, or describe a new one to the Bot Builder.
              Bots get their own browser partition, connectors, voice-overs, and image or video generation.
            </p>
          </div>
          <div className="dark-panel panel-list" aria-hidden="true" data-reveal="left">
            <div className="spec-row">
              <strong>40+ Ready-Made Bot Templates</strong>
              <span>PR digests, Gmail triage, calendar briefs, Sentry watch, SEO audits, and Desktop operator.</span>
            </div>
            <div className="spec-row">
              <strong>Connectors &amp; Computer Use</strong>
              <span>Wire Gmail, Google Calendar, GitHub, Linear, Sentry, Stripe, PostHog, Canva, or gated screen control.</span>
            </div>
            <div className="spec-row">
              <strong>Project Automations &amp; Inbox</strong>
              <span>Schedule repo jobs per project and review every finished run from one calm Inbox.</span>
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
          Keep your hands on the keyboard and your tools in one window. Every panel minimizes into the workspace dock
          and snaps back instantly via the Command Palette (<code>Ctrl+Shift+P</code>).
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

      <section className="section" id="pricing">
        <p className="section-eyebrow" data-reveal>Pricing</p>
        <h2 className="section-title" data-reveal>One workspace. One license.</h2>
        <p className="section-lead" data-reveal>
          Pay once and own Spacron. You already pay for your AI subscriptions: your workspace shouldn&apos;t charge rent
          on top of them.
        </p>
        <div className="pricing" data-reveal="scale">
          <div className="pricing-card">
            <div className="pricing-head">
              <span className="pricing-name">Spacron · Personal</span>
              <span className="pricing-price">$49<span className="pricing-period">one-time</span></span>
              <span className="pricing-sub">Perpetual license, per user · Windows (x64 &amp; ARM64), macOS, Linux</span>
            </div>
            <ul className="pricing-list">
              {licensePoints.map((point) => (
                <li key={point.term}>
                  <span className="check" aria-hidden="true">✓</span>
                  <span><strong>{point.term}.</strong> {point.note}</span>
                </li>
              ))}
            </ul>
            <a href={checkoutUrl} className="btn btn-primary pricing-cta">Buy now · $49</a>
            <p className="pricing-fineprint">30-day money-back guarantee &middot; your unique license key is emailed after checkout</p>
            <p className="pricing-redeem"><Link href="/download">Already bought? Redeem your license key &rarr;</Link></p>
          </div>
        </div>
      </section>

      <section className="final-cta">
        <h2 data-reveal="scale">One window for your code,<br />your browser, and your agents.</h2>
        <p data-reveal>Download Spacron, connect the coding CLIs you already use, and ship faster on your own machine.</p>
        <div className="hero-actions" data-reveal>
          <a href={checkoutUrl} className="btn btn-primary">Buy Spacron · $49</a>
          <Link href="/changelog" className="btn btn-ghost">See what&apos;s new in v{latestVersion}</Link>
        </div>
      </section>
    </>
  );
}
