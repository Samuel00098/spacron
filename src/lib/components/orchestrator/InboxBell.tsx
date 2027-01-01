import { useEffect, useMemo } from 'react';
import { projects } from '$lib/stores/workspace';
import { useStore } from '$lib/react/useStore';
import { chatMessages } from '$lib/stores/orchestrator';
import { mailbox, getMailboxCards } from '$lib/services/orchestrator/mailbox';
import {
  inboxState,
  toggleInbox,
  getReadIds,
  getClearedIds,
  getClearedBefore,
  mergeInboxEntries,
  countUnread,
} from '$lib/services/orchestrator/inbox';
import { bugProofs, loadBugProofs } from '$lib/stores/bugProofs';
import { proofInboxEntries } from '$lib/services/bug-proof';
import { agentUpdates, agentUpdateNotices, agentUpdateInboxEntries } from '$lib/stores/agentUpdates';
import { get } from '$lib/stores/storeCompat';
import { loadProjectInbox } from '$lib/services/orchestrator/inbox';
import { loadProjectMailbox } from '$lib/services/orchestrator/mailbox';
import './InboxBell.css';

/** Matches the panel's window so the badge can't count rows the list won't show. */
const MAX_ENTRIES = 40;

/**
 * The titlebar bell and its unread badge.
 *
 * Deliberately its own component rather than markup inside `TitleBar`: the count
 * is derived from live chat and mailbox traffic, and folding those subscriptions
 * into the titlebar would re-render the entire window chrome — project switcher,
 * nav, window controls — every time an agent emits a message. Here the re-render
 * stops at the button.
 */
export default function InboxBell() {
  const knownProjects = useStore(projects);
  const allMail = useStore(mailbox);
  const allChat = useStore(chatMessages);
  const inbox = useStore(inboxState);
  const updates = useStore(agentUpdates);
  const updateNotices = useStore(agentUpdateNotices);
  const proofsByProject = useStore(bugProofs);

  useEffect(() => {
    for (const project of knownProjects.values()) {
      void loadBugProofs(project.id, project.root_path);
      if (get(inboxState)[project.id]) continue;
      void (async () => {
        if (!Object.prototype.hasOwnProperty.call(get(mailbox), project.id)) {
          await loadProjectMailbox(project.id, project.root_path);
        }
        await loadBugProofs(project.id, project.root_path);
        if (get(inboxState)[project.id]) return;
        await loadProjectInbox(project.id, project.root_path, () => [
          ...getMailboxCards(project.id, { limit: 200, actionableOnly: true, includeSeen: true }).map((card) => card.id),
          ...(get(chatMessages)[project.id] ?? []).filter((message) => message.completion).map((message) => message.id),
          ...(get(bugProofs)[project.id] ?? []).map((proof) => `bug-proof:${proof.id}`),
        ]);
      })();
    }
  }, [knownProjects]);

  // Chat history survives closing a project. Restore its acknowledgements
  // by project ID before showing cached reports, even without a workspace path.
  useEffect(() => {
    for (const [id, messages] of Object.entries(allChat)) {
      if (knownProjects.has(id) || get(inboxState)[id]) continue;
      const reports = messages.filter((message) => message.completion);
      if (reports.length) void loadProjectInbox(id, null, () => reports.map((message) => message.id));
    }
  }, [knownProjects, allChat]);

  const unread = useMemo(() => {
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
      .sort((a, b) => b.ts - a.ts).slice(0, MAX_ENTRIES);
    return countUnread(entries);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allMail, allChat, inbox, knownProjects, updates, updateNotices, proofsByProject]);

  return (
    <button
      className="icon-btn tb-inbox"
      data-inbox-toggle
      onClick={toggleInbox}
      aria-label={unread > 0 ? `Agent inbox, ${unread} unread` : 'Agent inbox'}
      title="Agent inbox"
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      </svg>
      {unread > 0 && (
        <span className="tb-inbox-badge" aria-hidden="true">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </button>
  );
}
