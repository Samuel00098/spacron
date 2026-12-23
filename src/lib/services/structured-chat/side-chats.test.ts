import { expect, it } from 'vitest';
import { sideChatOwner, type SideChat } from './side-chats';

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
