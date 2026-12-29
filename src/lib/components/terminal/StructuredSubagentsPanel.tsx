import { useEffect, useId, useState, type FormEvent } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import Dropdown from '$lib/components/shared/Dropdown';
import { Button } from '$lib/components/ui/button';
import { Input } from '$lib/components/ui/input';
import { useStore } from '$lib/react/useStore';
import type { StructuredSubagentSession } from '$lib/services/structured-chat/provider';
import { autoCloseCompletedSubagents } from '$lib/services/structured-chat/subagent-pane-policy';
import { closeMcpSubagentPane, removeMcpSubagent } from '$lib/services/structured-chat/mcp-subagents';
import type { SubagentSpawnReceipt } from '$lib/services/structured-chat/session-store';
import {
  answerStructuredSubagent,
  cancelStructuredSubagent,
  getStructuredSubagents,
  openStructuredSubagent,
  subscribeStructuredChat,
  subscribeStructuredSubagents,
} from '$lib/services/structured-chat/registry';
import { showToast } from '$lib/stores/notification';
import { getAgentDisplayName } from '$lib/stores/terminal';
import { CommandOutput, CommandRow } from './TerminalChatRich';
import SubagentDrilldown, { formatSubagentDuration } from './SubagentDrilldown';
import './StructuredSubagentsPanel.css';

// Older provider records do not carry a display name or launch view.
type Child = StructuredSubagentSession & { name?: string; view?: 'chat' | 'terminal' };
type ChildStatus = Child['status'];

const STATUS: Record<ChildStatus, string> = {
  starting: 'Starting',
  running: 'Working',
  'needs-input': 'Needs input',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  exited: 'Exited',
  lost: 'Disconnected',
};

function isActive(status: ChildStatus): boolean {
  return status === 'starting' || status === 'running' || status === 'needs-input';
}

type ChildActions = {
  onOpen: typeof openStructuredSubagent;
  onInspect?: (id: string) => void;
  onCancel: (id: string) => Promise<void>;
  onReply: (id: string, answer: string) => Promise<void>;
  onClose: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
};

function ChildCard({ child, onOpen, onInspect, onCancel, onReply, onClose, onRemove }: ChildActions & { child: Child }) {
  const [pending, setPending] = useState<'reply' | 'cancel' | 'close' | 'remove' | null>(null);
  const provider = getAgentDisplayName(child.agent) ?? child.agent;
  const name = child.name?.trim() || provider;
  const questionId = useId();
  const openLabel = child.view === 'terminal' ? 'Open terminal' : child.view === 'chat' ? 'Open chat' : 'Open pane';
  const canOpen = child.childSessionId != null;
  const canCancel = isActive(child.status);
  const managed = child.origin === 'spacron';

  async function act(action: NonNullable<typeof pending>, run: () => Promise<void>) {
    if (pending) return;
    setPending(action);
    try {
      await run();
    } catch (error) {
      showToast(String(error), 'error');
    } finally {
      setPending(null);
    }
  }

  function reply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('reply') ?? '').trim();
    if (!text) return;
    void act('reply', async () => {
      await onReply(child.id, text);
      form.reset();
    });
  }

  return (
    <article className="sc-child" aria-label={name}>
      <header className="sc-child-heading">
        <span className="sc-child-icon" aria-hidden="true">
          <AgentBrandMark command={child.agent} name={provider} />
        </span>
        <div className="sc-child-identity">
          <strong title={name}>{name}</strong>
          {(name !== provider || child.model || child.branch || child.origin === 'native') && (
            <div className="sc-child-meta">
              {name !== provider && <span>{provider}</span>}
              {child.model && <span title={child.model}>{child.model}</span>}
              {child.origin === 'native' && <span>Native</span>}
              {child.branch && <span title={child.branch}>{child.branch}</span>}
            </div>
          )}
        </div>
        <span className={`sc-child-status status-${child.status}`}>{STATUS[child.status]}</span>
      </header>

      <div className="sc-child-content">
        {child.assignment.trim() && (
          <details className="sc-child-disclosure sc-child-task">
            <summary>
              <span>Assignment</span>
              <span className="sc-child-task-preview" aria-hidden="true">{child.assignment}</span>
            </summary>
            <p>{child.assignment}</p>
          </details>
        )}
        {child.exit?.detail && <p className="sc-child-exit">{child.exit.detail}</p>}
        {child.output && (
          <details className="sc-child-disclosure">
            <summary>Result</summary>
            <pre>{child.output}</pre>
          </details>
        )}
        {child.log && child.log.length > 0 && (
          <details className="sc-child-disclosure">
            <summary>Recent activity <span className="sc-child-event-count">{child.log.length}</span></summary>
            <ol>
              {child.log.slice(-6).map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <time>{new Date(entry.at).toLocaleTimeString()}</time>
                  <span>{entry.text || entry.kind}</span>
                </li>
              ))}
            </ol>
          </details>
        )}
        {child.status === 'needs-input' && (
          <form className="sc-child-reply" onSubmit={reply}>
            <p id={questionId}>{child.question || 'This subagent needs an answer.'}</p>
            <div>
              <Input
                aria-label={`Reply to ${name}`}
                aria-describedby={questionId}
                name="reply"
                placeholder="Type a reply"
                required
                disabled={pending !== null}
              />
              <Button type="submit" size="sm" disabled={pending !== null}>
                {pending === 'reply' ? 'Sending…' : 'Send'}
              </Button>
            </div>
          </form>
        )}
      </div>

      {(canCancel || canOpen || managed || Boolean(onInspect)) && (
        <footer className="sc-child-footer">
          {onInspect && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending !== null}
              onClick={() => onInspect(child.id)}
            >
              Inspect
            </Button>
          )}
          {canCancel && (
              <Button
              type="button"
                size="sm"
                variant="secondary"
              disabled={pending !== null}
              onClick={() => void act('cancel', () => onCancel(child.id))}
            >
              {pending === 'cancel' ? 'Cancelling…' : 'Cancel'}
              </Button>
          )}
          {managed && (
              <Button
              type="button"
                size="sm"
                variant="secondary"
              disabled={pending !== null}
              onClick={() => void act('remove', () => onRemove(child.id))}
            >
              {pending === 'remove' ? 'Removing…' : canCancel ? 'Cancel and remove' : 'Remove'}
              </Button>
          )}
          {managed && !canCancel && canOpen && (
              <Button
              type="button"
                size="sm"
                variant="secondary"
              disabled={pending !== null}
              onClick={() => void act('close', () => onClose(child.id))}
            >
              {pending === 'close' ? 'Closing…' : 'Close pane'}
              </Button>
          )}
          {canOpen && (
              <Button type="button" size="sm" disabled={pending !== null} onClick={(event) => onOpen(child.id, event)}
              onAuxClick={(event) => { if (event.button === 1) onOpen(child.id, event); }}>
              {openLabel}
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4 12 12 4M5 4h7v7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              </Button>
          )}
        </footer>
      )}
    </article>
  );
}

export function SubagentCards({ children, ...actions }: ChildActions & { children: Child[] }) {
  const [collapsed, setCollapsed] = useState(true);
  const [filter, setFilter] = useState('');
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const autoClose = useStore(autoCloseCompletedSubagents);
  const listId = useId();
  if (!children.length) return null;

  const activeCount = children.filter((child) => isActive(child.status)).length;
  if (activeCount === 0) return null;
  const inspected = inspectedId ? children.find((child) => child.id === inspectedId) ?? null : null;
  if (inspected) {
    return (
      <SubagentDrilldown
        child={inspected}
        onClose={() => setInspectedId(null)}
        onOpen={actions.onOpen}
        onCancel={actions.onCancel}
        onReply={actions.onReply}
      />
    );
  }
  const agents = [...new Set(children.map((child) => child.agent))].slice(0, 3);
  const selected = children.length > 1 ? children.find((child) => child.id === filter) : undefined;
  const visibleChildren = selected ? [selected] : children;

  return (
    <section className="sc-children" aria-label="Subagents">
      <header className="sc-children-header">
        <button type="button" aria-expanded={!collapsed} aria-controls={listId} onClick={() => setCollapsed(!collapsed)}>
          <svg className="sc-children-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="m5 6 3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <strong>Subagents</strong>
          <span className="sc-children-count">
            {agents.map((agent) => (
              <span className="sc-count-icon" key={agent} aria-hidden="true">
                <AgentBrandMark command={agent} name={agent} />
              </span>
            ))}
            {children.length}
          </span>
        </button>
        {activeCount > 0 && <span className="sc-children-active">{activeCount} active</span>}
      </header>

      <div className="sc-children-list" id={listId} hidden={collapsed} data-single={visibleChildren.length === 1}>
        <div className="sc-children-filter">
          {children.length > 1 && (
            <div className="sc-subagent-picker">
              <Dropdown
                ariaLabel="Filter subagents"
                value={selected?.id ?? ''}
                onChange={setFilter}
                options={[{ value: '', label: 'All subagents' }, ...children.map((child) => {
                  const provider = getAgentDisplayName(child.agent) ?? child.agent;
                  const name = child.name?.trim();
                  return { value: child.id, label: name || provider, sublabel: name ? provider : child.assignment };
                })]}
              />
            </div>
          )}
          <label className="sc-children-auto-close">
            <input
              type="checkbox"
              checked={autoClose}
              onChange={(event) => autoCloseCompletedSubagents.set(event.currentTarget.checked)}
            />
            Close completed panes automatically
          </label>
        </div>
        {visibleChildren.map((child) => (
          <ChildCard
            key={child.id}
            child={child}
            {...actions}
            onInspect={actions.onInspect ?? ((id) => setInspectedId(id))}
          />
        ))}
      </div>
    </section>
  );
}

export default function StructuredSubagentsPanel({ agent, sessionId }: { agent: string; sessionId: number }) {
  const [children, setChildren] = useState(() => getStructuredSubagents(agent, sessionId));

  useEffect(() => {
    const refresh = () => setChildren(getStructuredSubagents(agent, sessionId));
    refresh();
    const unsubscribeMcp = subscribeStructuredSubagents(sessionId, refresh);
    const unsubscribeProvider = subscribeStructuredChat(agent, refresh);
    return () => {
      unsubscribeMcp();
      unsubscribeProvider();
    };
  }, [agent, sessionId]);

  if (!children.some((child) => isActive(child.status))) return null;

  return (
    <SubagentCards
      children={children}
      onOpen={openStructuredSubagent}
      onCancel={(id) => cancelStructuredSubagent(agent, sessionId, id)}
      onReply={(id, answer) => answerStructuredSubagent(agent, sessionId, id, answer)}
      onClose={closeMcpSubagentPane}
      onRemove={removeMcpSubagent}
    />
  );
}

export function SubagentSpawnReceipts({
  receipts,
  agent,
  sessionId,
  subagents,
}: {
  receipts?: SubagentSpawnReceipt[];
  agent?: string;
  sessionId?: number;
  subagents?: readonly StructuredSubagentSession[];
}) {
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [liveChildren, setLiveChildren] = useState<StructuredSubagentSession[]>(() =>
    agent && sessionId != null ? getStructuredSubagents(agent, sessionId) : [],
  );

  useEffect(() => {
    if (!agent || sessionId == null) return;
    const refresh = () => setLiveChildren(getStructuredSubagents(agent, sessionId));
    refresh();
    const unsubMcp = subscribeStructuredSubagents(sessionId, refresh);
    const unsubProvider = subscribeStructuredChat(agent, refresh);
    return () => {
      unsubMcp();
      unsubProvider();
    };
  }, [agent, sessionId]);

  if (!receipts?.length) return null;
  const byId = new Map<string, StructuredSubagentSession>();
  for (const child of subagents ?? []) byId.set(child.id, child);
  for (const child of liveChildren) byId.set(child.id, child);

  const inspected = inspectedId ? byId.get(inspectedId) ?? null : null;
  const first = receipts[0];
  const agents = [...new Set(receipts.map((receipt) => receipt.agent))].slice(0, 3);
  const multiple = receipts.length > 1;
  return (
    <div className="sc-spawn-receipts" aria-label="Subagent spawn receipts">
      {!multiple && first.command && (
        <>
          <CommandRow text={first.command.text} />
          <CommandOutput text={first.command.output} />
        </>
      )}
      <details className="sc-spawn-receipt">
        <summary title={multiple ? undefined : new Date(first.startedAt).toLocaleString()}>
          {agents.map((a) => (
            <span className="sc-child-icon" key={a} aria-hidden="true">
              <AgentBrandMark command={a} name={null} />
            </span>
          ))}
          <span>{multiple ? `Spawned ${receipts.length} subagents` : 'Spawned subagent'}</span>
          <svg className="sc-spawn-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="m5 6 3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </summary>
        {receipts.map((receipt) => {
          const match = byId.get(receipt.id);
          const duration = match ? formatSubagentDuration(match.startedAt, match.completedAt) : null;
          return (
            <div key={receipt.id} className="sc-spawn-receipt-item">
              {multiple && receipt.command && (
                <>
                  <CommandRow text={receipt.command.text} />
                  <CommandOutput text={receipt.command.output} />
                </>
              )}
              <div className="sc-spawn-receipt-row">
                <p className={multiple ? 'sc-spawn-assignment' : undefined}>
                  {multiple && (
                    <span className="sc-count-icon" aria-hidden="true">
                      <AgentBrandMark command={receipt.agent} name={null} />
                    </span>
                  )}
                  <span>{receipt.assignment}</span>
                </p>
                {match && (
                  <div className="sc-spawn-receipt-actions">
                    <span className={`sc-child-status status-${match.status}`}>
                      {STATUS[match.status]}
                      {duration ? ` · ${duration}` : ''}
                    </span>
                    <button
                      type="button"
                      className="sc-spawn-inspect-btn"
                      onClick={() => setInspectedId((cur) => (cur === match.id ? null : match.id))}
                    >
                      {inspectedId === match.id ? 'Hide' : 'Inspect'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </details>
      {inspected && (
        <SubagentDrilldown
          child={inspected}
          onClose={() => setInspectedId(null)}
          onOpen={openStructuredSubagent}
          onCancel={agent && sessionId != null ? (id) => cancelStructuredSubagent(agent, sessionId, id) : undefined}
          onReply={agent && sessionId != null ? (id, answer) => answerStructuredSubagent(agent, sessionId, id, answer) : undefined}
        />
      )}
    </div>
  );
}
