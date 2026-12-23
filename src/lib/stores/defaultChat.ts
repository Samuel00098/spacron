/**
 * Where the app lands. Opening a project (sidebar, folder picker, recents)
 * lands on a blank thread in it: the one it already has, else a new one ("New
 * chat" always makes another). With nothing opened by the user (startup, or the app switching project itself), an empty
 * stage gets the project's top chat instead, or the standalone chat when no
 * project is open.
 *
 * Settled and snoozed chats are never brought back from here: only the user
 * picking one opens it.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { projectListChat } from '$lib/stores/projectListChatOpen';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';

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

/** The project's stage changed hands: it gets its top chat again if it is empty. */
export function noteProjectOpened(): void {
  handledProject = null;
  projectOpenRequests.update((n) => n + 1);
}

/** Projects being opened by the user, each about to show its blank thread. */
let opening = 0;

/**
 * Show a blank thread in the active project. Its unused one is taken again, so
 * going back and forth between projects does not pile them up.
 */
export async function openBlankProjectThread(): Promise<void> {
  const { activeProjectId } = useWorkspaceStore.getState();
  if (activeProjectId) await showBlankThread(activeProjectId, true);
}

/** The user asked for a new thread in this project: always another one, even beside an empty one. */
export async function openNewProjectThread(projectId: string): Promise<void> {
  await showBlankThread(projectId, false);
}

async function showBlankThread(projectId: string, reuse: boolean): Promise<void> {
  const [chats, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  const project = useWorkspaceStore.getState().projects.get(projectId);
  if (!project) return;
  const record = reuse
    ? chats.emptyOrNewProjectListChat(project.id, project.root_path)
    : chats.createProjectListChat(project.id, project.root_path);
  noteProjectChatShown(project.id);
  showProjectListChat(project.id, record.id);
  void chats.restUntouchedProjectChats().catch((error) => {
    console.warn('[chats] could not stop an unused chat agent', error);
  });
}

/**
 * Run `open`, which opens a project the user picked, then show a blank thread
 * in it. `open` resolves to false when nothing was opened (picker cancelled).
 */
export async function openProjectOnBlankThread(open: () => Promise<boolean | void>): Promise<boolean> {
  opening += 1;
  let opened = false;
  try {
    opened = (await open()) !== false;
    if (opened) await openBlankProjectThread();
  } finally {
    opening -= 1;
    // An empty stage was held back meanwhile: let it fill itself now.
    if (!opened) projectOpenRequests.update((n) => n + 1);
  }
  return opened;
}

/** Show the standalone chat once, when the app starts with no project. */
export async function openStartupStandaloneChat(): Promise<void> {
  if (standaloneShown) return;
  standaloneShown = true;
  const { startStandaloneStructuredChat } = await import('$lib/stores/chatNavigation');
  startStandaloneStructuredChat();
}

/** Fill a project's empty stage with its top chat (or a new one) when the user did not open it themselves. */
export async function openProjectStartChat(projectId: string, rootPath: string): Promise<void> {
  if (opening > 0 || handledProject === projectId) return;
  handledProject = projectId;
  // A chat opened from the sidebar can belong to a different project.
  if (get(projectListChat)) return;
  const [{ topProjectListChat, emptyOrNewProjectListChat }, { showProjectListChat }] = await Promise.all([
    import('$lib/services/structured-chat/standalone-structured'),
    import('$lib/stores/chatNavigation'),
  ]);
  if (opening > 0 || handledProject !== projectId || get(projectListChat)) return;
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
  opening = 0;
  workspaceSettled.set(false);
  projectOpenRequests.set(0);
}
