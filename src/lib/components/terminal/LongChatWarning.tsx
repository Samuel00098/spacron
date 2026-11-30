import { useEffect, useReducer, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { estimateContext, longChatLimit, shouldWarn } from '$lib/services/long-chat';
import {
  formatTokens,
  getBoundTranscript,
  readTerminalTranscript,
  transcriptAgentFor,
} from '$lib/services/terminal-chat';
import { initiateHandoff, isHandoffInProgress, usePaneHandoff } from '$lib/services/structured-chat/handoff-coordinator';
import type { StructuredChatAgent } from '$lib/services/structured-chat/panes';
import { getStructuredChat, subscribeStructuredChat } from '$lib/services/structured-chat/registry';
import { get } from '$lib/stores/storeCompat';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { getSessionAgentStartedAt, getSessionRoot } from '$lib/stores/terminal';
import './LongChatWarning.css';

// A transcript read is a stat unless the file changed, and a chat grows slowly.
const POLL_MS = 30_000;

/** Where each pane's user chose to keep going; outlives a pane remount. */
const keptAtByPane = new Map<number, number>();

/** Context size of a terminal agent, from the CLI's own transcript. */
function useTranscriptContext(sessionId: number, preset: string | null, enabled: boolean): number | null {
  const [used, setUsed] = useState<number | null>(null);
  const bound = useRef<string | null>(null);
  const revision = useRef<string | null>(null);

  useEffect(() => {
    setUsed(null);
    bound.current = null;
    revision.current = null;
    const agent = transcriptAgentFor(preset);
    // Transcripts are read from this computer, so a remote pane has none here.
    if (!enabled || !agent || get(remoteTarget)) return undefined;
    let cancelled = false;
    const read = async () => {
      const cwd = getSessionRoot(sessionId);
      const sinceMs = getSessionAgentStartedAt(sessionId);
      const known = getBoundTranscript(sessionId) ?? bound.current;
      // With neither, the newest transcript in the folder may be someone else's.
      if (document.hidden || !cwd || (sinceMs == null && !known)) return;
      try {
        const result = await readTerminalTranscript({
          sessionId, agent, cwd, sinceMs: sinceMs ?? 0, boundSessionId: known, knownRevision: revision.current,
        });
        if (cancelled) return;
        bound.current = result.sessionId;
        revision.current = result.revision;
        if (!result.unchanged) setUsed(result.contextUsed);
      } catch {
        // No transcript yet: nothing to warn about.
      }
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId, preset, enabled]);

  return used;
}

interface Props {
  sessionId: number;
  agentName: string;
  preset: string;
  structuredAgent: StructuredChatAgent | null;
  /** Whether the pane shows a chat now; the new chat opens the same way. */
  chatActive: boolean;
}

/** A strip over an agent pane once its conversation is expensive to carry on. */
export default function LongChatWarning({ sessionId, agentName, preset, structuredAgent, chatActive }: Props) {
  const limit = useStore(longChatLimit);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => (structuredAgent ? subscribeStructuredChat(structuredAgent, bump) : undefined), [structuredAgent]);
  const fromTranscript = useTranscriptContext(sessionId, preset, limit > 0 && !structuredAgent);
  const chat = structuredAgent ? getStructuredChat(structuredAgent, sessionId) : null;
  const estimated = Boolean(structuredAgent) && chat?.contextUsed == null;
  const used = !structuredAgent
    ? fromTranscript
    : chat ? chat.contextUsed ?? estimateContext(chat.items) : null;
  usePaneHandoff(sessionId);

  // Cleared or compacted: the next time it grows past the limit is news again.
  if (used != null && used < limit) keptAtByPane.delete(sessionId);
  if (used == null || !shouldWarn(used, limit, keptAtByPane.get(sessionId) ?? null)) return null;

  const keep = () => {
    keptAtByPane.set(sessionId, used);
    bump();
  };

  return (
    <div className="long-chat-warning" role="status" onMouseDown={(event) => event.stopPropagation()}>
      <span>
        <strong>Long conversation: {estimated ? 'about ' : ''}{formatTokens(used)} tokens.</strong> Each reply resends it. A new chat uses much less.
      </span>
      <button
        type="button"
        disabled={isHandoffInProgress(sessionId)}
        title="Opens a new pane with this agent and a short summary. This one stays open."
        onClick={() => {
          keep();
          void initiateHandoff({
            sourceSessionId: sessionId,
            sourceAgentName: agentName,
            sourcePreset: preset,
            targetCommand: preset,
            targetName: agentName,
            mode: chatActive ? 'chat' : 'terminal',
          });
        }}
      >
        New chat with summary
      </button>
      <button type="button" onClick={keep}>Keep going</button>
    </div>
  );
}
