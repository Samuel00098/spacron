import { expect, it } from 'vitest';
import { chatAge, isEarlierChat } from './chatRecency';

it('groups idle chats after a day and keeps pinned, active, status and search rows visible', () => {
  const day = 86_400_000;
  const chat = { updatedAt: 0 };
  expect(isEarlierChat(chat, day - 1, false, false, false)).toBe(false);
  expect(isEarlierChat(chat, day, false, false, false)).toBe(true);
  expect(isEarlierChat({ ...chat, pinned: true }, day, false, false, false)).toBe(false);
  expect(isEarlierChat(chat, day, true, false, false)).toBe(false);
  expect(isEarlierChat(chat, day, false, true, false)).toBe(false);
  expect(isEarlierChat(chat, day, false, false, true)).toBe(false);
});

it('formats compact ages including clock skew', () => {
  expect([-1, 0, 59, 60, 1439, 1440].map(minutes => chatAge(0, minutes * 60000)))
    .toEqual(['Just now', 'Just now', '59m', '1h', '23h', '1d']);
});
