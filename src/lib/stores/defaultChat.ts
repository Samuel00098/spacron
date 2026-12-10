/**
 * Where the app lands: the standalone chat when no project is open, and a chat
 * in the project folder when a project opens with nothing on its stage. These
 * replace the old first-run guide and the empty-stage agent picker.
 *
 * Each happens once per project per launch: closing the chat leaves the empty
 * stage (with a "New chat" button) instead of reopening it.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { projectListChat } from '$lib/stores/projectListChatOpen';

/** Set once startup has reopened the last workspace (or found none). */
export const workspaceSettled = writable(false);

const shown = new Set<string>();
const STANDALONE = '';

/** A chat for this project was already shown this launch (e.g. opened from the sidebar). */
export function noteProjectChatShown(projectId: string): void {
  shown.add(projectId);
}

/** Show the standalone chat once, when the app starts with no project. */
export async function openStartupStandaloneChat(): Promise<void> {
  if (shown.has(STANDALONE)) return;
  shown.add(STANDALONE);
  const { startStandaloneStructuredChat } = await import('$lib/stores/chatNavigation');
  startStandaloneStructuredChat();
}

/** Show a chat in the project folder once, when the project opens on an empty stage. */
export async function openProjectStartChat(projectId: string, rootPath: string): Promise<void> {
  if (shown.has(projectId)) return;
  shown.add(projectId);
  // The user opened one of this project's chats from the sidebar: that one wins.
  if (get(projectListChat)?.projectId === projectId) return;
  const [{ emptyOrNewProjectListChat }, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  if (get(projectListChat)?.projectId === projectId) return;
  showProjectListChat(projectId, emptyOrNewProjectListChat(projectId, rootPath).id);
}

export function __resetDefaultChatForTests(): void {
  shown.clear();
  workspaceSettled.set(false);
}
