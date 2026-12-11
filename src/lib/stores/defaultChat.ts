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

/** Show the project's top chat (or create a new one) when the project opens on an empty stage. */
export async function openProjectStartChat(projectId: string, rootPath: string): Promise<void> {
  if (handledProject === projectId) return;
  handledProject = projectId;
  // A chat opened from the sidebar can belong to a different project.
  if (get(projectListChat)) return;
  const [{ topProjectListChat, emptyOrNewProjectListChat }, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  if (handledProject !== projectId || get(projectListChat)) return;
  const target = topProjectListChat(projectId, rootPath) ?? emptyOrNewProjectListChat(projectId, rootPath);
  showProjectListChat(projectId, target.id);
}

/**
 * A project chat was closed (or removed): show another chat of the project,
 * whichever is available, else a fresh one, so the empty stage with its
 * "New chat" button does not appear in the middle of the page.
 */
export async function openNextProjectChat(projectId: string, closedId: string, rootPath: string): Promise<void> {
  const [{ topProjectListChat, emptyOrNewProjectListChat }, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  // The user moved on to another chat meanwhile.
  const current = get(projectListChat);
  if (current && current.recordId !== closedId) return;
  const state = get((await import('$lib/services/structured-chat/session-store')).structuredSessions);
  const others = { ...state };
  delete others[closedId];
  const target = topProjectListChat(projectId, rootPath, others) ?? emptyOrNewProjectListChat(projectId, rootPath, others);
  noteProjectChatShown(projectId);
  showProjectListChat(projectId, target.id);
}

export function __resetDefaultChatForTests(): void {
  standaloneShown = false;
  handledProject = null;
  workspaceSettled.set(false);
  projectOpenRequests.set(0);
}
