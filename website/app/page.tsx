import Link from 'next/link';
import { latestVersion } from '@/lib/releases';
import { getAgentBrand } from '@/lib/agentBrands';
import BlindMatch, { type Competitor } from './BlindMatch';
import DownloadButton from './DownloadButton';
import WorkspaceDemo, { type Chat } from './WorkspaceDemo';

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

// Made-up project for the hero preview; the page says so under it.
const chats: Chat[] = [
  {
    agent: 'Claude Code', icon: <AgentIcon command="claude" name="Claude Code" />, title: 'Add gift cards to checkout', branch: 'gift-cards worktree',
    ask: 'Let people pay with a gift card at checkout. Keep card payments as they are.',
    reply: 'Gift cards now work at checkout. If the balance is too low, the rest goes on the card. I added tests for both cases.',
    files: [['src/checkout/total.ts', 8, 1], ['src/checkout/GiftCard.tsx', 64, 0], ['tests/checkout.test.ts', 38, 0]],
    panel: { kind: 'diff', tab: 'Changes: total.ts', rows: [
      [' ', 'export function amountDue('], [' ', '  cart: Cart,'], ['+', '  giftCard?: GiftCard,'], [' ', ') {'],
      ['-', '  return subtotal(cart);'], ['+', '  const total = subtotal(cart);'], ['+', '  const credit = Math.min('],
      ['+', '    giftCard?.balance ?? 0,'], ['+', '    total,'], ['+', '  );'], ['+', '  return total - credit;'], [' ', '}'],
    ] },
  },
  {
    agent: 'Codex', icon: <AgentIcon command="codex" name="Codex" />, title: 'Fix the flaky login test', branch: 'login-test worktree',
    ask: 'The login test fails about one time in ten. Find out why and fix it.',
    reply: 'The test checked the page before the session was saved. It now waits for the session. I ran it 50 times with no failures.',
    files: [['tests/login.test.ts', 6, 3], ['src/auth/session.ts', 4, 1]],
    panel: { kind: 'terminal', tab: 'Terminal', lines: [
      '$ npm test -- login --repeat 50', '', '✓ signs in with email', '✓ keeps the session', '✓ signs out', '', 'Runs    50 passed', 'Failed  0', '', '$ _',
    ] },
  },
  {
    agent: 'Gemini', icon: <AgentIcon command="gemini" name="Gemini" />, title: 'Redesign the menu page', branch: 'menu-page worktree',
    ask: 'Make the menu page warmer and easier to read on a phone.',
    reply: 'The new menu is open in the browser beside this chat. Prices line up, the text is larger and ordering is one tap away.',
    files: [['src/menu/Menu.tsx', 41, 27], ['src/menu/menu.css', 58, 33]],
    panel: { kind: 'browser', tab: 'Browser: localhost:3000/menu' },
  },
];

const steps = [
  { title: 'Open a project', body: 'Point Spacron at any folder. Your agents, files, terminal and browser all open around it.' },
  { title: 'Hand out the work', body: 'Give each agent its own task and let them run at the same time. Type it or say it.' },
  { title: 'Check it and keep it', body: 'Read the changes, try the result in the built-in browser, then merge what you like.' },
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
        <h1>All your agents.<br />One workspace.</h1>
        <p className="home-lead">
          Run Claude Code, Codex, Gemini and 30+ more side by side on your computer, with the editor, terminal and
          browser they need in the same window.
        </p>
        <div>
          <div className="home-actions">
            <DownloadButton />
            <Link href="/download" className="home-link">All platforms</Link>
          </div>
          <p className="home-os">Free and open source. Bring the subscriptions you already pay for.</p>
        </div>
        <WorkspaceDemo project="harbor-coffee" chats={chats} />
      </section>

      <section className="home-section">
        <div className="home-head">
          <h2>From idea to merged without switching windows</h2>
        </div>
        <ol className="home-steps">
          {steps.map((step) => (
            <li key={step.title}>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="home-section" id="agents">
        <div className="home-head">
          <h2>Bring the agents you already use</h2>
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
          <article className="shot shot-phone">
            <div>
              <h3>Leave your desk. They keep working.</h3>
              <p>Scan a code to pair your phone. See which chats are still working, reply to agents and check how much of each plan is left.</p>
            </div>
            <div className="phones">
              <figure className="phone-front">
                <figcaption>Know what&apos;s left<br />on every plan.</figcaption>
                <img
                  src="/screens/phone.webp" width={720} height={1412} loading="lazy"
                  alt="The Usage screen of Spacron on a phone, showing how much of each plan is left for Claude Code, Antigravity, Codex and Cursor"
                />
              </figure>
              <figure className="phone-back">
                <img
                  src="/screens/phone-chats.webp" width={720} height={1356} loading="lazy"
                  alt="The Chats screen of Spacron on a phone, listing recent chats with their project and agent, one of them still working"
                />
                <figcaption>See who&apos;s still working, <br />from anywhere.</figcaption>
              </figure>
            </div>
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

      <section className="home-section" id="arena">
        <div className="home-head">
          <h2>Can&apos;t choose an agent? Let them compete.</h2>
          <p>
            Agent Arena gives several agents the same task and hides their names while you judge. Here is a real run to
            try.
          </p>
        </div>
        <BlindMatch prompt={PROMPT} competitors={competitors} />
      </section>

      <section className="home-final">
        <span className="home-final-mark" aria-hidden="true" />
        <h2>Put your agents to work.</h2>
        <p>Open a project and hand out the first task.</p>
        <div className="home-actions">
          <DownloadButton />
          <Link href="/changelog" className="home-link">What&apos;s new{version && ` in v${version}`}</Link>
        </div>
      </section>
    </div>
  );
}
