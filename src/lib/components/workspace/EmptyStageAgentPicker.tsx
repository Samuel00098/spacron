import { useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { getAgentRoster } from '$lib/stores/runs';
import { haveAgentDetection, refreshUsage, usageState } from '$lib/stores/usage';
import { showToast } from '$lib/stores/notification';
import { quickSpawnAgent } from '$lib/services/quick-spawn';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import { structuredChatProvider } from '$lib/services/structured-chat/registry';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import './FirstRunGuide.css';

/** The onboarding agent picker (tile grid + "Open chat"), shown inline on a project with nothing open. */
export function EmptyStageAgentPicker() {
  const usage = useStore(usageState);
  const [command, setCommand] = useState('');
  const [starting, setStarting] = useState(false);

  const detected = haveAgentDetection(usage);
  const agents = detected ? getAgentRoster() : [];
  const chatCapable = (cmd: string) => structuredChatProvider(structuredChatAgentFor(cmd)) !== null;
  const selected = agents.some((agent) => agent.command === command) ? command : agents[0]?.command ?? '';

  const canChat = selected !== '' && chatCapable(selected);

  async function start(view: 'chat' | 'terminal') {
    if (!selected || starting) return;
    setStarting(true);
    try {
      await quickSpawnAgent(selected, { view });
    } catch (error) {
      showToast(`Could not start the agent. ${String(error)}`, 'error');
    } finally {
      setStarting(false);
    }
  }

  return (
    <section className="first-run-card first-run-agent first-run-inline" aria-label="Pick an agent">
      <div>
        <h2>Pick an agent to start working</h2>
        <p>{agents.length
          ? 'Choose an agent and open it in a chat or a terminal.'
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
          <>
            <button type="button" className="first-run-primary" onClick={() => void start('chat')} disabled={starting || !canChat} title={canChat ? undefined : 'This agent only runs in a terminal'}>
              {starting ? 'Opening…' : 'Open chat'}
            </button>
            <button type="button" onClick={() => void start('terminal')} disabled={starting}>Open terminal</button>
          </>
        ) : (
          <button type="button" onClick={() => void refreshUsage(true)} disabled={usage.loading}>Check again</button>
        )}
      </div>
    </section>
  );
}
