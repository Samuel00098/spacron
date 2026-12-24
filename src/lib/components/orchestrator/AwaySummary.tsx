import { useEffect, useState } from 'react';
import { get } from '$lib/stores/storeCompat';
import { projects, activeProjectId, switchToProject } from '$lib/stores/workspace';
import { chatMessages, orchestratorTasks, sessionIsRunning } from '$lib/stores/orchestrator';
import { mailbox, getMailboxCards } from '$lib/services/orchestrator/mailbox';
import {
  getClearedBefore, getClearedIds, getReadIds, isInboxOpen, markRead, mergeInboxEntries,
} from '$lib/services/orchestrator/inbox';
import { recordForPane } from '$lib/services/structured-chat/session-store';
import { revealAgentChat, revealAgentView } from '$lib/services/reveal-agent-chat';
import { awaySummaryEnabled } from '$lib/stores/settings';
import { awayEvents, type AwayOutcome } from '$lib/services/away-log';
import { awayDuration, awayHeadline, buildAwayRows, watchAway, type AwayRow } from '$lib/services/away-summary';
import StatusIcon, { type StatusIconKind } from './statusIcons';
import './AwaySummary.css';

/** More than this and the card stops being a glance; the inbox has the rest. */
const MAX_ROWS = 6;
const ICON: Record<AwayOutcome, StatusIconKind> = { needs: 'blocked', failed: 'failed', done: 'done' };
const LABEL: Record<AwayOutcome, string> = { needs: 'Needs your answer', failed: 'Failed', done: 'Finished' };

function inboxEntries() {
  const chat = get(chatMessages);
  const ids = new Set([...get(projects).keys(), ...Object.keys(chat), ...Object.keys(get(mailbox))]);
  return [...ids].flatMap((id) => mergeInboxEntries(
    getMailboxCards(id, { limit: 100, actionableOnly: true, includeSeen: true }),
    (chat[id] ?? []).filter((message) => message.completion),
    getReadIds(id),
    getClearedIds(id),
    getClearedBefore(id),
  ).map((entry) => ({ ...entry, projectId: id })));
}

function paneForTask(taskId: string): number | null {
  const task = get(orchestratorTasks).find((candidate) => candidate.id === taskId);
  const sessionId = task?.assignedSessionId ?? task?.lastSessionId ?? null;
  return task && sessionId != null && sessionIsRunning(task.projectId, sessionId) ? sessionId : null;
}

/** "While you were away": what every agent, in every project, finished or got stuck on. */
export default function AwaySummary() {
  const [summary, setSummary] = useState<{ rows: AwayRow[]; away: number } | null>(null);

  useEffect(() => watchAway((since, until) => {
    if (!get(awaySummaryEnabled)) return;
    const rows = buildAwayRows(awayEvents(), inboxEntries(), since, until, paneForTask);
    if (rows.length) setSummary({ rows, away: until - since });
  }), []);

  if (!summary) return null;
  const { rows, away } = summary;
  const shown = rows.slice(0, MAX_ROWS);
  const close = () => setSummary(null);
  const openInbox = () => {
    close();
    isInboxOpen.set(true);
  };

  const open = (row: AwayRow) => {
    if (row.projectId) markRead(row.projectId, row.inboxIds);
    const left = rows.filter((other) => other.key !== row.key);
    setSummary(left.length ? { rows: left, away } : null);
    if (row.paneId != null) {
      if (recordForPane(row.paneId)) void revealAgentChat(row.paneId);
      else void revealAgentView(row.paneId, row.projectId);
      return;
    }
    // Its terminal is gone, so the inbox is where the rest of the story is.
    if (row.projectId && get(projects).has(row.projectId) && get(activeProjectId) !== row.projectId) switchToProject(row.projectId);
    isInboxOpen.set(true);
  };

  return (
    <section className="away-summary" role="status" aria-label="While you were away">
      <header className="away-summary-head">
        <div>
          <div className="away-summary-title">While you were away</div>
          <div className="away-summary-sub">{awayDuration(away)} · {awayHeadline(rows)}</div>
        </div>
        <button type="button" className="away-summary-close" onClick={close} aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>
      <ul className="away-summary-list">
        {shown.map((row) => {
          const project = row.projectId ? get(projects).get(row.projectId)?.name : null;
          return (
            <li key={row.key}>
              <button type="button" className="away-summary-row" onClick={() => open(row)}>
                <span className={`away-summary-icon ${row.outcome}`} title={LABEL[row.outcome]}>
                  <StatusIcon kind={ICON[row.outcome]} size={16} />
                </span>
                <span className="away-summary-text">
                  <span className="away-summary-name">{row.title || row.agentName}</span>
                  <span className="away-summary-sub">
                    {[LABEL[row.outcome], row.title && row.title !== row.agentName ? row.agentName : null, project].filter(Boolean).join(' · ')}
                  </span>
                  {row.detail && <span className="away-summary-detail">{row.detail}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > shown.length && (
        <button type="button" className="away-summary-more" onClick={openInbox}>
          {rows.length - shown.length} more in the inbox
        </button>
      )}
    </section>
  );
}
