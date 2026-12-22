import { describe, expect, it } from 'vitest';
import {
  chatAge,
  classifyChatBucket,
  formatSnoozeUntil,
  isEarlierChat,
  partitionSidebarChats,
  snoozePresets,
  type PartitionableChatRow,
} from './chatRecency';

const HOUR = 3_600_000;
const DAY = 86_400_000;

it('groups idle chats after a day and keeps pinned, active, status and search rows visible', () => {
  const chat = { updatedAt: 0 };
  expect(isEarlierChat(chat, DAY - 1, false, false, false)).toBe(false);
  expect(isEarlierChat(chat, DAY, false, false, false)).toBe(true);
  expect(isEarlierChat({ ...chat, pinned: true }, DAY, false, false, false)).toBe(false);
  expect(isEarlierChat(chat, DAY, true, false, false)).toBe(false);
  expect(isEarlierChat(chat, DAY, false, true, false)).toBe(false);
  expect(isEarlierChat(chat, DAY, false, false, true)).toBe(false);
});

it('formats compact ages including clock skew', () => {
  expect([-1, 0, 59, 60, 1439, 1440].map(minutes => chatAge(0, minutes * 60000)))
    .toEqual(['Just now', 'Just now', '59m', '1h', '23h', '1d']);
});

describe('attention buckets (pinned, active, snoozed, settled)', () => {
  const now = new Date('2026-12-22T12:00:00Z').getTime();

  function row(overrides: Partial<PartitionableChatRow['record']> & {
    id?: string;
    active?: boolean;
    statusKind?: PartitionableChatRow['statusKind'];
  } = {}) {
    return {
      id: overrides.id ?? 'c1',
      record: {
        updatedAt: overrides.updatedAt ?? now - 10 * 60_000,
        pinned: overrides.pinned,
        settledAt: overrides.settledAt,
        snoozedUntil: overrides.snoozedUntil,
      },
      active: overrides.active ?? false,
      statusKind: overrides.statusKind ?? null,
    };
  }

  it('keeps working, needs-input and failed chats in active even when snoozed or settled', () => {
    expect(classifyChatBucket(row({ statusKind: 'working', snoozedUntil: now + HOUR }), now, false)).toBe('active');
    expect(classifyChatBucket(row({ statusKind: 'needs-input', snoozedUntil: now + HOUR }), now, false)).toBe('active');
    expect(classifyChatBucket(row({ statusKind: 'failed', settledAt: now - 1000 }), now, false)).toBe('active');
  });

  it('partitions pinned, active, snoozed (soonest first) and settled chats', () => {
    const rows = [
      row({ id: 'pinned-1', pinned: true, settledAt: now - 500 }),
      row({ id: 'working-1', statusKind: 'working' }),
      row({ id: 'done-1', statusKind: 'unread' }),
      row({ id: 'snooze-late', snoozedUntil: now + 4 * HOUR }),
      row({ id: 'snooze-soon', snoozedUntil: now + HOUR }),
      row({ id: 'snooze-expired', snoozedUntil: now - 1000 }),
      row({ id: 'settled-manual', settledAt: now - 10_000 }),
      row({ id: 'settled-7d', updatedAt: now - 7 * DAY - 1 }),
      row({ id: 'active-old', updatedAt: now - 7 * DAY - 1, active: true }),
    ];
    const result = partitionSidebarChats(rows, now, false);
    expect(result.pinned.map((r) => r.id)).toEqual(['pinned-1']);
    expect(result.active.map((r) => r.id)).toEqual(['working-1', 'done-1', 'snooze-expired', 'active-old']);
    expect(result.snoozed.map((r) => r.id)).toEqual(['snooze-soon', 'snooze-late']);
    expect(result.settled.map((r) => r.id)).toEqual(['settled-manual', 'settled-7d']);
  });

  it('surfaces snoozed and settled chats in active during search', () => {
    const rows = [
      row({ id: 'pinned', pinned: true }),
      row({ id: 'snoozed', snoozedUntil: now + HOUR }),
      row({ id: 'settled', settledAt: now - 1000 }),
    ];
    const result = partitionSidebarChats(rows, now, true);
    expect(result.pinned.map((r) => r.id)).toEqual(['pinned']);
    expect(result.active.map((r) => r.id)).toEqual(['snoozed', 'settled']);
    expect(result.snoozed).toEqual([]);
    expect(result.settled).toEqual([]);
  });

  it('formats snooze durations and builds presets in the future', () => {
    expect(formatSnoozeUntil(now + 30 * 60_000, now)).toBe('30m');
    expect(formatSnoozeUntil(now + 3 * HOUR, now)).toBe('3h');
    const presets = snoozePresets(now);
    expect(presets.length).toBe(4);
    for (const preset of presets) {
      expect(preset.until).toBeGreaterThan(now);
    }
  });
});
