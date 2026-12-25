/**
 * The rest of the chat chrome the live structured view needed: per-pane chat
 * tabs, the goal mirror, the agent's own mode chip,
 * answered-card receipts and a sign-in card. They live here so
 * `TerminalChatView` only mounts them; each reads the structured stores
 * directly and renders nothing when it has nothing to say.
 */
import { useEffect, useMemo, useReducer, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { useStructuredChatUnread } from '$lib/services/structured-chat/panes';
import type { StructuredStoppedTurn, StructuredSubagentSession } from '$lib/services/structured-chat/provider';
import {
  answerStructuredSubagent,
  cancelStructuredSubagent,
  getStructuredParent,
  getStructuredSubagents,
  openStructuredParent,
  openStructuredSubagent,
  subscribeAllStructuredSubagents,
  subscribeStructuredSubagents,
} from '$lib/services/structured-chat/registry';
import { allProjectSessions, getAgentDisplayName } from '$lib/stores/terminal';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import {
  approvalReceipts,
  recordForPane,
  recordHasConversation,
  archiveStructuredRecord,
  clearStructuredConversation,
  resumeStructuredSessionInPane,
  structuredSessions,
  subscribeStructuredEvents,
  useStructuredSessionRecord,
  type ApprovalReceipt,
} from '$lib/services/structured-chat/session-store';

/**
 * This pane's conversation tabs: the chat it is showing plus the other
 * resumable chats of the same agent and project. Switching detaches the current
 * one (it keeps its journal and comes back with a click), never closes it.
 */
export function ChatTabStrip({ sessionId }: { sessionId: number }) {
  const current = useStructuredSessionRecord(sessionId);
  const unread = useStructuredChatUnread(sessionId);
  const all = useStore(structuredSessions);
  const tabs = useMemo(() => Object.values(all)
    .filter((record) => !record.archived && record.view === 'chat' && record.provider === current?.provider && record.projectId === current?.projectId
      // Ready, working or starting means the record is open in some pane:
      // resuming it here would be refused, so it is not offered as a tab.
      && (record.id === current?.id || (!['ready', 'working', 'starting'].includes(record.lifecycle) && recordHasConversation(record))))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8), [all, current?.id, current?.provider, current?.projectId]);
  if (!current || tabs.length < 2) return null;
  return (
    <div className="structured-chat-tabs" role="tablist" aria-label="Chat tabs">
      {tabs.map((tab) => {
        const active = tab.id === current.id;
        return (
          <span key={tab.id} className={`structured-chat-tab${active ? ' active' : ''}${active && unread ? ' unread' : ''}`}>
            <button
              type="button"
              role="tab"
              aria-selected={active}
              title={tab.title ?? 'Untitled chat'}
              onClick={() => { if (!active) void resumeStructuredSessionInPane(sessionId, tab.id); }}
            >
              {tab.title ?? 'Untitled chat'}
            </button>
            {active && unread && <span className="structured-chat-tab-dot" aria-label="Finished while you were away" />}
            {!active && (
              <button
                type="button"
                className="structured-chat-tab-close"
                aria-label={`Archive ${tab.title ?? 'chat'}`}
                title="Archive this chat"
                onClick={() => archiveStructuredRecord(tab.id)}
              >
                ×
              </button>
            )}
          </span>
        );
      })}
      <button
        type="button"
        className="structured-chat-tab-new"
        title="Start a new conversation in this chat"
        aria-label="New chat in this chat"
        onClick={() => void clearStructuredConversation(sessionId)}
      >
        +
      </button>
    </div>
  );
}

/**
 * The agent's own mode, when it advertises one and is in its plan mode. Other
 * ACP modes (OpenCode's build, Cursor's agent) are personas, not a state the
 * user set here, so they are not shown as a chip.
 */
export function AgentModeChip({ mode }: { mode: string | null | undefined }) {
  if (!mode || !/plan/i.test(mode)) return null;
  return (
    <span className="terminal-chat-pill structured-chat-mode" title="The agent is working in its own plan mode">
      Plan
    </span>
  );
}

/**
 * The objective this chat last sent the agent through `/goal`. The agent owns
 * the goal: Pause, Resume and Clear send `/goal …` to it and update the mirror,
 * so the buttons never claim a change the agent did not receive.
 */
export function GoalPanel({ sessionId, onCommand }: { sessionId: number; onCommand: (command: string) => void }) {
  const record = useStructuredSessionRecord(sessionId);
  const goal = record?.goal;
  if (!goal) return null;
  return (
    <div className="structured-chat-goal" role="region" aria-label="Goal">
      <span className={`structured-chat-goal-dot ${goal.state}`} aria-hidden="true" />
      <span className="structured-chat-goal-label">Goal</span>
      <span className="structured-chat-goal-text" title={goal.text}>{goal.text}</span>
      <span className="structured-chat-goal-state">{goal.state}</span>
      <button
        type="button"
        className="tcr-link-btn"
        onClick={() => onCommand(`/goal ${goal.state === 'paused' ? 'resume' : 'pause'}`)}
      >
        {goal.state === 'paused' ? 'Resume' : 'Pause'}
      </button>
      <button type="button" className="tcr-link-btn" onClick={() => onCommand('/goal clear')}>Clear</button>
    </div>
  );
}

function receiptAnswer(receipt: ApprovalReceipt): string {
  if (receipt.optionLabel) return `Chose “${receipt.optionLabel}”`;
  if (receipt.optionId) return `Chose ${receipt.optionId}`;
  if (receipt.decision === 'accept') return 'Allowed once';
  if (receipt.decision === 'acceptForSession') return 'Allowed for this chat';
  if (receipt.decision === 'decline') return 'Declined';
  return 'Answered';
}

/**
 * Answered approval and question cards. Built from the journal's paired
 * request/resolve events, so the answer that was actually sent stays in the
 * transcript after a reload instead of the card just disappearing.
 */
export function useApprovalReceipts(sessionId: number): ApprovalReceipt[] {
  const current = useStructuredSessionRecord(sessionId);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeStructuredEvents((paneId, event) => {
    if (paneId === sessionId && event.type === 'approval.resolved') bump();
  }), [sessionId]);
  return current ? approvalReceipts(current.id) : [];
}

export function AnswerReceipts({ receipts }: { receipts: ApprovalReceipt[] | undefined }) {
  if (!receipts?.length) return null;
  return (
    <div className="structured-chat-receipts" aria-label="Answered requests">
      {receipts.map((receipt) => (
        <div key={`${receipt.requestId}-${receipt.at}`} className="structured-chat-receipt">
          <span className="structured-chat-receipt-answer">{receiptAnswer(receipt)}</span>
          <span className="structured-chat-receipt-title" title={receipt.title}>{receipt.title}</span>
        </div>
      ))}
    </div>
  );
}

/** Does this start failure look like the CLI needs its own sign-in first? */
export function looksLikeAuthError(message: string): boolean {
  return /\bauth|sign.?in|log.?in|credential|unauthor|forbidden|401|api.?key/i.test(message);
}

/**
 * The agent could not start because it wants a sign-in Spacron cannot perform
 * for it — the CLI owns that flow, so the card says where and offers a retry.
 */
export function SignInNotice({ label, onRetry, onOpenTerminal }: {
  label: string;
  onRetry: () => void;
  onOpenTerminal: () => void;
}) {
  return (
    <div className="tcr-command-notice structured-chat-signin" role="alert">
      <span>
        <strong>{label} needs a sign-in.</strong> Finish it in {label}&apos;s own CLI (or its browser window), then retry this chat.
      </span>
      <button type="button" className="tcr-link-btn" onClick={onRetry}>Retry</button>
      <button type="button" className="tcr-link-btn" onClick={onOpenTerminal}>Open terminal</button>
    </div>
  );
}

/**
 * Shown above the composer when an agent turn stopped early (interrupted, hit
 * a turn/token limit, or halted mid-work), offering a one-click native resume.
 */
export function StoppedTurnNotice({ label, stopped, resuming, onResume, onDismiss }: {
  label: string;
  stopped: StructuredStoppedTurn;
  resuming: boolean;
  onResume: () => void;
  onDismiss: () => void;
}) {
  const headline = stopped.reason === 'interrupted'
    ? `${label} turn stopped.`
    : stopped.reason === 'max_tokens'
      ? `${label} hit its turn limit.`
      : `${label} stopped early.`;
  const detail = stopped.reason !== 'interrupted' && stopped.detail ? ` ${stopped.detail}` : '';
  return (
    <div className="tcr-command-notice structured-chat-stopped" role="status">
      <span>
        <strong>{headline}</strong>{detail}
      </span>
      <button type="button" className="tcr-link-btn" disabled={resuming} onClick={onResume}>
        {resuming ? 'Resuming…' : 'Resume turn'}
      </button>
      <button type="button" className="tcr-link-btn" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

/**
 * Parent -> Child sub-agent cards docked inside a structured chat pane.
 * Shows every delegated child (structured chat or terminal) with its live
 * status, branch, task summary, output preview, quick jump to open the child's
 * chat, cancel control, and inline reply input when waiting on user input.
 */
export function SubagentsPanel({ sessionId, agent }: {
  sessionId: number;
  agent: string;
}) {
  const [children, setChildren] = useState<StructuredSubagentSession[]>(() =>
    getStructuredSubagents(agent, sessionId),
  );
  const [collapsed, setCollapsed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setChildren(getStructuredSubagents(agent, sessionId));
    refresh();
    return subscribeStructuredSubagents(sessionId, refresh);
  }, [agent, sessionId]);

  if (!children.length) return null;

  const activeSelection = selectedId && children.some((c) => c.id === selectedId) ? selectedId : null;
  const visibleChildren = activeSelection ? children.filter((c) => c.id === activeSelection) : children;
  const multiple = children.length > 1;
  const liveCount = children.filter(
    (c) => c.status === 'running' || c.status === 'starting' || c.status === 'needs-input',
  ).length;
  if (liveCount === 0) return null;

  const headingFor = (sub: StructuredSubagentSession) => getAgentDisplayName(sub.agent) ?? sub.agent;

  const selectedSub = activeSelection ? children.find((c) => c.id === activeSelection) ?? null : null;
  const titleText = multiple
    ? (selectedSub ? `Showing ${headingFor(selectedSub)}` : `Showing ${children.length} sub-agents`)
    : headingFor(children[0]);

  return (
    <div className="structured-chat-subagents-panel structured-chat-dock-subagents" role="region" aria-label="Sub-agents">
      <div className="structured-chat-subagents-header">
        <div className="structured-chat-subagents-title">
          <div className="subagent-icon-strip" role="group" aria-label="Sub-agent icons">
            {children.map((sub) => {
              const label = headingFor(sub);
              const isSelected = activeSelection === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  className={`subagent-icon-btn status-${sub.status}${isSelected ? ' selected' : ''}`}
                  title={`${label} (${sub.status}) — ${sub.assignment}`}
                  aria-label={`${label} (${sub.status})`}
                  aria-pressed={multiple ? isSelected : undefined}
                  onAuxClick={(event) => { if (event.button === 1) openStructuredSubagent(sub.id, event); }}
                  onClick={(event) => {
                    if (multiple && !event.ctrlKey && !event.metaKey) {
                      if (collapsed) {
                        setCollapsed(false);
                        setSelectedId(sub.id);
                      } else {
                        setSelectedId((prev) => (prev === sub.id ? null : sub.id));
                      }
                    } else if (sub.childSessionId != null) {
                      openStructuredSubagent(sub.id, event);
                    }
                  }}
                >
                  <span className="subagent-brand-icon" aria-hidden="true">
                    <AgentBrandMark command={sub.agent} name={label} />
                  </span>
                  <span className={`subagent-icon-dot status-${sub.status}`} aria-hidden="true" />
                </button>
              );
            })}
          </div>
          <span>{titleText}</span>
          {multiple && selectedSub && (
            <button
              type="button"
              className="structured-chat-subagent-toggle-btn"
              onClick={() => setSelectedId(null)}
            >
              Show all ({children.length})
            </button>
          )}
          {liveCount > 0 && <span className="subagent-live-badge">{liveCount} active</span>}
        </div>
        <button
          type="button"
          className="structured-chat-subagent-toggle-btn"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
        >
          {collapsed ? 'Show' : 'Hide'}
        </button>
      </div>
      {!collapsed && (
        <div className="structured-chat-subagents-list">
          {visibleChildren.map((sub) => {
            const heading = headingFor(sub);
            const isChat = sub.view !== 'terminal';
            return (
              <div key={sub.id} className={`structured-chat-subagent-card status-${sub.status}`}>
                <div className="subagent-card-head">
                  <div className="subagent-card-title">
                    <span className="subagent-card-icon" aria-hidden="true">
                      <AgentBrandMark command={sub.agent} name={heading} />
                    </span>
                    <span className={`subagent-status-dot status-${sub.status}`} aria-hidden="true" />
                    <strong>{heading}</strong>
                    <span className={`subagent-origin-tag ${sub.origin === 'native' ? 'native' : 'spacron'}`}>
                      {sub.origin === 'native' ? 'Native' : isChat ? 'Chat' : 'Terminal'}
                    </span>
                    <span className="subagent-status-label">{sub.status}</span>
                    {sub.branch && <code className="subagent-branch-tag">{sub.branch}</code>}
                  </div>
                  <div className="subagent-card-actions">
                    {sub.childSessionId != null && (
                      <button
                        type="button"
                        className="subagent-action-btn open-btn"
                        title={isChat ? 'Open child structured chat' : 'Open child terminal pane'}
                        onClick={(event) => openStructuredSubagent(sub.id, event)}
                        onAuxClick={(event) => { if (event.button === 1) openStructuredSubagent(sub.id, event); }}
                      >
                        {isChat ? 'Open chat' : 'Open pane'}
                      </button>
                    )}
                    {(sub.status === 'running' || sub.status === 'starting' || sub.status === 'needs-input') && (
                      <button
                        type="button"
                        className="subagent-action-btn cancel-btn"
                        title="Cancel sub-agent"
                        onClick={() => void cancelStructuredSubagent(agent, sessionId, sub.id)}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
                <div className="subagent-card-assignment">{sub.assignment}</div>
                {sub.output && <pre className="subagent-card-output">{sub.output}</pre>}
                {sub.exit && <div className="subagent-exit-note">{sub.exit.detail}</div>}
                {(sub.log?.length ?? 0) > 0 && (
                  <details className="subagent-card-log">
                    <summary>{sub.log!.length} event{sub.log!.length === 1 ? '' : 's'}</summary>
                    <ul>
                      {sub.log!.slice(-6).map((entry, idx) => (
                        <li key={`${entry.at}-${idx}`}>
                          <span>{new Date(entry.at).toLocaleTimeString()}</span> {entry.kind}{entry.text ? `: ${entry.text}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {sub.status === 'needs-input' && (
                  <div className="subagent-card-input">
                    <span className="subagent-question">{sub.question || 'Needs input:'}</span>
                    <div className="subagent-reply-row">
                      <input
                        type="text"
                        placeholder="Type reply and press Enter..."
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && event.currentTarget.value.trim()) {
                            void answerStructuredSubagent(agent, sessionId, sub.id, event.currentTarget.value.trim());
                            event.currentTarget.value = '';
                          }
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Back button rendered on a delegated child sub-agent (either inside a pane's
 * titlebar or as a top bar inside a standalone/side chat view) so one click
 * jumps straight back to its parent chat or agent. Renders nothing when this
 * session is not a sub-agent or its parent is no longer open.
 */
export function SubagentBackButton({
  sessionId,
  variant = 'titlebar',
}: {
  sessionId: number;
  variant?: 'titlebar' | 'bar';
}) {
  const [parentRef, setParentRef] = useState(() => getStructuredParent(sessionId));
  const projectSessions = useStore(allProjectSessions);
  const allRecords = useStore(structuredSessions);

  useEffect(() => {
    const refresh = () => setParentRef(getStructuredParent(sessionId));
    refresh();
    return subscribeAllStructuredSubagents(refresh);
  }, [sessionId]);

  if (!parentRef) return null;

  let parentLabel = '';
  let parentPreset: string | null = null;

  if (parentRef.parentSessionId < 0) {
    const record = parentRef.parentRecordId
      ? allRecords[parentRef.parentRecordId]
      : recordForPane(parentRef.parentSessionId);
    if (!record) return null;
    parentPreset = record.preset ?? record.provider;
    const agentDisplay = getAgentDisplayName(parentPreset) ?? record.provider;
    parentLabel = record.title?.trim() || agentDisplay || 'Parent chat';
  } else {
    const parentSession = projectSessions.find((entry) => entry.id === parentRef.parentSessionId);
    if (!parentSession) return null;
    parentPreset = parentSession.agentPreset ?? null;
    const agentDisplay = parentPreset ? (getAgentDisplayName(parentPreset) ?? parentPreset) : null;
    if (parentSession.agentName && agentDisplay && parentSession.agentName.toLowerCase() !== agentDisplay.toLowerCase()) {
      parentLabel = `${parentSession.agentName} · ${agentDisplay}`;
    } else {
      parentLabel = parentSession.agentName || agentDisplay || parentSession.title || 'Parent agent';
    }
  }

  const button = (
    <button
      type="button"
      className={variant === 'titlebar' ? 'pane-back-parent-btn' : 'subagent-back-parent-btn'}
      title={`Back to parent: ${parentLabel}`}
      aria-label={`Back to parent: ${parentLabel}`}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        openStructuredParent(sessionId);
      }}
    >
      <svg
        className="subagent-back-arrow"
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10.5 3.5L6 8l4.5 4.5" />
      </svg>
      {parentPreset && (
        <span className="subagent-back-icon" aria-hidden="true">
          <AgentBrandMark command={parentPreset} name={parentLabel} />
        </span>
      )}
      <span className="subagent-back-label">Back to {parentLabel}</span>
    </button>
  );

  if (variant === 'bar') {
    return (
      <div className="subagent-parent-bar" role="navigation" aria-label="Parent chat">
        {button}
      </div>
    );
  }
  return button;
}
