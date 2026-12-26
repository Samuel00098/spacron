import { get, writable } from '$lib/stores/storeCompat';
import { loadJson } from '$lib/utils/storage';
import { newChatSetup } from '$lib/services/structured-chat/last-used-setup';
import { createStandaloneStructuredRecord, hasStandaloneConversation, listStandaloneStructuredRecords, revealPillChat } from '$lib/services/structured-chat/session-store';
import { readChatDraft } from '$lib/services/structured-chat/drafts';
import type { StructuredChatAgent } from '$lib/services/structured-chat/panes';
import { chatThreadState, createChatThread, getChatThread, isStandaloneChat, selectChatThread, STANDALONE_CHAT_SCOPE } from './chatThreads';
import { setInteractionMode } from './interactionMode';

import { projectListChat, selectedStandaloneChatId, standaloneChatOpen } from './projectListChatOpen';
export { projectListChat, selectedStandaloneChatId, standaloneChatOpen };

const KEY = 'spacron_chat_scope';
const SELECTED_KEY = 'spacron_selected_standalone_chat';
const initialSelectedStandalone = loadJson<string | null>(SELECTED_KEY, null)
  ?? get(chatThreadState).activeThreadByProject[STANDALONE_CHAT_SCOPE] ?? null;
if (initialSelectedStandalone !== null) selectedStandaloneChatId.set(initialSelectedStandalone);
selectedStandaloneChatId.subscribe((id) => {
  try { window.localStorage.setItem(SELECTED_KEY, JSON.stringify(id)); } catch { /* Live navigation still works. */ }
});
export const chatScope = writable<'standalone' | 'project'>(loadJson<string>(KEY, 'project') === 'standalone' ? 'standalone' : 'project');
chatScope.subscribe((scope) => {
  try { window.localStorage.setItem(KEY, JSON.stringify(scope)); } catch { /* Live navigation still works. */ }
});

export function showProjectListChat(projectId: string, recordId: string): void {
  standaloneChatOpen.set(false);
  if (get(chatScope) !== 'project') chatScope.set('project');
  projectListChat.set({ projectId, recordId });
}

export function closeProjectListChat(): void {
  if (get(projectListChat)) projectListChat.set(null);
}

/**
 * Close the chat layer over the workspace: the standalone chat and a project list
 * chat share it, so every place that leaves one for a pane or room leaves both.
 */
export function closeStandaloneChat(): void {
  closeProjectListChat();
  standaloneChatOpen.set(false);
  if (get(chatScope) !== 'project') chatScope.set('project');
}

/**
 * Dismiss only the standalone chat overlay, preserving any open project list
 * chat underneath so closing it returns straight to that project chat.
 */
export function dismissStandaloneChat(): void {
  standaloneChatOpen.set(false);
  if (get(chatScope) !== 'project') chatScope.set('project');
}

export function showStandaloneChat(threadId: string): void {
  const thread = getChatThread(threadId);
  if (!thread || !isStandaloneChat(thread) || !selectChatThread(thread.projectId, threadId)) return;
  selectedStandaloneChatId.set(threadId);
  chatScope.set('standalone');
  setInteractionMode('chat');
}

export function startStandaloneChat(): string {
  const thread = createChatThread(STANDALONE_CHAT_SCOPE, { standalone: true });
  showStandaloneChat(thread.id);
  return thread.id;
}

export function showStandaloneStructuredChat(recordId: string): void {
  revealPillChat(recordId);
  selectedStandaloneChatId.set(recordId);
  chatScope.set('standalone');
  standaloneChatOpen.set(true);
  setInteractionMode('chat');
}

/** The user asked for a new No Project chat: always another one, even beside an empty one. */
export function newStandaloneStructuredChat(): string {
  return startStandaloneStructuredChat({});
}

/** Show a blank No Project chat when the app needs one to land on. */
export function startStandaloneStructuredChat(opts?: {
  provider?: StructuredChatAgent;
  model?: string | null;
  effort?: string | null;
}): string {
  // An untouched chat is already the "new chat": show it instead of piling up
  // empty rows with each click. One with an unsent message in it, or put away
  // by the user, is left alone.
  const draft = opts ? null : listStandaloneStructuredRecords().find((entry) =>
    entry.titleAuto && !entry.title && !entry.pinned && entry.lifecycle !== 'working'
    && !entry.settledAt && !entry.snoozedUntil && readChatDraft(entry.id) === null
    && !hasStandaloneConversation(entry));
  const setup = opts?.provider ? null : newChatSetup(null);
  const record = draft ?? createStandaloneStructuredRecord({
    provider: opts?.provider ?? setup?.provider,
    model: opts?.model ?? setup?.model,
    effort: opts?.effort ?? setup?.effort,
  });
  showStandaloneStructuredChat(record.id);
  return record.id;
}

export function showProjectChat(): void {
  closeProjectListChat();
  standaloneChatOpen.set(false);
  if (get(chatScope) !== 'project') chatScope.set('project');
}
