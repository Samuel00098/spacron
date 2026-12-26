import { noteProjectChatShown } from '$lib/stores/defaultChat';
import {
  forkStructuredSession,
  recordForPane,
  recordItemsSnapshot,
  updateStandaloneStructuredRecord,
  type StructuredSessionRecord,
} from './session-store';

/**
 * Copy a conversation, up to `through` or all of it, into a normal chat of its
 * own and open it. It joins the same list as any other chat: the project's, or
 * No Project's. The source keeps its messages and its agent. The copy's agent
 * starts when the chat is first used.
 */
export async function forkToNewChat(
  paneId: number,
  options: Parameters<typeof forkStructuredSession>[1] = {},
): Promise<StructuredSessionRecord | null> {
  const source = recordForPane(paneId);
  if (!source) return null;
  // Always name the last message: the copy starts later, when the source may have moved on.
  const through = options.through ?? recordItemsSnapshot(source.id).at(-1)?.id;
  const forked = await forkStructuredSession(paneId, { ...options, through });
  if (!forked) return null;
  const projectId = forked.standalone ? null : forked.projectId;
  updateStandaloneStructuredRecord(forked.id, {
    standalone: !projectId, listChat: Boolean(projectId), side: false, view: 'chat', lifecycle: 'detached',
  });
  // Loaded here: chat navigation imports the session store.
  const { showProjectListChat, showStandaloneStructuredChat } = await import('$lib/stores/chatNavigation');
  if (projectId) {
    // Stop the project's "open its top chat" default from replacing this chat.
    noteProjectChatShown(projectId);
    showProjectListChat(projectId, forked.id);
  } else {
    showStandaloneStructuredChat(forked.id);
  }
  return forked;
}
