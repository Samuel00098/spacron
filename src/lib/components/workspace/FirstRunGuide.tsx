import { useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { get } from '$lib/stores/storeCompat';
import { activeProject, openProject, recentWorkspaces } from '$lib/stores/workspace';
import { getAgentRoster } from '$lib/stores/runs';
import { haveAgentDetection, refreshUsage, usageState } from '$lib/stores/usage';
import { sessions } from '$lib/stores/terminal';
import { showToast } from '$lib/stores/notification';
import { quickSpawnAgent } from '$lib/services/quick-spawn';
import { openAgentInstallDocs } from '$lib/services/agent-install';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import { structuredChatProvider } from '$lib/services/structured-chat/registry';
import { firstRunAgentPane, firstRunGuide, finishFirstRunGuide } from '$lib/stores/firstRunGuide';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import './FirstRunGuide.css';

const STEPS = ['Open a project', 'Choose an agent', 'Ask something'];
const EXAMPLE_PROMPT = 'Give me a quick overview of this project. Please keep it read-only.';

/** Where the user is in setup, shown the same way at every step. */
function FirstRunSteps({ current }: { current: number }) {
  return (
    <ol className="first-run-steps" aria-label={`Setup, step ${current + 1} of ${STEPS.length}`}>
      {STEPS.map((label, index) => (
        <li key={label} className={index === current ? 'current' : index < current ? 'done' : ''} aria-current={index === current ? 'step' : undefined}>
          <span className="first-run-step-number" aria-hidden="true">{index < current ? '✓' : index + 1}</span>
          <span className="first-run-step-label">{label}</span>
        </li>
      ))}
    </ol>
  );
}

export function FirstRunWelcome() {
  const stage = useStore(firstRunGuide);
  const recents = useStore(recentWorkspaces);
  const [opening, setOpening] = useState(false);
  const showGuide = stage !== 'done' && (stage === 'active' || recents.length === 0);

  async function chooseProject() {
    setOpening(true);
    try {
      await openProject();
      if (showGuide && get(activeProject) && get(firstRunGuide) !== 'done') {
        firstRunGuide.set('active');
      }
    } catch (error) {
      showToast(`Could not open the project. ${String(error)}`, 'error');
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="first-run-card first-run-welcome">
      {showGuide && <FirstRunSteps current={0} />}
      <span className="first-run-logo" aria-hidden="true" />
      <h2>{showGuide ? 'Welcome to Spacron' : 'Spacron'}</h2>
      <span className="stage-empty-copy">
        {showGuide
          ? 'Open a project folder to start your first agent chat.'
          : 'Open a project folder or select one from the left sidebar to start working.'}
      </span>
      <button type="button" className="stage-empty-agent-btn" onClick={() => void chooseProject()} disabled={opening}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
        Open project
      </button>
      {showGuide && <button type="button" className="first-run-skip" onClick={finishFirstRunGuide}>Skip setup</button>}
    </div>
  );
}

export function FirstRunAgentPicker() {
  const stage = useStore(firstRunGuide);
  const pane = useStore(firstRunAgentPane);
  const openSessions = useStore(sessions);
  const usage = useStore(usageState);
  const [command, setCommand] = useState('');
  const [starting, setStarting] = useState(false);
  if (stage !== 'active' || openSessions.some((session) => session.id === pane)) return null;

  const detected = haveAgentDetection(usage);
  const agents = detected ? getAgentRoster().filter(({ command }) =>
    structuredChatProvider(structuredChatAgentFor(command)) !== null,
  ) : [];
  const selected = agents.some((agent) => agent.command === command) ? command : agents[0]?.command ?? '';

  async function startChat() {
    if (!selected || starting) return;
    setStarting(true);
    try {
      const sessionId = await quickSpawnAgent(selected, { view: 'chat' });
      if (sessionId !== null && get(firstRunGuide) === 'active') firstRunAgentPane.set(sessionId);
    } catch (error) {
      showToast(`Could not start the agent. ${String(error)}`, 'error');
    } finally {
      setStarting(false);
    }
  }

  function openInstallHelp(agent: 'codex' | 'claude', name: string) {
    void openAgentInstallDocs(agent, name).catch((error) => showToast(String(error), 'error'));
  }

  return (
    <div className="first-run-agent-overlay">
      <section className="first-run-card first-run-agent" aria-label="First agent chat">
        <FirstRunSteps current={1} />
        <div>
          <h2>Choose an agent</h2>
          <p>{agents.length
            ? 'Open a chat to ask your first question about this project.'
            : detected
              ? 'Install an agent with chat support, then check again.'
              : usage.loading ? 'Checking for installed agents…' : 'Check for installed agents to get started.'}</p>
        </div>
        {agents.length > 0 && (
          <div className="first-run-agents" role="radiogroup" aria-label="Agent">
            {agents.map((agent) => (
              <button
                key={agent.command}
                type="button"
                role="radio"
                aria-checked={agent.command === selected}
                className="first-run-agent-tile"
                disabled={starting}
                onClick={() => setCommand(agent.command)}
              >
                <AgentBrandMark command={agent.command} name={agent.name} />
                <span className="first-run-agent-name">{agent.name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="first-run-actions">
          {agents.length > 0 ? (
            <button type="button" className="first-run-primary" onClick={() => void startChat()} disabled={starting}>{starting ? 'Opening chat…' : 'Open chat'}</button>
          ) : (
            <>
              <button type="button" onClick={() => openInstallHelp('codex', 'Codex')}>Set up Codex</button>
              <button type="button" onClick={() => openInstallHelp('claude', 'Claude Code')}>Set up Claude</button>
              <button type="button" onClick={() => void refreshUsage(true)} disabled={usage.loading}>Check again</button>
            </>
          )}
          <button type="button" className="first-run-skip" onClick={finishFirstRunGuide}>Skip setup</button>
        </div>
      </section>
    </div>
  );
}

/**
 * The last step, inside the chat the guide opened. Setup is finished once that
 * agent has actually answered, or when the user skips it.
 */
export function FirstRunPrompt({ sessionId, status, error, answered, onUseExample }: {
  sessionId: number;
  status: string | undefined;
  error: string | null | undefined;
  /** Whether the chat holds a reply from the agent. */
  answered: boolean;
  onUseExample: (prompt: string) => void;
}) {
  const active = useStore(firstRunAgentPane) === sessionId;
  const turn = useRef(false);

  useEffect(() => {
    if (!active) {
      turn.current = false;
    } else if (status === 'working') {
      turn.current = true;
    } else if (turn.current && status === 'ready') {
      turn.current = false;
      if (!error && answered) finishFirstRunGuide();
    }
  }, [active, status, error, answered]);

  if (!active || status === 'working') return null;
  return <FirstRunPromptCard onUseExample={status === 'ready' ? onUseExample : undefined} />;
}

export function FirstRunPromptCard({ onUseExample }: { onUseExample?: (prompt: string) => void }) {
  return (
    <section className="first-run-card first-run-prompt" aria-label="First prompt">
      <FirstRunSteps current={2} />
      <div>
        <h2>Send your first prompt</h2>
        <p>Start with a project overview or type your own question in the chat box.</p>
      </div>
      {onUseExample && <blockquote>{EXAMPLE_PROMPT}</blockquote>}
      <div className="first-run-actions">
        {onUseExample && (
          <button type="button" className="first-run-primary" onClick={() => onUseExample(EXAMPLE_PROMPT)}>
            Add example to chat
          </button>
        )}
        <button type="button" className="first-run-skip" onClick={finishFirstRunGuide}>Skip setup</button>
      </div>
    </section>
  );
}
