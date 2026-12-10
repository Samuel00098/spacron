import { showSideChat } from '$lib/services/structured-chat/side-chats';
import { closeSettings } from '$lib/stores/layout';
import { closeBots } from '$lib/services/bots/bots';
import { requestRoomControl } from '$lib/stores/layoutControl';
import { allProjectSessions, setActiveSession } from '$lib/stores/terminal';
import { setTerminalChatView } from '$lib/services/terminal-chat';
import { recordForPane } from '$lib/services/structured-chat/session-store';
import { switchToProject, activeProjectId, projects, recentWorkspaces, openWorkspace } from '$lib/stores/workspace';
import { noteProjectChatShown } from '$lib/stores/defaultChat';
import { get } from '$lib/stores/storeCompat';

/** Bring a notification's conversation above covering app dialogs. */
export async function revealAgentChat(paneId: number): Promise<void> {
  setTerminalChatView(paneId, true);
  await revealAgentView(paneId);
}

/** Make `projectId` the active project, opening its workspace first when another one is loaded. */
async function activateOwnerProject(projectId: string, cwd?: string | null): Promise<void> {
  if (get(activeProjectId) === projectId) return;
  if (!get(projects).has(projectId) && cwd) {
    const norm = (v: string) => v.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const target = norm(cwd);
    const ws = get(recentWorkspaces).find((w) =>
      (w.project_paths ?? []).some((path) => {
        const root = norm(path);
        return target === root || target.startsWith(`${root}/`);
      }));
    if (ws) await openWorkspace(ws.id);
  }
  switchToProject(projectId);
}

/**
 * Reveal the agent's current Chat or Terminal view without changing modes.
 *
 * Takes the user straight to the agent from wherever they are: it closes what
 * covers the workspace (Settings, the Bots page), switches to the agent's
 * project when it is a different one, and focuses the agent's own room. Pass
 * `ownerProjectId` when the caller already knows it, as a launch does, since a
 * session that was only just created may not be in the lookups yet.
 */
export async function revealAgentView(
  paneId: number,
  ownerProjectId?: string | null,
  opts: { keepDialogs?: boolean } = {},
): Promise<void> {
  // A launch from inside a dialog (New worktree with "create more") must not close
  // that dialog; a notification click should, so the conversation is in view.
  if (!opts.keepDialogs) window.dispatchEvent(new Event('spacron:reveal-agent-chat'));
  closeSettings();
  closeBots();
  // A project list chat has no room: it opens in the chat layer over its project.
  // Its side chats (forks marked side) open in the right sidebar, as below.
  const listChat = recordForPane(paneId);
  if (listChat?.listChat && !listChat.side && listChat.projectId) {
    // Stop the project's "open its top chat" default from replacing this chat.
    noteProjectChatShown(listChat.projectId);
    await activateOwnerProject(listChat.projectId, listChat.cwd);
    // Loaded here: the notifier imports this file, and chat navigation imports the session store.
    const { showProjectChat, showProjectListChat } = await import('$lib/stores/chatNavigation');
    showProjectChat();
    showProjectListChat(listChat.projectId, listChat.id);
    return;
  }
  const projectId = ownerProjectId
    ?? recordForPane(paneId)?.projectId
    ?? get(allProjectSessions).find((session) => session.id === paneId)?.projectId;
  if (projectId && get(activeProjectId) !== projectId) await switchToProject(projectId);
  // A side chat has no room: its sidebar tab is where it is.
  if (showSideChat(paneId)) return;
  setActiveSession(paneId);
  // Let dialog cleanup restore its old focus before revealing the agent room.
  requestAnimationFrame(() => requestRoomControl('focus', `agent:${paneId}`));
  // A room for an agent launched a moment ago may not exist on the first frame;
  // asking again once the shell has built it is harmless when it already did.
  setTimeout(() => requestRoomControl('focus', `agent:${paneId}`), 350);
}
