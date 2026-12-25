import { showToast } from '$lib/stores/notification';
import { codexPairingCode } from '$lib/services/structured-chat/codex-session';
import type { StructuredChatState } from '$lib/services/structured-chat/codex-session';
import { remoteControlWanted } from '$lib/services/structured-chat/claude-remote';
import { remoteLaunchFlag } from '$lib/services/remote-launch';
import { agentRemoteControl } from '$lib/stores/settings';
import { detectedCliPermissions } from '$lib/stores/acpRegistry';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { codexTerminalPairingCode, codexTerminalRemote, setCodexTerminalRemote } from '$lib/services/codex-terminal';
import { useStore } from '$lib/react/useStore';

/**
 * Moves a pane to the view its agent's phone app can reach. Antigravity only
 * offers remote control from its terminal; a Codex terminal without a server of
 * its own (see `codex-terminal.ts`) only has it in a chat. Both keep the same
 * conversation.
 *
 * Do not swap this for `agy remote-control start`: that background service
 * restarts every chat that was ever cut off mid-turn, all at once.
 */
export function PhoneSwitchButton({ agent, className, disabled = false, onSwitch }: {
  agent: string | null | undefined;
  className?: string;
  disabled?: boolean;
  onSwitch: () => void;
}) {
  const wanted = useStore(agentRemoteControl);
  useStore(detectedCliPermissions);
  const onBox = Boolean(useStore(remoteTarget));
  const antigravity = agent === 'antigravity';
  const available = antigravity ? Boolean(remoteLaunchFlag('agy', 'agy')) : agent === 'codex' && remoteControlWanted('codex', wanted);
  if (onBox || !available) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label="Use from phone"
      disabled={disabled}
      title={antigravity
        ? 'Use from phone: continue this chat in the terminal with remote control on'
        : 'Use from phone: continue in a chat with remote control on'}
      onClick={(event) => {
        event.stopPropagation();
        showToast(antigravity
          ? 'Moving to the terminal with remote control on. Then open antigravity.google.com or the Antigravity app on your phone.'
          : 'Moving to a chat. When it shows "RC on", open the Codex app on your phone, or click "RC on" for a pairing code.', 'info', 9000);
        onSwitch();
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="7" y="3" width="10" height="18" rx="2.5" />
        <path d="M11 17.5h2" />
      </svg>
    </button>
  );
}

/** A Codex terminal's remote control, or the switch to a chat where it has none. */
export function CodexTerminalRemote({ sessionId, onSwitch }: { sessionId: number; onSwitch: () => void }) {
  const status = useStore(codexTerminalRemote)[sessionId];
  const wanted = useStore(agentRemoteControl);
  if (!status) return <PhoneSwitchButton agent="codex" onSwitch={onSwitch} />;
  if (!remoteControlWanted('codex', wanted)) return null;
  const on = status === 'connected';
  return (
    <button
      type="button"
      style={{ width: 'auto', padding: '0 6px', whiteSpace: 'nowrap', ...(on ? { color: 'var(--accent, #3b82f6)' } : {}) }}
      title={on ? 'Remote control is on. Click for a code to pair your phone.' : 'Remote control is not connected. Click to connect.'}
      onClick={(event) => {
        event.stopPropagation();
        if (on) {
          void codexTerminalPairingCode(sessionId)
            .then((code) => showToast(`Codex pairing code: ${code}`, 'info', 60000))
            .catch((error) => showToast(error instanceof Error ? error.message : String(error), 'warning', 8000));
          return;
        }
        void setCodexTerminalRemote(sessionId, true).then((next) => {
          if (next === 'errored') showToast('Codex could not connect. Only one Codex chat or terminal can use remote control at a time, and Codex must be signed in with ChatGPT.', 'warning', 9000);
        });
      }}
    >
      {on ? '● RC on' : status === 'connecting' ? 'RC…' : 'RC off'}
    </button>
  );
}

/** Shown in a structured chat while it can be driven from the agent's phone app. */
export default function RemoteControlBadge({ agent, sessionId, state }: {
  agent: string | null | undefined;
  sessionId: number;
  state: Pick<StructuredChatState, 'remoteControl' | 'status'> | null | undefined;
}) {
  if (!state?.remoteControl || state.status === 'failed' || state.status === 'closed') return null;
  const codex = agent === 'codex';
  return (
    <button
      type="button"
      className="terminal-chat-pill"
      style={{ color: 'var(--accent, #3b82f6)' }}
      title={codex ? 'Remote control is on. Click for a code to pair your phone.' : 'Remote control is on: this chat is in your Claude app.'}
      onClick={() => {
        if (!codex) {
          showToast('Remote control is on. Open the Claude app on your phone to find this chat.', 'info', 6000);
          return;
        }
        void codexPairingCode(sessionId)
          .then((code) => showToast(`Codex pairing code: ${code}`, 'info', 60000))
          .catch((error) => showToast(error instanceof Error ? error.message : String(error), 'warning', 8000));
      }}
    >
      ● RC on
    </button>
  );
}
