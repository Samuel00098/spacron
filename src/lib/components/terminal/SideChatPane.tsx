import LongChatWarning from './LongChatWarning';
import TerminalChatView from './TerminalChatView';
import TerminalPane from './TerminalPane';
import { useStore } from '$lib/react/useStore';
import { commandForStructuredAgent, useStructuredChatPane } from '$lib/services/structured-chat/panes';
import { useStructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { allProjectSessions, getAgentDisplayName, killSession } from '$lib/stores/terminal';

const NOOP = () => {};

/** A side chat in the right sidebar: structured chat or embedded terminal without a legacy room frame. */
export default function SideChatPane({ paneId }: { paneId: number }) {
  const session = useStore(allProjectSessions).find((entry) => entry.id === paneId);
  const record = useStructuredSessionRecord(paneId);
  const agent = useStructuredChatPane(paneId);
  if (!agent) {
    if (!session) return <div className="side-chat-pane" role="status">This side chat has ended.</div>;
    return (
      <div className="side-chat-pane">
        <TerminalPane
          sessionId={paneId}
          paneIndex={0}
          isActive
          embedded
          onActivate={NOOP}
          onClose={() => void killSession(paneId)}
        />
      </div>
    );
  }
  if (!session && !record) return <div className="side-chat-pane" role="status">This side chat has ended.</div>;
  const preset = session?.agentPreset ?? record?.preset ?? commandForStructuredAgent(agent);
  return (
    <div className="side-chat-pane">
      <LongChatWarning
        key={paneId}
        sessionId={paneId}
        agentName={getAgentDisplayName(preset) ?? preset}
        preset={preset}
        structuredAgent={agent}
        chatActive
        placement="side"
        recordId={record?.id}
      />
      <TerminalChatView
        sessionId={paneId}
        agentPreset={preset}
        cwd={record?.cwd ?? null}
        isRunning={session ? Boolean(session.isRunning) : true}
        structuredAgent={agent}
        showParentBackBar
      />
    </div>
  );
}
