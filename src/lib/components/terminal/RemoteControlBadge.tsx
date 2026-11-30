import { showToast } from '$lib/stores/notification';
import { codexPairingCode } from '$lib/services/structured-chat/codex-session';
import type { StructuredChatState } from '$lib/services/structured-chat/codex-session';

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
