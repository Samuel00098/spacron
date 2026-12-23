import { useEffect, useState } from 'react';
import LiveAgentVoice from './LiveAgentVoice';
import { readTerminalScreen } from '$lib/services/terminal-screen';
import { serialPaneWrite } from '$lib/services/terminal-chat';
import { sendAgentPromptDirect, writeToSession } from '$lib/stores/terminal';

/** How long the pane must stay quiet before the agent counts as finished. */
export const TERMINAL_IDLE_MS = 4000;
const SCREEN_POLL_MS = 1000;
const SCREEN_LINES = 400;

/**
 * Live Voice for a terminal agent that has no transcript to parse (Freebuff and
 * similar). What the agent says is read from the pane's rendered screen, and
 * "finished" means the pane stopped printing for a few seconds. That is less
 * exact than a transcript's turn records, so permission prompts are not
 * detected and the user is pointed at the screen for them.
 */
export default function TerminalScreenVoice({
  sessionId,
  isRunning,
  executing,
  projectName,
}: {
  sessionId: number;
  isRunning: boolean;
  /** The pane printed output within its last moments (sessionInfo.isExecuting). */
  executing: boolean;
  projectName: string;
}) {
  const [screen, setScreen] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isRunning) return;
    const read = () => setScreen(readTerminalScreen(sessionId, { maxLines: SCREEN_LINES }) ?? '');
    read();
    const timer = setInterval(read, SCREEN_POLL_MS);
    return () => clearInterval(timer);
  }, [sessionId, isRunning]);

  useEffect(() => {
    if (executing) {
      setBusy(true);
      return;
    }
    const timer = setTimeout(() => setBusy(false), TERMINAL_IDLE_MS);
    return () => clearTimeout(timer);
  }, [executing]);

  return (
    <LiveAgentVoice
      key={sessionId}
      disabled={!isRunning}
      historyContext={{ projectName }}
      agentState={{
        busy,
        waitingForApproval: false,
        reply: screen.slice(-60000),
        currentActivity: busy ? 'Working in the terminal' : undefined,
        recentContext: screen.slice(-1200) || undefined,
      }}
      onSend={async (text) => {
        if (!isRunning) throw new Error('This agent session is unavailable.');
        const ok = await serialPaneWrite(sessionId, () => sendAgentPromptDirect(sessionId, text));
        if (!ok) throw new Error('The terminal did not accept the message.');
        return 'Typed into the terminal. This agent has no transcript, so agent_status shows the terminal screen text; a permission prompt there must be answered by the user.';
      }}
      onStop={() => {
        if (!busy) return 'The agent is not currently running.';
        writeToSession(sessionId, '\x1b');
        return 'Sent Escape to the terminal agent.';
      }}
    />
  );
}
