import { useEffect, useReducer, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { estimateContext, longChatLimit, shouldWarn } from '$lib/services/long-chat';
import { agentExecutable } from '$lib/services/orchestrator/agent-rules-file';
import { autoCompactLimit, canAutoCompact, claudeAutoCompactLimit } from '$lib/services/token-limits';
import { offersCompact } from '$lib/services/structured-chat/auto-compact';
import {
  backgroundCompactByPane,
  canBackgroundCompact,
  startBackgroundCompact,
} from '$lib/services/structured-chat/background-compact';
import {
  formatTokens,
  getBoundTranscript,
  readTerminalTranscript,
  transcriptAgentFor,
} from '$lib/services/terminal-chat';
import { initiateHandoff, isHandoffInProgress, usePaneHandoff, type HandoffPlacement } from '$lib/services/structured-chat/handoff-coordinator';
import { useStructuredChatHistory, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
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
  /** Set for a side or standalone chat, which is not a project pane. */
  placement?: HandoffPlacement;
  /** That chat's saved record. */
  recordId?: string;
}

/** A strip over an agent chat once its conversation is expensive to carry on. */
export default function LongChatWarning({ sessionId, agentName, preset, structuredAgent, chatActive, placement, recordId }: Props) {
  const warnAt = useStore(longChatLimit);
  const sharedCompactAt = useStore(autoCompactLimit);
  const claudeCompactAt = useStore(claudeAutoCompactLimit);
  const compactEntry = useStore(backgroundCompactByPane)[sessionId] ?? null;
  const isClaude = agentExecutable(structuredAgent ?? preset) === 'claude';
  const compactAt = (isClaude && claudeCompactAt) || sharedCompactAt;
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => (structuredAgent ? subscribeStructuredChat(structuredAgent, bump) : undefined), [structuredAgent]);
  const chat = structuredAgent ? getStructuredChat(structuredAgent, sessionId) : null;
  // A conversation that gets compacted leaves nothing for the user to act on.
  const compacts = compactAt > 0 && (canAutoCompact(structuredAgent ?? preset)
    || (Boolean(structuredAgent) && (structuredAgent === 'pi' || offersCompact(chat?.availableCommands))));
  const limit = compacts ? 0 : warnAt;
  const fromTranscript = useTranscriptContext(sessionId, preset, limit > 0 && !structuredAgent);
  const history = useStructuredChatHistory(sessionId);
  // A reopened side or standalone chat shows its earlier turns before (or
  // without) a running agent, so they count towards the estimate.
  const earlier = placement ? history : [];
  const estimated = Boolean(structuredAgent) && chat?.contextUsed == null;
  const used = !structuredAgent
    ? fromTranscript
    : chat?.contextUsed ?? (chat || earlier.length ? estimateContext([...earlier, ...(chat?.items ?? [])]) : null);
  usePaneHandoff(sessionId);

  // Cleared or compacted: the next time it grows past the limit is news again.
  if (used != null && used < limit) keptAtByPane.delete(sessionId);
  if (used == null || !shouldWarn(used, limit, keptAtByPane.get(sessionId) ?? null)) return null;

  const keep = () => {
    keptAtByPane.set(sessionId, used);
    bump();
  };
  const showCompactAction = Boolean(structuredAgent && canBackgroundCompact(structuredAgent, chat));
  const compactBusy = compactEntry?.status === 'running' || compactEntry?.status === 'queued';

  return (
    <div className="long-chat-warning" role="status" onMouseDown={(event) => event.stopPropagation()}>
      <span>
        <strong>Long conversation: {estimated ? 'about ' : ''}{formatTokens(used)} tokens.</strong> Each reply resends it. A new chat uses much less.
      </span>
      {showCompactAction && structuredAgent && (
        <button
          type="button"
          disabled={compactBusy}
          title="Compacts this conversation's context in the background without closing the chat."
          onClick={() => {
            keep();
            void startBackgroundCompact(structuredAgent, sessionId);
          }}
        >
          {compactEntry?.status === 'running'
            ? 'Compacting…'
            : compactEntry?.status === 'queued'
              ? 'Compact queued'
              : 'Compact in background'}
        </button>
      )}
      <button
        type="button"
        disabled={isHandoffInProgress(sessionId)}
        title="Opens a new chat with this agent and a short summary."
        onClick={() => {
          keep();
          void initiateHandoff({
            sourceSessionId: sessionId,
            sourceAgentName: agentName,
            sourcePreset: preset,
            targetCommand: preset,
            targetName: agentName,
            mode: 'chat',
            placement: 'shared',
            sourceRecordId: recordId,
          });
        }}
      >
        New chat with summary
      </button>
      <button type="button" onClick={keep}>Keep going</button>
    </div>
  );
}
