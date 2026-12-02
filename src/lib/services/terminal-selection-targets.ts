import { get } from '$lib/stores/storeCompat';
import {
  activeSessionId,
  allProjectSessions,
  devActiveSessionId,
  devSessions,
  getAgentDisplayName,
  isAgentSession,
  requestTerminalChatInput,
  requestTerminalInput,
  sessions,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import { activeProjectId } from '$lib/stores/workspace';
import { requestRoomControl } from '$lib/stores/layoutControl';
import { isTerminalChatView } from '$lib/services/terminal-chat';
import { commandForStructuredAgent, structuredChatPanes } from '$lib/services/structured-chat/panes';
import { recordForPane } from '$lib/services/structured-chat/session-store';
import { showSideChat, sideChats } from '$lib/services/structured-chat/side-chats';

export type OpenAgentSelectionTarget = {
  id: number;
  label: string;
  view: 'Chat' | 'Terminal';
  isDev: boolean;
  isSideChat: boolean;
  lastActivatedAt: number;
};

function buildBaseLabel(
  provider: string,
  detailCandidates: Array<string | null | undefined>,
): string {
  const providerLower = provider.trim().toLowerCase();
  for (const raw of detailCandidates) {
    const detail = raw?.trim();
    if (!detail) continue;
    if (detail.toLowerCase() === providerLower) continue;
    return `${provider} · ${detail}`;
  }
  return provider;
}

function disambiguateLabels(targets: OpenAgentSelectionTarget[]): OpenAgentSelectionTarget[] {
  const counts = new Map<string, number>();
  for (const t of targets) {
    counts.set(t.label, (counts.get(t.label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return targets.map((t) => {
    if ((counts.get(t.label) ?? 0) <= 1) return t;
    const index = (seen.get(t.label) ?? 0) + 1;
    seen.set(t.label, index);
    return { ...t, label: `${t.label} #${index}` };
  });
}

/**
 * Lists only the agents currently opened in the active workspace:
 * - Running, visible agent sessions in the active project (`sessions` + `devSessions`)
 * - Currently opened right-sidebar side chats belonging to the active project
 *
 * Excludes the source terminal pane itself, closed/historical standalone chats,
 * and background agents from other projects.
 */
export function getOpenTerminalSelectionTargets(
  excludeSessionId?: number,
): OpenAgentSelectionTarget[] {
  const structured = get(structuredChatPanes) || {};
  const normal = get(sessions) || [];
  const dev = get(devSessions) || [];
  const devIds = new Set(dev.map((s) => s?.id));
  const seenIds = new Set<number>();
  const targets: OpenAgentSelectionTarget[] = [];

  const pushSession = (session: TerminalSessionInfo | undefined) => {
    if (!session || !session.isRunning || session.hidden) return;
    if (session.id === excludeSessionId || seenIds.has(session.id)) return;
    const chatAgent = structured[session.id];
    if (!isAgentSession(session) && !chatAgent) return;

    seenIds.add(session.id);
    const command = session.agentPreset ?? (chatAgent ? commandForStructuredAgent(chatAgent) : '');
    const provider = getAgentDisplayName(command) || command || session.title || 'Agent';
    const record = recordForPane(session.id);
    const label = buildBaseLabel(provider, [
      record?.title,
      session.agentName,
      session.worktree?.branch,
    ]);
    targets.push({
      id: session.id,
      label,
      view: chatAgent || isTerminalChatView(session.id) ? 'Chat' : 'Terminal',
      isDev: devIds.has(session.id),
      isSideChat: false,
      lastActivatedAt: session.lastActivatedAt ?? 0,
    });
  };

  for (const s of normal) pushSession(s);
  for (const s of dev) pushSession(s);

  // Include any side chats currently open in the right sidebar for the active project.
  const currentProjectId = get(activeProjectId);
  const allSessions = get(allProjectSessions) || [];
  const openSideChats = (get(sideChats)?.list ?? []).filter(
    (chat) => chat.projectId == null || chat.projectId === currentProjectId,
  );
  for (const chat of openSideChats) {
    if (chat.paneId === excludeSessionId || seenIds.has(chat.paneId)) continue;
    const chatAgent = structured[chat.paneId];
    const session = allSessions.find((s) => s.id === chat.paneId && s.isRunning);
    if (!chatAgent && !session) continue;

    seenIds.add(chat.paneId);
    const command = session?.agentPreset ?? (chatAgent ? commandForStructuredAgent(chatAgent) : '');
    const provider = getAgentDisplayName(command) || command || 'Agent';
    const record = recordForPane(chat.paneId);
    const label = buildBaseLabel(provider, [record?.title, session?.agentName, 'Side chat']);
    targets.push({
      id: chat.paneId,
      label,
      view: 'Chat',
      isDev: false,
      isSideChat: true,
      lastActivatedAt: session?.lastActivatedAt ?? 0,
    });
  }

  const activeId = get(activeSessionId) ?? get(devActiveSessionId);
  targets.sort((a, b) => {
    if (a.id === activeId) return -1;
    if (b.id === activeId) return 1;
    if (a.isSideChat !== b.isSideChat) return a.isSideChat ? 1 : -1;
    return b.lastActivatedAt - a.lastActivatedAt;
  });

  return disambiguateLabels(targets);
}

/**
 * Formats selected terminal text for insertion into an agent's composer.
 * Multi-line output in Chat view is wrapped in a fenced code block so the user
 * can add instructions above or below before sending.
 */
export function formatSelectionForComposer(text: string, view: 'Chat' | 'Terminal'): string {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';
  if (view === 'Chat' && cleaned.includes('\n')) {
    return `\`\`\`\n${cleaned}\n\`\`\``;
  }
  return cleaned;
}

/**
 * Brings the selected open agent into view and inserts the terminal selection
 * into that agent's composer without auto-submitting.
 */
export function sendSelectionToAgentComposer(
  targetId: number,
  text: string,
  excludeSessionId?: number,
): OpenAgentSelectionTarget | null {
  const target = getOpenTerminalSelectionTargets(excludeSessionId).find(
    (candidate) => candidate.id === targetId,
  );
  if (!target) return null;

  const composerText = formatSelectionForComposer(text, target.view);
  if (!composerText) return null;

  // Focus the chosen agent's pane/tab first so its composer becomes visible.
  if (target.isSideChat) {
    showSideChat(target.id);
  } else if (target.isDev) {
    devActiveSessionId.set(target.id);
    requestRoomControl('focus', 'dev-terminal');
  } else {
    activeSessionId.set(target.id);
    requestRoomControl('focus', `agent:${target.id}`);
  }

  if (target.view === 'Chat') {
    requestTerminalChatInput(target.id, composerText);
  } else {
    requestTerminalInput(target.id, composerText);
  }

  return target;
}
