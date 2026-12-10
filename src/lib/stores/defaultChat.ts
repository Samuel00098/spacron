/**
 * Where the app lands: the standalone chat when no project is open, and the
 * project's top chat when a project opens with nothing on its stage (the empty
 * stage shows only for a project with no chats). These replace the old
 * first-run guide and the empty-stage agent picker.
 *
 * A project opens its chat each time it is opened (clicked in the sidebar, or
 * switched to), but not again when the user closes that chat: the empty stage
 * with its "New chat" button stays.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { projectListChat } from '$lib/stores/projectListChatOpen';

/** Set once startup has reopened the last workspace (or found none). */
export const workspaceSettled = writable(false);

/** Bumped when the user opens a project, so an empty stage already showing it reacts. */
export const projectOpenRequests = writable(0);

let standaloneShown = false;
/** The project whose chat was already handled since it was last opened. */
let handledProject: string | null = null;

/** A chat for this project was just shown (e.g. opened from the sidebar). */
export function noteProjectChatShown(projectId: string): void {
  handledProject = projectId;
}

/** The user opened a project: it opens its top chat again if its stage is empty. */
export function noteProjectOpened(): void {
  handledProject = null;
  projectOpenRequests.update((n) => n + 1);
}

/** Show the standalone chat once, when the app starts with no project. */
export async function openStartupStandaloneChat(): Promise<void> {
  if (standaloneShown) return;
  standaloneShown = true;
  const { startStandaloneStructuredChat } = await import('$lib/stores/chatNavigation');
  startStandaloneStructuredChat();
}

/** Show the project's top chat when the project opens on an empty stage. */
export async function openProjectStartChat(projectId: string, rootPath: string): Promise<void> {
  if (handledProject === projectId) return;
  handledProject = projectId;
  // The user opened one of this project's chats from the sidebar: that one wins.
  if (get(projectListChat)?.projectId === projectId) return;
  const [{ topProjectListChat }, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  if (get(projectListChat)?.projectId === projectId) return;
  const top = topProjectListChat(projectId, rootPath);
  if (top) showProjectListChat(projectId, top.id);
}

export function __resetDefaultChatForTests(): void {
  standaloneShown = false;
  handledProject = null;
  workspaceSettled.set(false);
  projectOpenRequests.set(0);
}
