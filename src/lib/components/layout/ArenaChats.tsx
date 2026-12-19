import { useEffect } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaChatErrors, type ArenaCompetitor, type ArenaRun } from '$lib/stores/agentArena';
import { findPaneForRecord, structuredSessions } from '$lib/services/structured-chat/session-store';
import {
  ensureStandaloneRecordStarted, hydrateStandaloneVirtualPane,
  sendStandaloneStructuredMessage, virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import TerminalChatView from '../terminal/TerminalChatView';
import { AgentBrandMark } from '../shared/useAgentBrand';
import '../workspace/StandaloneChats.css';

function CompetitorChat({ competitor }: { competitor: ArenaCompetitor }) {
  const sessions = useStore(structuredSessions);
  const errors = useStore(arenaChatErrors);
  const { chatId, command, name, model } = competitor;
  const record = chatId ? sessions[chatId] : null;
  const pane = record ? virtualPaneForStandaloneRecord(record.id) : null;
  const live = !!record && findPaneForRecord(record.id) !== null
    && (record.lifecycle === 'ready' || record.lifecycle === 'working');
  const error = competitor.error || (chatId && errors[chatId]);

  useEffect(() => {
    // Reopening a run restores its transcript without sending another prompt.
    if (chatId) void hydrateStandaloneVirtualPane(chatId);
  }, [chatId]);

  return <section className="arena-chat" aria-label={name}>
    <header>
      <AgentBrandMark command={command} name={name} className="bots-agent-mark" />
      <strong>{name}</strong>
      <span>{model || 'CLI default'}</span>
      <small>{record?.lifecycle}</small>
    </header>
    {error && <p role="alert">{error}</p>}
    {!chatId && !error && <p>{competitor.worktreePath || 'No saved chat for this run.'}</p>}
    {record && pane !== null ? <div className="standalone-structured-panel">
      <TerminalChatView sessionId={pane} agentPreset={command} cwd={record.cwd}
        isRunning={live} structuredAgent={record.provider} lazyStart={!live}
        pendingModel={record.model} pendingEffort={record.effort}
        onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)} />
    </div> : chatId && !error && <p>This chat is no longer available.</p>}
  </section>;
}

export default function ArenaChats({ run }: { run: ArenaRun }) {
  return <div className="arena-chats">
    {run.competitors.map((competitor, i) =>
      <CompetitorChat key={competitor.chatId ?? i} competitor={competitor} />)}
  </div>;
}
