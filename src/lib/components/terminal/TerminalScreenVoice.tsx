import { useEffect, useState } from 'react';
import LiveAgentVoice from './LiveAgentVoice';
import { DictationIcon, DictationNote, useTitleBarDictation } from '$lib/components/shared/DictationControls';
import { toggleSessionTranscription } from '$lib/services/transcription-hotkey';
import { readTerminalScreen } from '$lib/services/terminal-screen';
import { serialPaneWrite } from '$lib/services/terminal-chat';
import { sendAgentInputLine, sendAgentPromptDirect, writeToSession } from '$lib/stores/terminal';

/** How long the pane must stay quiet before the agent counts as finished. */
export const TERMINAL_IDLE_MS = 4000;
const SCREEN_POLL_MS = 1000;
const SCREEN_LINES = 400;

/** Whether the start of `text` is visible in the screen text, ignoring wrapping and spaces. */
export function screenShows(screen: string | null, text: string): boolean {
  const squash = (value: string) => value.replace(/\s+/g, '');
  const needle = squash(text).slice(0, 30);
  return Boolean(screen && needle && squash(screen).includes(needle));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Some TUIs drop an Enter that arrives while they are still taking in a paste,
 * and the generic confirmation can mistake the repaint for a start. If the
 * message is still sitting at the bottom of the screen, press Enter again.
 * Enter on an empty composer does nothing, so a spare press is harmless.
 */
async function pressEnterUntilSent(sessionId: number, text: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await sleep(1500);
    const tail = readTerminalScreen(sessionId, { maxLines: 6 });
    if (tail === null || !screenShows(tail, text)) return true;
    writeToSession(sessionId, '\r');
  }
  await sleep(1500);
  return !screenShows(readTerminalScreen(sessionId, { maxLines: 6 }), text);
}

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
  active = true,
}: {
  sessionId: number;
  isRunning: boolean;
  /** The pane printed output within its last moments (sessionInfo.isExecuting). */
  executing: boolean;
  projectName: string;
  /** False while a hosted terminal thread is parked off-screen so polling and live mic stop. */
  active?: boolean;
}) {
  const [screen, setScreen] = useState('');
  const [busy, setBusy] = useState(false);
  const dictation = useTitleBarDictation();
  const dictating = dictation !== 'idle';

  useEffect(() => {
    if (!isRunning || !active) return;
    const read = () => setScreen(readTerminalScreen(sessionId, { maxLines: SCREEN_LINES }) ?? '');
    read();
    const timer = setInterval(read, SCREEN_POLL_MS);
    return () => clearInterval(timer);
  }, [sessionId, isRunning, active]);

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
      disabled={!isRunning || !active}
      below={<DictationNote phase={dictation} />}
      beside={
        <button
          type="button"
          className={`terminal-chat-icon-btn${dictating ? ' recording' : ''}`}
          title={dictating ? 'Stop dictation and type the transcript' : 'Dictate into the terminal'}
          aria-label={dictating ? 'Stop dictation' : 'Dictate into the terminal'}
          aria-pressed={dictating}
          // Keep focus in the terminal, which is where the words are typed.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleSessionTranscription(sessionId)}
        >
          <DictationIcon phase={dictation} />
        </button>
      }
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
        const shown = () => screenShows(readTerminalScreen(sessionId, { maxLines: SCREEN_LINES }), text);
        const wasShown = shown();
        // Paste first, the way every terminal agent is driven.
        const ok = await serialPaneWrite(sessionId, () => sendAgentPromptDirect(sessionId, text));
        if (ok) {
          if (!(await pressEnterUntilSent(sessionId, text))) {
            throw new Error('The message is in the terminal box, but the agent did not start on it. Press Enter in the terminal.');
          }
          return 'Sent to the terminal agent. Check agent_status for progress; its screen text is what you can read.';
        }
        if (readTerminalScreen(sessionId) === null) throw new Error('The terminal is not available.');
        // Some CLIs ignore bracketed paste, so nothing reached their composer.
        // If the text is not on screen, type it as plain keystrokes instead.
        if (!wasShown && !shown() && !/[\r\n]/.test(text)) {
          const typed = await serialPaneWrite(sessionId, () => sendAgentInputLine(sessionId, text));
          if (typed && await pressEnterUntilSent(sessionId, text)) return 'Typed into the terminal as keystrokes because pasting was not accepted. Check agent_status shortly and tell the user plainly if nothing changed.';
        }
        if (shown() && await pressEnterUntilSent(sessionId, text)) return 'Sent to the terminal agent after pressing Enter again. Check agent_status shortly.';
        if (shown()) throw new Error('The message is in the terminal box, but the agent did not start on it. Press Enter in the terminal.');
        throw new Error('The terminal agent did not take the message. It may be waiting at a sign-in or startup screen.');
      }}
      onStop={() => {
        if (!busy) return 'The agent is not currently running.';
        writeToSession(sessionId, '\x1b');
        return 'Sent Escape to the terminal agent.';
      }}
    />
  );
}
