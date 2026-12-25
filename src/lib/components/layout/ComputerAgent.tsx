import { useStore } from '$lib/react/useStore';
import { getElectronBridge } from '$lib/platform/bridge';
import { agentPillEnabled, pillAgentState, runPillTask, screenVoice, toggleAgentPill } from '$lib/services/agent-pill';
import LiveAgentVoice from '$lib/components/terminal/LiveAgentVoice';
import { getComputerAgentAccess } from '$lib/services/computer-agent-access';
import { computerAgentName } from '$lib/services/computer-agent-name';

/** The voice agent's `send_to_agent`: the picked agent does it, and the pill shows how it goes. */
async function handOff(text: string): Promise<string> {
  // Some agents only answer once the whole turn is over, and the call cannot
  // wait for that; the pill shows a later failure.
  const started = runPillTask(text);
  started.catch(() => { /* shown in the pill */ });
  await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 1500))]);
  return 'Given to the agent. You will be told when it finishes; until then agent_status says what it is doing.';
}

/** With full access a call hands work over without asking, though it has seen a window. */
const sendsFreely = () => getComputerAgentAccess().access === 'full-access';

/**
 * Title bar button that shows or hides the computer agent's pill. The voice
 * agent's call runs here, unseen, because it needs the main window's microphone
 * and sound; the pill draws and controls it. Options are in Settings > Computer
 * agent.
 */
export default function ComputerAgent() {
  const shown = useStore(agentPillEnabled);
  const agentState = useStore(pillAgentState);
  const name = useStore(computerAgentName);
  const inMainWindow = !getElectronBridge()?.dash;
  return <>
    <button type="button" className={`icon-btn${shown ? ' active' : ''}`} aria-pressed={shown}
      title={`${shown ? 'Hide' : 'Show'} ${name}, the computer agent, in beta`} aria-label="Computer agent" onClick={toggleAgentPill}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 10V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h5M7 21h4M13 11l8 3.2-3.5 1.3L16 19Z" />
      </svg>
    </button>
    {inMainWindow && (
      <LiveAgentVoice disabled={false} agentState={agentState} historyContext={{ projectName: 'Computer agent' }} onSend={handOff} sendsFreely={sendsFreely} onScreenView={screenVoice.set} />
    )}
  </>;
}
