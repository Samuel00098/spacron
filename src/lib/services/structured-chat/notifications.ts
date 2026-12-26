/**
 * Notifications for structured chat turns, approvals, and errors.
 *
 * Keeps structured chat tabs on the same notification contract as autonomous
 * agents:
 * - Audio chime (playNudge: done / blocked / failed) when enabled
 * - Voice read-aloud TTS (speakText: "Agent finished its turn", "Agent needs your approval")
 * - Native desktop OS notification (showSystemNotification) when away / unfocused
 * - Tab unread dot (markStructuredChatUnread) when the pane is not active
 * - In-app Toast with "View chat" button when the user is in another pane/room
 */
import { arenaHistory } from '$lib/stores/agentArena';
import { get } from '$lib/stores/storeCompat';
import { revealAgentChat } from '$lib/services/reveal-agent-chat';
import { activeSessionId, getAgentDisplayName } from '$lib/stores/terminal';
import { announceAgentCompletions, speakAgentCompletions } from '$lib/stores/settings';
import { playNudge } from '$lib/services/nudge';
import { speakText } from '$lib/services/read-aloud';
import { showToast } from '$lib/stores/notification';
import { showSystemNotification, shouldUseSystemNotification } from '$lib/stores/zustand/notification';
import { markStructuredChatUnread, structuredChatPreset } from './panes';
import { clearAwayNeed, noteAwayEvent, type AwayOutcome } from '$lib/services/away-log';
import { recordForPane, subscribeStructuredEvents } from './session-store';
import type { StructuredEvent } from './event-journal';
import { clearTurnReport, noteTurnReport, turnReport } from './turn-reports';
import { projectListChat, selectedStandaloneChatId, standaloneChatOpen } from '$lib/stores/projectListChatOpen';
import { arenaOpen, botsOpen } from '$lib/stores/arenaOpen';

let started = false;
let unsubscribe: (() => void) | null = null;

// Track approvals seen so we don't alert twice for the same request
const knownApprovals = new Set<string>();
// Track recent failures to avoid double-pinging when turn.interrupted + error fire together
const recentFailures = new Map<number, number>();
/** Keep a chat's own report so its end-of-turn notification can say it. */
export function noteStructuredChatReport(
  paneId: number,
  state: 'working' | 'needs_input' | 'done' | 'failed',
  detail: string,
): void {
  noteTurnReport(paneId, state, detail);
}

export function getStructuredPaneAgentName(paneId: number): string {
  const record = recordForPane(paneId);
  if (record?.arenaMetrics) {
    // Follow the visible order after deletions. A fast turn can finish before the run is saved.
    for (const run of get(arenaHistory)) {
      const index = run.competitors.findIndex(c => c.chatId === record.id);
      if (index >= 0) return 'Agent Arena. Competitor ' + (index + 1);
    }
    const number = record.arenaMetrics.competitorNumber;
    return number ? 'Agent Arena. Competitor ' + number : 'Agent Arena';
  }
  const preset = record?.preset ?? structuredChatPreset(paneId) ?? record?.provider ?? 'Agent';
  const display = typeof getAgentDisplayName === 'function' ? getAgentDisplayName(preset) : null;
  return display ?? preset;
}

export function handleStructuredNotificationEvent(paneId: number, event: StructuredEvent): void {
  const agentName = getStructuredPaneAgentName(paneId);
  const isSystemAway = typeof shouldUseSystemNotification === 'function' ? shouldUseSystemNotification() : false;
  const record = recordForPane(paneId);
  // The pill shows its own progress, questions and result.
  if (record?.fromPill) return;
  // A project list chat or No Project chat has no grid pane: it is in view
  // only while its own layer is on top and uncovered by Bots / Agent Arena.
  const listChat = Boolean(record?.listChat && !record.side);
  const isStandalone = Boolean(record?.standalone && !record.side);
  const standaloneOpen = standaloneChatOpen ? Boolean(get(standaloneChatOpen)) : false;
  const botsCovering = (botsOpen ? Boolean(get(botsOpen)) : false) || (arenaOpen ? Boolean(get(arenaOpen)) : false);
  const isActivePane = !botsCovering && (
    isStandalone
      ? standaloneOpen && (selectedStandaloneChatId ? get(selectedStandaloneChatId) === record!.id : false)
      : listChat
        ? !standaloneOpen && get(projectListChat)?.recordId === record!.id
        : !standaloneOpen && get(projectListChat) === null && (activeSessionId ? get(activeSessionId) === paneId : false)
  );
  const inbox = (kind: 'done' | 'note', text: string) => {
    if (listChat && record?.projectId) void postListChatInbox(record.projectId, agentName, kind, text);
  };
  const isAway = isSystemAway || !isActivePane;
  // Every chat, wherever it lives, for the "While you were away" card.
  const logAway = (outcome: AwayOutcome, detail: string) => noteAwayEvent({
    paneId,
    projectId: record?.projectId ?? null,
    agentName,
    title: record?.arenaMetrics ? '' : record?.title?.trim() ?? '',
    outcome,
    // Arena competitors stay anonymous, and their own words could name them.
    detail: record?.arenaMetrics ? '' : detail,
    ts: Date.now(),
  });
  if (event.type === 'turn.started' || event.type === 'approval.resolved') clearAwayNeed(paneId);

  const shouldAnnounce = announceAgentCompletions ? get(announceAgentCompletions) : false;
  const shouldSpeak = speakAgentCompletions ? get(speakAgentCompletions) : false;

  const report = turnReport(paneId);
  if (event.type === 'turn.started' || event.type === 'turn.completed' || event.type === 'turn.interrupted' || event.type === 'error') {
    clearTurnReport(paneId);
  }
  // Request ids start over with each agent process, so they only tell requests
  // of one chat's turn apart.
  if (event.type === 'turn.started') {
    for (const key of knownApprovals) if (key.startsWith(`${paneId}:`)) knownApprovals.delete(key);
  }

  if (event.type === 'turn.completed') {
    const outcome = report?.state ?? 'done';
    // Arena competitors stay anonymous, and their own words could name them.
    const detail = record?.arenaMetrics ? '' : report?.detail ?? '';
    const [inboxLabel, said, nudge, tone] = ({
      done: ['Finished', 'finished its turn', 'done', 'success'],
      needs_input: ['Needs input', 'needs your input', 'blocked', 'warning'],
      failed: ['Failed', 'could not finish', 'failed', 'error'],
    } as const)[outcome];
    logAway(outcome === 'needs_input' ? 'needs' : outcome, detail);
    const notice = detail ? `${agentName} ${said}: ${detail}` : `${agentName} ${said}`;
    inbox(outcome === 'done' ? 'done' : 'note', `${inboxLabel}: ${chatTitle(record) ?? agentName}${detail ? `. ${detail}` : ''}`);
    if (shouldAnnounce && typeof playNudge === 'function') {
      playNudge(nudge);
    }
    if (shouldSpeak && typeof speakText === 'function') {
      speakText(record?.arenaMetrics ? `${agentName} ${outcome === 'done' ? 'done' : said}.` : `${agentName} ${said}.`);
    }
    if (isAway) {
      if (typeof markStructuredChatUnread === 'function') {
        markStructuredChatUnread(paneId);
      }
      if (isSystemAway && typeof showSystemNotification === 'function') {
        showSystemNotification(notice, tone);
      } else if (typeof showToast === 'function') {
        showToast(detail ? notice : `${notice}.`, tone, outcome === 'done' ? 5000 : 7000, false, {
          label: 'View chat',
          onClick: () => { void revealAgentChat(paneId); },
        });
      }
    }
    return;
  }

  if (event.type === 'approval.requested') {
    const reqId = String(event.payload.requestId ?? '');
    const reqKey = `${paneId}:${reqId}`;
    if (reqId && knownApprovals.has(reqKey)) return;
    if (reqId) knownApprovals.add(reqKey);
    logAway('needs', typeof event.payload.title === 'string' ? event.payload.title : '');
    inbox('note', `Needs input: ${chatTitle(record) ?? agentName}`);

    if (shouldAnnounce && typeof playNudge === 'function') {
      playNudge('blocked');
    }
    if (shouldSpeak && typeof speakText === 'function') {
      speakText(`${agentName} needs your approval.`);
    }
    if (isAway) {
      if (typeof markStructuredChatUnread === 'function') {
        markStructuredChatUnread(paneId);
      }
      // A quoted full path would fill the pop-up; its file name says enough.
      const title = typeof event.payload.title === 'string' && event.payload.title
        ? event.payload.title.replace(/`([^`]+)`/g, (_match, quoted: string) => quoted.split(/[\/]/).pop() ?? quoted)
        : 'Permission requested';
      const notice = record?.arenaMetrics ? agentName + ' needs your approval' : `${agentName} needs your approval: ${title}`;
      if (isSystemAway && typeof showSystemNotification === 'function') {
        showSystemNotification(notice, 'warning');
      } else if (typeof showToast === 'function') {
        showToast(notice, 'warning', 7000, false, {
          label: 'Review',
          onClick: () => { void revealAgentChat(paneId); },
        }, { hint: 'Open the chat to allow or decline it.' });
      }
    }
    return;
  }

  if (event.type === 'turn.interrupted' || event.type === 'error') {
    const now = Date.now();
    const last = recentFailures.get(paneId) ?? 0;
    if (now - last < 800) return;
    recentFailures.set(paneId, now);
    // Stopping a turn yourself is not a failure worth an inbox entry.
    if (event.type === 'error') {
      inbox('note', `Failed: ${chatTitle(record) ?? agentName}`);
      logAway('failed', typeof event.payload.message === 'string' ? event.payload.message : '');
    }

    if (shouldAnnounce && typeof playNudge === 'function') {
      playNudge('failed');
    }
    if (shouldSpeak && typeof speakText === 'function') {
      speakText(`${agentName} could not finish.`);
    }
    if (isAway) {
      if (typeof markStructuredChatUnread === 'function') {
        markStructuredChatUnread(paneId);
      }
      const msg = typeof event.payload.message === 'string' && event.payload.message
        ? event.payload.message
        : 'Could not finish';
      const notice = record?.arenaMetrics ? agentName + ' could not finish' : `${agentName} could not finish: ${msg}`;
      if (isSystemAway && typeof showSystemNotification === 'function') {
        showSystemNotification(notice, 'error');
      } else if (typeof showToast === 'function') {
        showToast(notice, 'error', 7000, false, {
          label: 'View chat',
          onClick: () => { void revealAgentChat(paneId); },
        });
      }
    }
    return;
  }
}

function chatTitle(record: ReturnType<typeof recordForPane>): string | null {
  return record?.listChat && !record.arenaMetrics && !record.side ? record.title?.trim() || null : null;
}

/**
 * A project list chat has no terminal for the PTY hooks to report from, so its
 * turns reach the project's inbox from here, the structured provider's events.
 */
async function postListChatInbox(projectId: string, from: string, kind: 'done' | 'note', text: string): Promise<void> {
  try {
    // Loaded on first use: the workspace store is heavy, and few chats post here.
    const [{ projects }, { postMailboxMessage }] = await Promise.all([
      import('$lib/stores/workspace'),
      import('$lib/services/orchestrator/mailbox'),
    ]);
    const rootPath = get(projects).get(projectId)?.root_path ?? null;
    await postMailboxMessage(projectId, rootPath, { from, to: null, kind, taskId: null, text });
  } catch (error) {
    console.warn('Could not add the chat to the inbox', error);
  }
}

export function startStructuredChatNotifications(): () => void {
  if (started) return unsubscribe ?? (() => {});
  started = true;
  unsubscribe = subscribeStructuredEvents(handleStructuredNotificationEvent);
  return unsubscribe;
}

export function resetStructuredChatNotificationsForTesting(): void {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  started = false;
  knownApprovals.clear();
  recentFailures.clear();
  clearTurnReport();
}
