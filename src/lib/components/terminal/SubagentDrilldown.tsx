import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { Button } from '$lib/components/ui/button';
import { Input } from '$lib/components/ui/input';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import type { StructuredSubagentSession } from '$lib/services/structured-chat/provider';
import {
  getStructuredChat,
  subscribeStructuredChat,
} from '$lib/services/structured-chat/registry';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { get } from '$lib/stores/storeCompat';
import { showToast } from '$lib/stores/notification';
import { getAgentDisplayName } from '$lib/stores/terminal';
import './SubagentDrilldown.css';

const STATUS_LABEL: Record<StructuredSubagentSession['status'], string> = {
  starting: 'Starting',
  running: 'Working',
  'needs-input': 'Needs input',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  exited: 'Exited',
  lost: 'Disconnected',
};

function isActiveStatus(status: StructuredSubagentSession['status']): boolean {
  return status === 'starting' || status === 'running' || status === 'needs-input';
}

export function formatSubagentDuration(startedAt: number, completedAt?: number, now = Date.now()): string | null {
  if (!startedAt || startedAt <= 0) return null;
  const end = completedAt && completedAt >= startedAt ? completedAt : now;
  const seconds = Math.max(0, Math.floor((end - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${minutes}m ${rem}s` : `${minutes}m`;
}

export interface SubagentDrilldownProps {
  child: StructuredSubagentSession;
  onClose: () => void;
  onOpen?: (subagentId: string, event?: { ctrlKey: boolean; metaKey: boolean; button: number }) => void;
  onCancel?: (subagentId: string) => Promise<void>;
  onReply?: (subagentId: string, answer: string) => Promise<void>;
}

export default function SubagentDrilldown({
  child,
  onClose,
  onOpen,
  onCancel,
  onReply,
}: SubagentDrilldownProps) {
  const [pending, setPending] = useState<'reply' | 'cancel' | null>(null);
  const [liveItems, setLiveItems] = useState<TerminalChatItem[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const questionId = useId();

  const provider = getAgentDisplayName(child.agent) ?? child.agent;
  const name = child.name?.trim() || provider;
  const active = isActiveStatus(child.status);
  const canOpen = Boolean(onOpen && child.childSessionId != null);
  const openLabel = child.view === 'terminal' ? 'Open terminal' : child.view === 'chat' ? 'Open side chat' : 'Open pane';

  // Tick elapsed timer once per second while the subagent is running.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  // Escape closes the drill-down cleanly.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // Subscribe to a live Spacron structured child's transcript when available.
  useEffect(() => {
    const paneId = child.childSessionId;
    if (paneId == null || child.view !== 'chat') {
      setLiveItems([]);
      return;
    }
    const childAgent = get(structuredChatPanes)[paneId];
    if (!childAgent) {
      setLiveItems([]);
      return;
    }
    const sync = () => {
      const state = getStructuredChat(childAgent, paneId);
      setLiveItems(state?.items?.slice() ?? []);
    };
    sync();
    return subscribeStructuredChat(childAgent, sync);
  }, [child.childSessionId, child.view]);

  const transcriptItems = useMemo(
    () => (liveItems.length > 0 ? liveItems : (child.items ?? [])),
    [liveItems, child.items],
  );

  const duration = formatSubagentDuration(child.startedAt, child.completedAt, now);
  const logEntries = child.log ?? [];

  // Avoid duplicating final output if it already matches the last assistant message in the live transcript.
  const lastAssistantText = useMemo(() => {
    for (let i = transcriptItems.length - 1; i >= 0; i -= 1) {
      if (transcriptItems[i].kind === 'assistant' && transcriptItems[i].text.trim()) {
        return transcriptItems[i].text.trim();
      }
    }
    return null;
  }, [transcriptItems]);
  const showSeparateOutput = Boolean(
    child.output?.trim()
    && (!lastAssistantText || lastAssistantText !== child.output.trim()),
  );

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

  function submitReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onReply) return;
    const form = event.currentTarget;
    const text = String(new FormData(form).get('reply') ?? '').trim();
    if (!text) return;
    void act('reply', async () => {
      await onReply(child.id, text);
      form.reset();
    });
  }

  return (
    <section className="sc-drilldown" role="region" aria-label={`Subagent inspector: ${name}`}>
      <header className="sc-drilldown-head">
        <button
          type="button"
          className="sc-drilldown-back"
          onClick={onClose}
          aria-label="Back to parent chat"
          title="Back to parent chat (Esc)"
        >
          ← Back
        </button>
        <span className="sc-child-icon" aria-hidden="true">
          <AgentBrandMark command={child.agent} name={provider} />
        </span>
        <div className="sc-drilldown-title">
          <strong title={name}>{name}</strong>
          <div className="sc-drilldown-meta">
            {name !== provider && <span>{provider}</span>}
            {child.model && <span title={child.model}>{child.model}</span>}
            <span>{child.origin === 'native' ? 'Native subagent' : 'Spacron subagent'}</span>
            {child.branch && <span title={child.branch}>{child.branch}</span>}
            {duration && <span>{duration}</span>}
          </div>
        </div>
        <span className={`sc-child-status status-${child.status}`}>{STATUS_LABEL[child.status]}</span>
        <div className="sc-drilldown-actions">
          {active && onCancel && (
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
          {canOpen && onOpen && (
            <Button
              type="button"
              size="sm"
              disabled={pending !== null}
              onClick={(event) => onOpen(child.id, event)}
              onAuxClick={(event) => { if (event.button === 1) onOpen(child.id, event); }}
            >
              {openLabel}
            </Button>
          )}
        </div>
      </header>

      <div className="sc-drilldown-body">
        {child.assignment.trim() && (
          <div className="sc-drilldown-section">
            <div className="sc-drilldown-section-title">Assignment</div>
            <p className="sc-drilldown-assignment">{child.assignment}</p>
          </div>
        )}

        {child.exit?.detail && (
          <div className="sc-drilldown-section">
            <div className="sc-drilldown-section-title">Status detail</div>
            <p className="sc-drilldown-exit">{child.exit.detail}</p>
          </div>
        )}

        {transcriptItems.length > 0 && (
          <div className="sc-drilldown-section">
            <div className="sc-drilldown-section-title">
              Transcript <span className="sc-child-event-count">{transcriptItems.length}</span>
            </div>
            <div className="sc-drilldown-transcript">
              {transcriptItems.map((item, idx) => (
                <div key={item.id || idx} className={`sc-drilldown-item kind-${item.kind}`}>
                  <div className="sc-drilldown-item-head">
                    <span className="sc-drilldown-item-role">
                      {item.kind === 'tool'
                        ? (item.toolName || 'Tool')
                        : item.kind === 'assistant'
                          ? name
                          : item.kind === 'user'
                            ? 'Prompt'
                            : item.kind}
                    </span>
                    {item.time && <time>{new Date(item.time).toLocaleTimeString()}</time>}
                  </div>
                  {item.kind === 'tool' ? (
                    <details className="sc-drilldown-tool">
                      <summary>{item.toolInput || item.text || item.toolName || 'Tool call'}</summary>
                      {item.toolOutput && <pre>{item.toolOutput}</pre>}
                    </details>
                  ) : (
                    <pre className="sc-drilldown-item-text">{item.text}</pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {showSeparateOutput && (
          <div className="sc-drilldown-section">
            <div className="sc-drilldown-section-title">Output</div>
            <pre className="sc-drilldown-output">{child.output}</pre>
          </div>
        )}

        {logEntries.length > 0 && (
          <div className="sc-drilldown-section">
            <div className="sc-drilldown-section-title">
              Activity timeline <span className="sc-child-event-count">{logEntries.length}</span>
            </div>
            <ol className="sc-drilldown-log">
              {logEntries.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <time>{new Date(entry.at).toLocaleTimeString()}</time>
                  <span className="sc-drilldown-log-kind">{entry.kind}</span>
                  <span>{entry.text || entry.kind}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {!transcriptItems.length && !showSeparateOutput && !logEntries.length && (
          <p className="sc-drilldown-empty">
            {active ? 'Waiting for subagent output…' : 'No transcript or activity was recorded for this subagent.'}
          </p>
        )}

        {child.status === 'needs-input' && onReply && (
          <form className="sc-child-reply sc-drilldown-reply" onSubmit={submitReply}>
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
    </section>
  );
}
