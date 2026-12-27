import Link from 'next/link';
import { latestVersion } from '@/lib/releases';
import { getAgentBrand } from '@/lib/agentBrands';
import BlindMatch, { type Competitor } from './BlindMatch';
import DownloadButton from './DownloadButton';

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

// Figures are the ones Agent Arena recorded for this run (docs/workspace-preview.jpg).
const PROMPT =
  'Yeah, so I want you to build a website for a car detailing business. Please make it look good, look nice, and just make it very, very good. Thank you.';

const competitors: Competitor[] = [
  {
    agent: 'Antigravity', model: 'gemini-4-neon', time: '21:35', cost: '$2.02', site: 'Optical clarity, preserved down to the micron.',
    verdict: 'You picked gemini-4-neon. Lovely taste, and the priciest of the three.',
    icon: <AgentIcon command="agy" name="Antigravity" />,
  },
  {
    agent: 'Antigravity', model: 'gemini-4-helium', time: '23:23', cost: '$1.19', site: 'Surface craft, engineered to reflect.',
    verdict: 'You picked gemini-4-helium. Slowest to finish, cheapest to run.',
    icon: <AgentIcon command="agy" name="Antigravity" />,
  },
  {
    agent: 'Codex', model: 'gpt-6.3-astra', time: '9:46', cost: '$1.64', site: 'Your car. Perfected.',
    verdict: 'You picked gpt-6.3-astra. Done in less than half the time of the others.',
    icon: <AgentIcon command="codex" name="Codex" />,
  },
];

const steps = [
  { title: 'Say it once', body: 'Type or dictate one task. Choose the agents, the models and how hard each should think.' },
  { title: 'Let them loose', body: 'Each one works in its own folder or Git worktree, with its own browser. Nobody copies.' },
  { title: 'Judge the work, not the name', body: 'Open every result side by side. Names stay hidden until you reveal them.' },
  { title: 'Rank them', body: 'Weigh the time, the cost and the result. Want a second opinion? Ask an AI judge. Your ranking still stands.' },
];

const extras = [
  { title: 'Editor, terminal and browser', body: 'Edit code, run commands and preview your app in real Chromium without leaving the window.' },
  { title: 'Dash, in beta', body: 'Ask by voice or chat and Dash works your desktop for you, with safeguards around payments.' },
  { title: 'Your other machines', body: 'Link servers over Tailscale or SSH and move chats between them.' },
  { title: 'Local and open source', body: 'Spacron runs on your machine, with the accounts you already have. Read every line on GitHub.' },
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
    <div className="home">
      <section className="home-hero">
        <h1>Make your coding agents compete.</h1>
        <p className="home-lead">
          Give Claude Code, Codex, Gemini and the rest the same job. Spacron runs them side by side on your computer, and
          you keep the best one.
        </p>
        <div>
          <div className="home-actions">
            <DownloadButton />
            <Link href="/download" className="home-link">All platforms</Link>
          </div>
          <p className="home-os">Free and open source. Bring the subscriptions you already pay for.</p>
        </div>
        <BlindMatch prompt={PROMPT} competitors={competitors} />
      </section>

      <section className="home-section" id="arena">
        <div className="home-head">
          <h2>That was a real match. Here is how it went.</h2>
          <p>It ran in Agent Arena, built into Spacron. One prompt in, three finished websites out.</p>
        </div>
        <div className="arena">
          <img
            src="/screens/arena-chats.webp"
            width={1536}
            height={962}
            loading="lazy"
            alt="Agent Arena in Spacron: three agent chats side by side, each with its time, expected cost and token count"
          />
          <ol className="arena-steps">
            {steps.map((step) => (
              <li key={step.title}>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="home-section" id="agents">
        <div className="home-head">
          <h2>Pick your fighters</h2>
          <p>35+ coding agents, signed in with your own accounts. No markup, no lock-in.</p>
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
            <h2>Let them loose. Keep main clean.</h2>
            <p>
              Agents can work on their own Git branches. Read the diff, merge what you like, and bin the rest without a
              trace in your code.
            </p>
          </div>
          <WorktreeDiagram />
        </div>

        <div className="shots">
          <article className="shot shot-bots">
            <div>
              <h3>Bots that clock in before you do</h3>
              <p>Put pull request digests, issue triage and error checks on a schedule. Start from a template or describe your own.</p>
            </div>
            <img
              src="/screens/bots.webp" width={1140} height={385} loading="lazy"
              alt="Spacron bot templates, including a pull request digest on weekdays at 09:00 and an error monitor every day at 09:00"
            />
          </article>
          <article className="shot shot-phone">
            <div>
              <h3>Leave your desk. They keep working.</h3>
              <p>Scan a code to pair your phone, then reply to agents and see how much of each plan is left.</p>
            </div>
            <img
              src="/screens/phone.webp" width={720} height={1451} loading="lazy"
              alt="Spacron on a phone with sample data, showing how much of the Codex and Claude Code limits has been used"
            />
          </article>
          <article className="shot shot-picker">
            <div>
              <h3>Hit a limit? Swap agents.</h3>
              <p>Change the agent, model or reasoning level from the message box and carry on.</p>
            </div>
            <img
              src="/screens/picker.webp" width={520} height={330} loading="lazy"
              alt="The Spacron model picker, listing Claude Code, Antigravity, Codex, OpenCode, Cursor and Grok"
            />
          </article>
        </div>

        <dl className="home-features">
          {extras.map((item) => (
            <div key={item.title}>
              <dt>{item.title}</dt>
              <dd>{item.body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="home-final">
        <span className="home-final-mark" aria-hidden="true" />
        <h2>Stop guessing which agent is best.</h2>
        <p>Give them your next task and find out.</p>
        <div className="home-actions">
          <DownloadButton />
          <Link href="/changelog" className="home-link">What&apos;s new{version && ` in v${version}`}</Link>
        </div>
      </section>
    </div>
  );
}
