import Link from 'next/link';
import { latestVersion } from '@/lib/releases';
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
  { name: 'DeepSeek', cmd: 'dsh' },
  { name: 'Cline', cmd: 'cline' },
  { name: 'Aider', cmd: 'aider' },
  { name: 'Qwen Code', cmd: 'qwen' },
  { name: 'Amp', cmd: 'amp' },
  { name: 'Kimi', cmd: 'kimi' },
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

const features = [
  {
    tag: 'Agents',
    title: 'Multi-agent chats',
    body: 'Run Claude Code, Codex, Cursor, Gemini, and 35+ CLIs in one place. Spin up side chats, track background commands, and switch accounts or agents mid-flow.',
  },
  {
    tag: 'Git',
    title: 'Isolated worktrees & Changes',
    body: 'Keep agent changes on separate branches, review diffs and source control in one unified Changes panel, and merge or discard safely.',
  },
  {
    tag: 'Workspace',
    title: 'Editor, terminal & browser',
    body: 'Edit code, run commands, and preview your app in real Chromium without leaving the window. Closing to the tray keeps everything running.',
  },
  {
    tag: 'Automation',
    title: 'Dash & scheduled bots',
    body: 'Let Dash (beta) operate your desktop by voice or chat with payment safeguards, and automate recurring PR digests, triage, and checks with bots.',
  },
  {
    tag: 'Remote',
    title: 'Servers & phone companion',
    body: 'Link your own machines over Tailscale or SSH, move chats across servers, and pair your phone with a QR code to monitor and reply on the go.',
  },
  {
    tag: 'Privacy',
    title: 'Local-first & open source',
    body: 'Built on a fast local Rust daemon with live voice and dictation. Your code, accounts, and keys stay on your machine.',
  },
];

export default async function HomePage() {
  const version = await latestVersion();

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
          {version && `v${version} · `}Local-first desktop workspace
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
          Run your coding agents, code, terminal, and browser in one fast desktop app. Bring the subscriptions you
          already pay for and keep everything local.
        </p>

        <div className="hero-actions" data-reveal style={{ ['--reveal-delay' as string]: '.55s' }}>
          <Link href="/download" className="btn btn-primary">Download Spacron</Link>
          <a href="#features" className="btn btn-ghost">See features</a>
        </div>

        <p className="hero-os" data-reveal style={{ ['--reveal-delay' as string]: '.62s' }}>
          Windows <span className="sep">&middot;</span> macOS <span className="sep">&middot;</span> Linux <span className="sep">&middot;</span> Mobile Companion
        </p>

        <WorkspaceShowcase />
      </section>

      <section className="section" id="agents">
        <p className="section-eyebrow" data-reveal>Agents</p>
        <h2 className="section-title" data-reveal>Works with the agents you already use</h2>
        <p className="section-lead" data-reveal>
          Sign in with your own accounts. No extra markup, no lock-in.
        </p>

        <div className="marquee" data-reveal>
          <div className="marquee-track">
            {[...agentCards, ...agentCards].map((a, i) => (
              <div className="agents-card" key={`${a.name}-${i}`} aria-hidden={i >= agentCards.length}>
                <AgentIcon command={a.cmd} name={a.name} />
                <span className="agents-name">{a.name}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section" id="features">
        <p className="section-eyebrow" data-reveal>Features</p>
        <h2 className="section-title" data-reveal>Simple, fast, and built for real work</h2>
        <p className="section-lead" data-reveal>
          Everything you need to run coding agents and ship software, without the clutter.
        </p>

        <div className="deck-grid">
          {features.map((item) => (
            <div className="feature-card" key={item.title} data-reveal="scale">
              <span className="card-tag">{item.tag}</span>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="final-cta">
        <h2 data-reveal="scale">Ready to build locally?</h2>
        <p data-reveal>Download Spacron and connect the coding agents you already use.</p>
        <div className="hero-actions" data-reveal>
          <Link href="/download" className="btn btn-primary">Download Spacron</Link>
          <Link href="/changelog" className="btn btn-ghost">What&apos;s new{version && ` in v${version}`}</Link>
        </div>
      </section>
    </>
  );
}
