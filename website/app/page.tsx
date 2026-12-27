import Link from 'next/link';
import { Schibsted_Grotesk } from 'next/font/google';
import { latestVersion } from '@/lib/releases';
import { getAgentBrand } from '@/lib/agentBrands';
import WorkspaceShowcase from './WorkspaceShowcase';
import './home.css';

const display = Schibsted_Grotesk({ subsets: ['latin'], variable: '--font-display' });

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
    title: 'Multi-agent chats',
    body: 'Run Claude Code, Codex, Cursor, Gemini, and 35+ CLIs in one place. Spin up side chats, track background commands, and switch accounts or agents mid-flow.',
  },
  {
    title: 'Editor, terminal & browser',
    body: 'Edit code, run commands, and preview your app in real Chromium without leaving the window. Closing to the tray keeps everything running.',
  },
  {
    title: 'Dash & scheduled bots',
    body: 'Let Dash (beta) operate your desktop by voice or chat with payment safeguards, and automate recurring PR digests, triage, and checks with bots.',
  },
  {
    title: 'Servers & phone companion',
    body: 'Link your own machines over Tailscale or SSH, move chats across servers, and pair your phone with a QR code to monitor and reply on the go.',
  },
  {
    title: 'Local-first & open source',
    body: 'Built on a fast local Rust daemon with live voice and dictation. Your code, accounts, and keys stay on your machine.',
  },
];

/** Three agents leave main on their own branches: two merge back, one is dropped. */
function WorktreeDiagram() {
  return (
    <svg
      className="home-tree"
      viewBox="0 0 640 330"
      role="img"
      aria-label="Three agents work on separate branches from main. Two are merged back and one is discarded."
    >
      <path className="tree-main" d="M20 280H620" />
      <path className="tree-branch" d="M70 280C110 280 100 60 150 60H490C560 60 540 280 600 280" />
      <path className="tree-branch" d="M120 280C155 280 150 135 195 135H400C460 135 445 280 495 280" />
      <path className="tree-branch is-dropped" d="M180 280C210 280 205 210 245 210H300" />
      <g className="tree-dots">
        <circle cx="70" cy="280" r="6" />
        <circle cx="120" cy="280" r="6" />
        <circle cx="180" cy="280" r="6" />
        <circle cx="495" cy="280" r="8" />
        <circle cx="600" cy="280" r="8" />
      </g>
      <path className="tree-x" d="M294 204l12 12m0-12l-12 12" />
      <g className="tree-labels">
        <text x="165" y="44">Claude Code</text>
        <text x="210" y="119">Codex</text>
        <text x="260" y="194">Gemini</text>
        <text x="20" y="314">main</text>
        <text x="495" y="314" textAnchor="middle">merged</text>
        <text x="600" y="314" textAnchor="middle">merged</text>
        <text x="318" y="216">discarded</text>
      </g>
    </svg>
  );
}

export default async function HomePage() {
  const version = await latestVersion();

  return (
    <div className={`home ${display.variable}`}>
      <section className="home-hero">
        <h1>One workspace. <br />Every coding agent.</h1>
        <p className="home-lead">
          Run your coding agents, code, terminal, and browser in one fast desktop app. Bring the subscriptions you
          already pay for and keep everything local.
        </p>
        <div>
          <div className="home-actions">
            <Link href="/download" className="home-btn">Download Spacron</Link>
            <a href="#features" className="home-link">See features</a>
          </div>
          <p className="home-os">Free for Windows, macOS and Linux, with a mobile companion.</p>
        </div>
        <WorkspaceShowcase />
      </section>

      <section className="home-section" id="agents">
        <div className="home-head">
          <h2>Works with the agents you already use</h2>
          <p>Sign in with your own accounts. No extra markup, no lock-in.</p>
        </div>
        <ul className="home-agents">
          {agentCards.map((a) => (
            <li key={a.cmd}>
              <AgentIcon command={a.cmd} name={a.name} />
              <span>{a.name}</span>
              <code>{a.cmd}</code>
            </li>
          ))}
        </ul>
      </section>

      <section className="home-section" id="features">
        <div className="home-git">
          <div>
            <h2>Every agent gets its own branch</h2>
            <p>
              Keep agent changes on isolated worktrees, review diffs and source control in one unified Changes panel, and
              merge or discard safely.
            </p>
          </div>
          <WorktreeDiagram />
        </div>

        <dl className="home-features">
          {features.map((item) => (
            <div key={item.title}>
              <dt>{item.title}</dt>
              <dd>{item.body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="home-final">
        <span className="home-final-mark" aria-hidden="true" />
        <h2>Ready to build locally?</h2>
        <p>Download Spacron and connect the coding agents you already use.</p>
        <div className="home-actions">
          <Link href="/download" className="home-btn">Download Spacron</Link>
          <Link href="/changelog" className="home-link">What&apos;s new{version && ` in v${version}`}</Link>
        </div>
      </section>
    </div>
  );
}
