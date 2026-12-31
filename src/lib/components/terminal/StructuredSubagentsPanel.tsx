import { useEffect, useId, useState, type FormEvent } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import Dropdown from '$lib/components/shared/Dropdown';
import { Button } from '$lib/components/ui/button';
import { Input } from '$lib/components/ui/input';
import { useStore } from '$lib/react/useStore';
import type { StructuredSubagentSession } from '$lib/services/structured-chat/provider';
import { autoCloseCompletedSubagents } from '$lib/services/structured-chat/subagent-pane-policy';
import { closeMcpSubagentPane, removeMcpSubagent } from '$lib/services/structured-chat/mcp-subagents';
import { deriveSubagentTitle } from '$lib/services/structured-chat/subagent-title';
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

function singleLineTask(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** A longer list shows its first few rows, plus any that still need watching. */
const MAX_ROWS = 6;
const COLLAPSED_ROWS = 5;

/** A provider's replayed history has no real times, so an instant run has none to show. */
function spawnDuration(child: StructuredSubagentSession, native?: boolean): string | null {
  if (native && child.completedAt && child.completedAt - child.startedAt < 1000) return null;
  return formatSubagentDuration(child.startedAt, child.completedAt);
}

/** Why a subagent ended without finishing, on one line; null when it did not, or nothing is known. */
export function spawnFailureReason(child: Pick<StructuredSubagentSession, 'status' | 'exit' | 'output'>): string | null {
  if (child.status !== 'failed' && child.status !== 'lost' && child.status !== 'exited') return null;
  const said = child.exit?.detail?.trim() || (child.status === 'failed' ? child.output?.trim() : '');
  const line = said?.split('\n').map((part) => part.trim()).find(Boolean)
    ?? (child.exit?.code != null && child.exit.code !== 0 ? `Exit code ${child.exit.code}` : '');
  if (!line) return null;
  return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

/** One line for the whole group. The time is left out when the runs did not overlap. */
function spawnSummary(total: number, children: StructuredSubagentSession[]): string {
  const active = children.filter((child) => isActive(child.status)).length;
  if (active > 0) return active === total ? `${total} subagents working` : `${active} of ${total} subagents working`;
  if (children.some((child) => child.status !== 'completed')) return `${total} subagents ended`;
  const finished = `${total} subagents finished`;
  if (children.length !== total) return finished;
  const runs = [...children].sort((a, b) => a.startedAt - b.startedAt);
  let end = 0;
  for (const [index, run] of runs.entries()) {
    if (!run.startedAt || !run.completedAt || (index > 0 && run.startedAt > end)) return finished;
    end = Math.max(end, run.completedAt);
  }
  const duration = end - runs[0].startedAt < 1000 ? null : formatSubagentDuration(runs[0].startedAt, end);
  return duration ? `${finished} in ${duration}` : finished;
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
  const [showAll, setShowAll] = useState(false);
  const [, setTick] = useState(0);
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

  const byId = new Map<string, StructuredSubagentSession>();
  for (const child of subagents ?? []) byId.set(child.id, child);
  for (const child of liveChildren) byId.set(child.id, child);

  const hasActive = Boolean(
    receipts?.some((receipt) => {
      const match = byId.get(receipt.id);
      return match ? isActive(match.status) : false;
    }),
  );

  useEffect(() => {
    if (!hasActive) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [hasActive]);

  if (!receipts?.length) return null;

  const inspected = inspectedId ? byId.get(inspectedId) ?? null : null;

  const grouped = receipts.length > 1;
  const matched = receipts.flatMap((receipt) => byId.get(receipt.id) ?? []);
  const collapsible = receipts.length > MAX_ROWS;
  const shown = !collapsible || showAll ? receipts : receipts.filter((receipt, index) => {
    const status = byId.get(receipt.id)?.status;
    return index < COLLAPSED_ROWS || status === 'needs-input' || status === 'failed';
  });
  const hiddenCount = receipts.length - shown.length;

  return (
    <div className="sc-spawn-receipts" role="group" aria-label="Subagents">
      {grouped && <div className="sc-spawn-summary">{spawnSummary(receipts.length, matched)}</div>}
      <div className="sc-spawn-lines" data-grouped={grouped}>
      {shown.map((receipt) => {
        const match = byId.get(receipt.id);
        const status = match?.status ?? 'completed';
        const duration = match ? spawnDuration(match, receipt.native) : null;
        const rawAssignment = singleLineTask(receipt.assignment || match?.assignment || '');
        const displayAgent = getAgentDisplayName(receipt.agent) || receipt.agent;
        const threadTitle =
          match?.title?.trim()
          || receipt.title?.trim()
          || deriveSubagentTitle(rawAssignment, displayAgent)
          || displayAgent;
        const working = status === 'starting' || status === 'running';
        const statusNote = working || status === 'completed'
          ? null
          : status === 'needs-input' ? 'Needs your input' : STATUS[status];
        const reason = match ? spawnFailureReason(match) : null;
        return (
          <button
            key={receipt.id}
            type="button"
            className={`sc-spawn-line status-${status}`}
            title={[rawAssignment ? `${threadTitle} (${displayAgent}) — ${rawAssignment}` : `${threadTitle} (${displayAgent})`, reason].filter(Boolean).join('\n')}
            onClick={(event) => {
              if (match && match.childSessionId == null) {
                setInspectedId((cur) => (cur === match.id ? null : match.id));
                return;
              }
              if (!match && receipt.native) {
                showToast('The details of this subagent are no longer available.', 'info');
                return;
              }
              openStructuredSubagent(match?.id ?? receipt.id, event);
            }}
            onAuxClick={(event) => {
              if (event.button === 1) openStructuredSubagent(match?.id ?? receipt.id, event);
            }}
          >
            <span className="sc-spawn-line-icon" aria-hidden="true">
              <AgentBrandMark command={receipt.agent} name={null} />
            </span>
            <span className="sc-spawn-line-title">{threadTitle}</span>
            <span className="sc-spawn-line-label">{` ${displayAgent}, ${STATUS[status]} `}</span>
            {statusNote && <span className="sc-spawn-line-note" aria-hidden="true">{statusNote}</span>}
            {reason && <span className="sc-spawn-line-reason">{reason}</span>}
            {duration && status !== 'needs-input' && <span className="sc-spawn-line-time">{duration}</span>}
            <span className="sc-spawn-line-arrow" aria-hidden="true">↗</span>
          </button>
        );
      })}
      {collapsible && (hiddenCount > 0 || showAll) && (
        <button type="button" className="sc-spawn-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Show less' : `Show ${hiddenCount} more`}
        </button>
      )}
      </div>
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
