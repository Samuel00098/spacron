import { expect, it } from 'vitest';
import { sideChatOwner, subagentSideChatBelongsTo, type SideChat } from './side-chats';

const chat = (paneId: number, parentPaneId: number): SideChat => ({ paneId, parentPaneId, projectId: 'p' });
const records: Record<number, { id: string; listChat?: boolean; standalone?: boolean; side?: boolean }> = {
  [-1]: { id: 'thread', listChat: true },
  [-2]: { id: 'side', listChat: true, side: true },
  7: { id: 'room' },
};
const recordFor = (paneId: number) => records[paneId] ?? null;

it('gives a side chat to the chat it was opened from, through other side chats', () => {
  const first = chat(-2, -1);
  const nested = chat(-3, -2);
  expect(sideChatOwner(first, [first, nested], recordFor)?.id).toBe('thread');
  expect(sideChatOwner(nested, [first, nested], recordFor)?.id).toBe('thread');
});

it('leaves one opened from an agent room, or with an unknown parent, to every chat', () => {
  expect(sideChatOwner(chat(-4, 7), [], recordFor)).toBeNull();
  expect(sideChatOwner(chat(-4, 99), [], recordFor)).toBeNull();
  const loop = [chat(-5, -6), chat(-6, -5)];
  expect(sideChatOwner(loop[0], loop, recordFor)).toBeNull();
});

it('scopes subagent side chats strictly to their owning thread so foreign subagents do not inflate the count', () => {
  const sub: SideChat = { paneId: 10, parentPaneId: -1, parentRecordId: 'thread-a', projectId: 'p', subagent: true };
  expect(subagentSideChatBelongsTo({
    chat: sub,
    hasTrackedSubagent: true,
    trackedParentRecordId: 'thread-a',
    activeLayoutChatId: 'thread-a',
    activeProjectId: 'p',
  })).toBe(true);
  expect(subagentSideChatBelongsTo({
    chat: sub,
    hasTrackedSubagent: true,
    trackedParentRecordId: 'thread-a',
    activeLayoutChatId: 'thread-b',
    activeProjectId: 'p',
  })).toBe(false);
  // Orphaned / legacy room subagents without an owner record never bleed into a project list chat.
  expect(subagentSideChatBelongsTo({
    chat: { paneId: 11, parentPaneId: 7, projectId: 'p', subagent: true },
    hasTrackedSubagent: true,
    trackedParentRecordId: null,
    ownerRecordId: null,
    activeLayoutChatId: 'thread-a',
    activeProjectId: 'p',
  })).toBe(false);
  // Untracked subagents never appear.
  expect(subagentSideChatBelongsTo({
    chat: sub,
    hasTrackedSubagent: false,
    trackedParentRecordId: 'thread-a',
    activeLayoutChatId: 'thread-a',
    activeProjectId: 'p',
  })).toBe(false);
});
