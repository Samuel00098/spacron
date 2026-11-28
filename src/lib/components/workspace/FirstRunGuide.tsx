import { useState } from 'react';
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
import './FirstRunGuide.css';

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
    <>
      <strong className="stage-empty-title">{showGuide ? 'Welcome to Spacron' : 'Spacron'}</strong>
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
    </>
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
    <section className="first-run-agent" aria-label="First agent chat">
      <div>
        <strong>Choose an agent</strong>
        <p>{agents.length
          ? 'Open a chat to ask your first question about this project.'
          : detected
            ? 'Install an agent with chat support, then check again.'
            : usage.loading ? 'Checking for installed agents…' : 'Check for installed agents to get started.'}</p>
      </div>
      <div className="first-run-actions">
        {agents.length > 0 ? (
          <>
            <select aria-label="Agent" value={selected} onChange={(event) => setCommand(event.target.value)} disabled={starting}>
              {agents.map((agent) => <option key={agent.command} value={agent.command}>{agent.name}</option>)}
            </select>
            <button type="button" onClick={() => void startChat()} disabled={starting}>{starting ? 'Opening chat…' : 'Open chat'}</button>
          </>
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
  );
}
