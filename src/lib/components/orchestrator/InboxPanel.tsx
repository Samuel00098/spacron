import { setActiveView } from '$lib/stores/layout';
import { verificationResults } from '$lib/stores/runVerify';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { activeProject, projects, setActiveProject } from '$lib/stores/workspace';
import { useStore } from '$lib/react/useStore';
import { chatMessages, orchestratorTasks, sessionIsRunning } from '$lib/stores/orchestrator';
import { setActiveSession } from '$lib/stores/terminal';
import { mailbox, getMailboxCards } from '$lib/services/orchestrator/mailbox';
import {
  inboxState,
  isInboxOpen,
  closeInbox,
  getReadIds,
  getClearedIds,
  getClearedBefore,
  markRead,
  markAllRead,
  clearInbox,
  clearAllInbox,
  mergeInboxEntries,
  countUnread,
  formatAgentIdentity,
  type InboxEntry,
} from '$lib/services/orchestrator/inbox';
import {
  agentUpdates,
  agentUpdateNotices,
  agentUpdateInboxEntries,
  markAgentUpdateNoticesRead,
  clearAgentUpdateNotices,
  commandOfUpdateEntry,
  installAgentUpdate,
  updateFor,
} from '$lib/stores/agentUpdates';
import { bugProofs, loadBugProofs } from '$lib/stores/bugProofs';
import { proofInboxEntries } from '$lib/services/bug-proof';
import BugProofCard from '$lib/components/bug/BugProofCard';
import StatusIcon, { type StatusIconKind } from './statusIcons';
import JevNeedsInputTag from './JevNeedsInputTag';
import './InboxPanel.css';

/** How many entries the list holds. Older traffic ages out of the mailbox log anyway. */
const MAX_ENTRIES = 40;

/** Maps an inbox status to its line-icon glyph and colour role (CSS class). */
const STATUS_ICON: Record<string, { kind: StatusIconKind; cls: string }> = {
  done: { kind: 'done', cls: 'ok' },
  failed: { kind: 'failed', cls: 'bad' },
  blocked: { kind: 'blocked', cls: 'warn' },
  report: { kind: 'report', cls: 'info' },
  handoff: { kind: 'handoff', cls: 'accent' },
  ask: { kind: 'ask', cls: 'warn' },
  update: { kind: 'update', cls: 'accent' },
  proof: { kind: 'report', cls: 'ok' },
};

function relativeTime(ts: number, now: number): string {
  const mins = Math.floor(Math.max(0, now - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * The exact moment, for the expanded row — "2h ago" stops being enough once you
 * are actually reading the thing.
 */
function absoluteTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString();
  }
}

function formatSecs(s: number | null | undefined): string {
  if (s == null) return '';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * What the expanded row calls this entry's status. Worded the same way as the
 * floating card's `completionVerb` on purpose — a card and its inbox row are the
 * same event, and calling it "finished" in one place and "done" in the other
 * makes them look like two things. Defined locally rather than imported so this
 * panel doesn't pull in the notification stack for one string.
 */
function statusLabel(entry: InboxEntry): string {
  switch (entry.status) {
    case 'failed':
      return 'Failed';
    case 'blocked':
      return 'Needs input';
    case 'handoff':
      return 'Handoff';
    case 'ask':
      return 'Question';
    case 'report':
      return 'Report';
    case 'update':
      return 'Update available';
    case 'proof':
      return entry.proof?.outcome === 'passed' ? 'Fix verified' : 'Fix not verified';
    case 'done':
      if (entry.detail.endedBy === 'inferred') return 'Went quiet';
      if (entry.detail.endedBy === 'exit') return 'Exited';
      return 'Finished';
    default:
      return 'Update';
  }
}

/** The whole entry as plain text, for the expanded row's copy button. */
function copyText(entry: InboxEntry): string {
  if (entry.kind === 'proof' && entry.proof) {
    const proof = entry.proof;
    return [
      `${formatAgentIdentity(entry.agentName, entry.agentType)}: ${entry.title}`,
      absoluteTime(entry.ts),
      '',
      `Expected: ${proof.expected.value}`,
      `Result: ${proof.outcome === 'passed' ? 'Passed' : 'Failed'}`,
      `Actual: ${proof.after.assertion?.actual || '(empty)'}`,
      `Checkout: ${proof.checkout}`,
      `Revision: ${proof.revision?.head ?? 'unknown'}`,
      `Fingerprint: ${proof.revision?.fingerprint ?? 'unknown'}`,
    ].join('\n');
  }
  const { reason, summary } = entry.detail;
  const parts = [`${formatAgentIdentity(entry.agentName, entry.agentType)}: ${entry.title}`, absoluteTime(entry.ts)];
  if (entry.kind === 'mail' || entry.kind === 'update') {
    parts.push('', entry.body);
    if (entry.detail.nextStep) parts.push('', `What to do: ${entry.detail.nextStep}`);
    if (entry.detail.technical) parts.push('', 'Details:', entry.detail.technical);
  } else {
    if (reason) parts.push('', reason);
    if (summary && summary !== reason) parts.push('', `Recap: ${summary}`);
    if (!reason && !summary) parts.push('', entry.body);
  }
  return parts.join('\n');
}

/**
 * The agent inbox — every completion and actionable mailbox card the project has
 * produced, newest first, with unread state that survives a restart.
 *
 * This exists because the notification stack is transient by design: a finished
 * agent's card clears itself after ten seconds, so looking away loses it. The
 * stack stays the "right now" surface; this is the queue behind it. The two read
 * the same underlying data — see `inbox.ts`, which stores read/dismissed flags
 * and nothing else.
 *
 * A row has two states. Collapsed it is a scan line: who, what, and two clamped
 * lines of the message. Clicking opens it in place — the message in full, the
 * agent's own words alongside the AI recap, when it happened and how long it
 * ran, and a jump to its terminal while the session is still alive. One row is
 * open at a time: the popover is 420px tall, and letting every row open turns
 * the queue into a scroll.
 */
export default function InboxPanel() {
  const open = useStore(isInboxOpen);
  const project = useStore(activeProject);
  const knownProjects = useStore(projects);
  const projectId = project?.id ?? '';

  // Subscribe to every source so the list stays live while it's open.
  const allMail = useStore(mailbox);
  const allChat = useStore(chatMessages);
  const inbox = useStore(inboxState);
  const tasks = useStore(orchestratorTasks);
  const checks = useStore(verificationResults);
  const updates = useStore(agentUpdates);
  const updateNotices = useStore(agentUpdateNotices);
  const proofsByProject = useStore(bugProofs);

  const panelRef = useRef<HTMLDivElement>(null);
  /** The one open row, by entry id. Session state, never persisted: an inbox
   *  that reopens with a row already open hides the rows above it. */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    for (const project of knownProjects.values()) {
      void loadBugProofs(project.id, project.root_path);
    }
  }, [knownProjects]);

  const allEntries = useMemo<InboxEntry[]>(() => {
    const projectIds = new Set([
      ...knownProjects.keys(),
      ...Object.keys(allChat),
      ...Object.keys(allMail),
      ...Object.keys(proofsByProject),
    ]);
    const combined = [...projectIds].flatMap((id) => {
      if (!inbox[id]) return [];
      const cards = getMailboxCards(id, { limit: Infinity, actionableOnly: true, includeSeen: true });
      const completions = (allChat[id] ?? []).filter((message) => message.completion);
      const proofs = proofInboxEntries(
        proofsByProject[id] ?? [],
        getReadIds(id),
        getClearedIds(id),
        getClearedBefore(id),
      );
      return [
        ...mergeInboxEntries(cards, completions, getReadIds(id), getClearedIds(id), getClearedBefore(id)),
        ...proofs,
      ].map((entry) => ({ ...entry, projectId: id }));
    });
    const entries = [...combined, ...agentUpdateInboxEntries(updates, updateNotices)]
      .sort((a, b) => b.ts - a.ts);
    return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allMail, allChat, inbox, knownProjects, updates, updateNotices, proofsByProject]);

  const entries = useMemo(() => allEntries.slice(0, MAX_ENTRIES), [allEntries]);
  const unread = countUnread(entries);

  // Close on Escape and on a click outside. Deliberately not `useModalFocus`:
  // this is a popover, not a modal — it must not trap Tab or suppress the app's
  // shortcuts while it's showing.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeInbox();
      }
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (panelRef.current?.contains(target ?? null)) return;
      // The titlebar bell toggles on its own click; ignoring it here stops the
      // two handlers from cancelling each other out into a no-op.
      if (target instanceof Element && target.closest('[data-inbox-toggle]')) return;
      closeInbox();
    }
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  // A closed panel forgets which row was open, so the inbox always reopens as a
  // plain queue rather than mid-read.
  useEffect(() => {
    if (!open) {
      setExpandedId(null);
      setCopiedId(null);
    }
  }, [open]);

  useEffect(() => {
    setExpandedId(null);
  }, [projectId]);

  // An entry cleared while it was open must not leave a dangling id behind — the
  // next row to carry that id would open by itself.
  useEffect(() => {
    if (expandedId && !entries.some((e) => e.id === expandedId)) setExpandedId(null);
  }, [entries, expandedId]);

  // Opening the bottom row would otherwise expand it below the fold, leaving the
  // user looking at the row they clicked and none of what it said.
  useEffect(() => {
    if (!expandedId) return;
    const el = panelRef.current?.querySelector(`[data-entry-id="${CSS.escape(expandedId)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [expandedId]);

  const handleMarkAll = useCallback(() => {
    for (const id of new Set(allEntries.map((entry) => entry.projectId).filter(Boolean))) {
      markAllRead(id!, allEntries.filter((entry) => entry.projectId === id));
    }
    markAgentUpdateNoticesRead(allEntries.map((e) => e.id));
  }, [projectId, allEntries]);

  const handleClearAll = useCallback(() => {
    for (const id of new Set(allEntries.map((entry) => entry.projectId).filter(Boolean))) {
      clearAllInbox(id!, allEntries.filter((entry) => entry.projectId === id).map((entry) => entry.id));
    }
    clearAgentUpdateNotices([
      ...allEntries.map((e) => e.id),
      ...agentUpdateInboxEntries(updates, updateNotices).map((e) => e.id),
    ]);
  }, [projectId, allEntries, updates, updateNotices]);

  const handleClearEntry = useCallback(
    (e: React.MouseEvent, id: string) => {
      e.stopPropagation();
      const owner = entries.find((entry) => entry.id === id)?.projectId;
      if (owner) clearInbox(owner, [id]);
      clearAgentUpdateNotices([id]);
    },
    [entries],
  );

  // Opening a row is the deliberate act that marks it read — the same bar the
  // rest of the feature holds to (see inbox.ts on read vs dismissed). Closing
  // one again is not, so that direction only toggles.
  const handleToggle = useCallback(
    (id: string) => {
      setExpandedId((current) => {
        if (current === id) return null;
        const owner = entries.find((entry) => entry.id === id)?.projectId;
        if (owner) markRead(owner, [id]);
        markAgentUpdateNoticesRead([id]);
        return id;
      });
    },
    [entries],
  );

  const handleCopy = useCallback((entry: InboxEntry) => {
    void navigator.clipboard?.writeText(copyText(entry)).then(
      () => setCopiedId(entry.id),
      // A clipboard the browser refuses is not worth an error state; the button
      // simply doesn't confirm.
      () => undefined,
    );
  }, []);

  useEffect(() => {
    if (!copiedId) return;
    const t = setTimeout(() => setCopiedId(null), 1600);
    return () => clearTimeout(t);
  }, [copiedId]);

  /**
   * "Show terminal", when the agent's session is still alive — the same gate the
   * floating completion card uses. Returns undefined when there is nothing to
   * show, so the button isn't rendered at all rather than appearing and failing.
   */
  const showTerminal = useCallback(
    (entry: InboxEntry): (() => void) | undefined => {
      const taskId = entry.detail.taskId;
      if (!taskId) return undefined;
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return undefined;
      const sid = task.assignedSessionId ?? task.lastSessionId ?? null;
      if (sid == null || !sessionIsRunning(task.projectId, sid)) return undefined;
      return () => {
        const owner = knownProjects.get(task.projectId);
        if (owner) setActiveProject(owner);
        setActiveSession(sid);
        closeInbox();
      };
    },
    [tasks, knownProjects],
  );

  /** "Update now" for an update row whose update is still pending. */
  const updateAction = (entry: InboxEntry): { busy: boolean; run: () => void } | undefined => {
    if (entry.kind !== 'update') return undefined;
    const command = commandOfUpdateEntry(entry.id);
    if (!command || !updateFor(updates, command)) return undefined;
    return {
      busy: updates.updating.includes(command),
      run: () => void installAgentUpdate(command),
    };
  };

  if (!open) return null;

  const now = Date.now();

  return (
    <div className="inbox-panel" ref={panelRef} role="dialog" aria-label="Agent inbox">
      <header className="inbox-head">
        <span className="inbox-head-left">
          <span className="inbox-icon">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
              <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
            </svg>
          </span>
          <span className="inbox-title">Inbox</span>
          {unread > 0 && <span className="inbox-head-count">{unread} unread</span>}
        </span>
        <div className="inbox-head-actions">
          {unread > 0 && (
            <button className="inbox-mark-all" onClick={handleMarkAll}>
              Mark all read
            </button>
          )}
          {entries.length > 0 && (
            <button className="inbox-clear-all" onClick={handleClearAll} title="Clear inbox">
              Clear
            </button>
          )}
          <button className="inbox-close" onClick={closeInbox} aria-label="Close inbox" title="Close">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      <div className="inbox-project-context" title="Messages from all projects">
        <span>All projects</span>
        <span>Includes app updates</span>
      </div>

      {entries.length === 0 ? (
        <p className="inbox-empty">
          Nothing yet. Finished agents and anything needing your decision will collect here.
        </p>
      ) : (
        <ul className="inbox-list">
          {entries.map((entry) => {
            const expanded = expandedId === entry.id;
            return (
              <li key={entry.id} className="inbox-item">
                <div
                  className={`inbox-row${entry.read ? '' : ' unread'}${entry.actionable ? ' actionable' : ''}${expanded ? ' expanded' : ''}`}
                  data-entry-id={entry.id}
                >
                  <button
                    className="inbox-row-trigger"
                    onClick={() => handleToggle(entry.id)}
                    aria-expanded={expanded}
                    aria-controls={`inbox-detail-${entry.id}`}
                  >
                    <span
                      className={`inbox-row-glyph ${STATUS_ICON[entry.status]?.cls ?? 'muted'}`}
                      aria-hidden="true"
                    >
                      {STATUS_ICON[entry.status] ? (
                        <StatusIcon kind={STATUS_ICON[entry.status].kind} />
                      ) : (
                        <span className="inbox-row-fallback" />
                      )}
                    </span>
                    <span className="inbox-row-body">
                      <span className="inbox-row-head">
                        {/* Leading marker rather than a corner dot: the row's
                            right edge is the chevron's, and the clear button's
                            on hover. */}
                        {!entry.read && <span className="inbox-row-dot" aria-label="Unread" />}
                        <span className="inbox-row-agent">
                          {formatAgentIdentity(entry.agentName, entry.agentType)}
                        </span>
                        <span className="inbox-row-time">{relativeTime(entry.ts, now)}</span>
                      </span>
                      <span className="inbox-row-project">{entry.projectId ? knownProjects.get(entry.projectId)?.name ?? 'Project' : 'App update'}</span>
                      <span className="inbox-row-title">{entry.title}</span>
                      {/* Hidden while open: the detail below carries the same
                          message in full, and two copies read as a stutter. */}
                      {entry.body && !expanded && <span className="inbox-row-text">{entry.body}</span>}
                    </span>
                    <span className="inbox-row-chevron" aria-hidden="true">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </span>
                  </button>

                  <button
                    className="inbox-row-clear"
                    onClick={(e) => handleClearEntry(e, entry.id)}
                    aria-label="Clear entry"
                    title="Clear item"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>

                  {expanded && (
                    <InboxRowDetail
                      entry={entry}
                      copied={copiedId === entry.id}
                      onCopy={() => handleCopy(entry)}
                      onShow={showTerminal(entry)}
                      update={updateAction(entry)}
                      verification={entry.projectId ? checks[entry.projectId] : undefined}
                      onVerify={entry.projectId && knownProjects.has(entry.projectId) ? () => {
                        setActiveProject(knownProjects.get(entry.projectId!)!);
                        setActiveView('preview');
                        closeInbox();
                      } : undefined}
                      onReview={entry.projectId && knownProjects.has(entry.projectId) ? () => {
                        setActiveProject(knownProjects.get(entry.projectId!)!);
                        setActiveView('review');
                        closeInbox();
                      } : undefined}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * The opened row. Everything here comes from `entry.detail`, which the merge in
 * `inbox.ts` derives fresh from the mailbox log and the chat cards — the panel
 * never keeps a copy of message content of its own.
 */
function InboxRowDetail({
  entry,
  copied,
  onCopy,
  onShow,
  update,
  verification,
  onVerify,
  onReview,
}: {
  entry: InboxEntry;
  copied: boolean;
  onCopy: () => void;
  onShow?: () => void;
  update?: { busy: boolean; run: () => void };
  verification?: import('$lib/stores/runVerify').VerificationResult;
  onVerify?: () => void;
  onReview?: () => void;
}) {
  const { reason, summary, summaryPending, elapsedSec, to, files, worktreeBranch, handover } = entry.detail;
  const elapsed = formatSecs(elapsedSec);
  // A recap that merely echoes the agent's own sentence is not a second thing to
  // read.
  const recap = summary && summary !== reason ? summary : null;
  const said = entry.kind !== 'completion' ? !!entry.body : !!(reason || recap || summaryPending);

  return (
    <div className="inbox-detail" id={`inbox-detail-${entry.id}`}>
      <div className="inbox-detail-meta">
        {entry.agentType && <span className="inbox-detail-fact">{entry.agentType}</span>}
        <span className={`inbox-detail-chip ${STATUS_ICON[entry.status]?.cls ?? 'muted'}`}>
          {statusLabel(entry)}
        </span>
        {entry.status === 'blocked' && reason && <JevNeedsInputTag reason={reason} />}
        {elapsed && <span className="inbox-detail-fact">ran {elapsed}</span>}
        <span className="inbox-detail-fact">{absoluteTime(entry.ts)}</span>
      </div>

      {entry.proof && (
        <BugProofCard proof={entry.proof} />
      )}
      {entry.kind === 'proof' ? (
        <p className="inbox-detail-message">{entry.body}</p>
      ) : entry.kind !== 'completion' ? (
        <>
          <p className="inbox-detail-message">{entry.body}</p>
          {entry.detail.nextStep && (
            <div className="inbox-detail-block">
              <span className="inbox-detail-label">What to do</span>
              <p className="inbox-detail-message">{entry.detail.nextStep}</p>
            </div>
          )}
          {entry.detail.technical && (
            <details className="inbox-detail-technical">
              <summary>Technical details</summary>
              <pre className="inbox-detail-message muted mono">{entry.detail.technical}</pre>
            </details>
          )}
        </>
      ) : (
        <>
          {reason && <p className="inbox-detail-message">{reason}</p>}
          {summaryPending ? (
            <p className="inbox-detail-pending">Summarising what it did…</p>
          ) : recap ? (
            <div className="inbox-detail-block">
              <span className="inbox-detail-label">Recap</span>
              <p className="inbox-detail-message muted">{recap}</p>
            </div>
          ) : null}
          {/* Work that moved between agents. Its own block, below the recap,
              because it is a different kind of claim: the recap is what a model
              made of the transcript, this is what Spacron observed. */}
          {handover && (
            <div className="inbox-detail-block">
              <span className="inbox-detail-label">Handed over</span>
              <p className="inbox-detail-message muted">{handover}</p>
            </div>
          )}
          {/* Nothing was said at all — show the fallback sentence rather than an
              opened row that is emptier than the collapsed one. */}
          {!said && <p className="inbox-detail-message muted">{entry.body}</p>}
        </>
      )}

      {(to || worktreeBranch || (files && files.length > 0)) && (
        <dl className="inbox-detail-fields">
          {to && (
            <>
              <dt>To</dt>
              <dd>{to}</dd>
            </>
          )}
          {worktreeBranch && (
            <>
              <dt>Branch</dt>
              <dd className="mono">{worktreeBranch}</dd>
            </>
          )}
          {files && files.length > 0 && (
            <>
              <dt>Files</dt>
              <dd className="mono">{files.join(', ')}</dd>
            </>
          )}
        </dl>
      )}

      {entry.kind === 'completion' && <p className="inbox-detail-message muted">
        {verification && verification.startedAt >= entry.ts
          ? `Check ${verification.exitCode === 0 ? 'passed' : verification.exitCode === null ? 'incomplete' : 'failed'} ? ${verification.command} ? exit ${verification.exitCode ?? 'unavailable'}`
          : 'No check recorded after this completion.'}
      </p>}
      <div className="inbox-detail-actions">
        {entry.kind === 'completion' && onVerify && <button className="inbox-detail-action" onClick={onVerify}>Run &amp; Verify</button>}
        {entry.kind === 'completion' && onReview && <button className="inbox-detail-action" onClick={onReview}>Review changes</button>}

        {onShow && (
          <button className="inbox-detail-action" onClick={onShow}>
            Show terminal
          </button>
        )}
        {update && (
          <button className="inbox-detail-action" onClick={update.run} disabled={update.busy}>
            {update.busy ? 'Updating…' : entry.status === 'failed' ? 'Try again' : 'Update now'}
          </button>
        )}
        <button className="inbox-detail-action" onClick={onCopy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}
