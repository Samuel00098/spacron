import { describe, expect, it } from 'vitest';
import {
  chatAge,
  classifyChatBucket,
  formatSnoozeUntil,
  isEarlierChat,
  partitionSidebarChats,
  snoozePresets,
  snoozeWakeLabel,
  SNOOZE_INDEFINITELY,
  type PartitionableChatRow,
} from './chatRecency';
import {
  formatAutoSettleDuration,
  normalizeChatAutoSettleMs,
  splitAutoSettleDuration,
} from '$lib/stores/chatViewSettings';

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
    turnSince?: number;
  } = {}) {
    const id = overrides.id ?? 'c1';
    return {
      id,
      record: {
        id,
        createdAt: overrides.createdAt ?? now - 20 * 60_000,
        updatedAt: overrides.updatedAt ?? now - 10 * 60_000,
        pinned: overrides.pinned,
        settledAt: overrides.settledAt,
        snoozedUntil: overrides.snoozedUntil,
      },
      active: overrides.active ?? false,
      statusKind: overrides.statusKind ?? null,
      turnSince: overrides.turnSince,
    };
  }

  it('surfaces urgent snoozed chats but keeps settled threads in place', () => {
    expect(classifyChatBucket(row({ statusKind: 'working', snoozedUntil: now + HOUR }), now, false)).toBe('active');
    expect(classifyChatBucket(row({ statusKind: 'needs-input', snoozedUntil: now + HOUR }), now, false)).toBe('active');
    for (const statusKind of ['failed', 'working', 'needs-input'] as const) {
      const thread = row({ statusKind, settledAt: now - 1000, active: true });
      const result = partitionSidebarChats([thread], now, false);
      expect(result.settled).toEqual([thread]);
      expect(result.running).toEqual([]);
    }
  });

  it('partitions pinned, active, snoozed (soonest first) and settled chats', () => {
    const rows = [
      row({ id: 'pinned-1', pinned: true, updatedAt: now - 7 * DAY - 1 }),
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
    expect(result.active.map((r) => r.id)).toEqual(['done-1', 'snooze-expired', 'active-old']);
    expect(result.running.map((r) => r.id)).toEqual(['working-1']);
    expect(result.snoozed.map((r) => r.id)).toEqual(['snooze-soon', 'snooze-late']);
    expect(result.settled.map((r) => r.id)).toEqual(['settled-manual', 'settled-7d']);
  });

  it('puts a pinned chat away when asked, and back among the pinned ones after', () => {
    const bucket = (patch: Parameters<typeof row>[0]) => classifyChatBucket(row({ pinned: true, ...patch }), now, false);
    expect(bucket({ snoozedUntil: now + HOUR })).toBe('snoozed');
    expect(bucket({ snoozedUntil: now - 1 })).toBe('pinned');
    expect(bucket({ settledAt: now - 1 })).toBe('settled');
    expect(bucket({ settledAt: now - 1, statusKind: 'working' })).toBe('settled');
  });

  it('keeps pinned chats above running ones, even while they work', () => {
    const rows = [
      row({ id: 'pinned-idle', pinned: true }),
      row({ id: 'older-turn', statusKind: 'working', turnSince: now - 5000, updatedAt: now }),
      row({ id: 'idle' }),
      row({ id: 'newer-turn', statusKind: 'needs-input', turnSince: now - 1000, updatedAt: now - HOUR }),
      row({ id: 'pinned-turn', pinned: true, statusKind: 'working', turnSince: now - 9000 }),
    ];
    const result = partitionSidebarChats(rows, now, false);
    expect(result.running.map((r) => r.id)).toEqual(['newer-turn', 'older-turn']);
    expect(result.pinned.map((r) => r.id)).toEqual(['pinned-idle', 'pinned-turn']);
    // Activity never reorders them.
    expect(partitionSidebarChats([...rows].reverse(), now, false).pinned.map((r) => r.id)).toEqual(['pinned-idle', 'pinned-turn']);
    expect(result.active.map((r) => r.id)).toEqual(['idle']);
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
    for (const preset of presets) {
      expect(preset.until).toBeGreaterThan(now);
    }
  });

  it('orders the menu by time and drops This evening once it has passed', () => {
    const ids = (at: Date) => snoozePresets(at.getTime()).map((preset) => preset.id);
    // Local times, like the menu itself. 22 December 2026 is a Tuesday.
    expect(ids(new Date(2026, 11, 22, 15, 57))).toEqual(['1h', 'evening', '3h', 'tomorrow', 'week', 'indefinitely']);
    expect(ids(new Date(2026, 11, 22, 18, 0))).toEqual(['1h', '3h', 'tomorrow', 'week', 'indefinitely']);
  });

  it('keeps tied running chats in deterministic order even when updatedAt order flips', () => {
    const first = row({ id: 'chat-a', statusKind: 'working', createdAt: now - 5_000, updatedAt: now - 100 });
    const second = row({ id: 'chat-b', statusKind: 'working', createdAt: now - 1_000, updatedAt: now - 500 });
    expect(partitionSidebarChats([first, second], now, false).running.map((r) => r.id)).toEqual(['chat-b', 'chat-a']);
    // Flip input order and updatedAt as happens when streaming chunks arrive.
    const firstUpdated = { ...first, record: { ...first.record, updatedAt: now + 500 } };
    expect(partitionSidebarChats([firstUpdated, second], now, false).running.map((r) => r.id)).toEqual(['chat-b', 'chat-a']);
  });

  it('uses custom quick snooze presets from Settings', () => {
    const at = new Date(2026, 11, 22, 12, 0).getTime();
    const presets = snoozePresets(at, { morning: '09:00', evening: '18:00', weekday: 1, quickMinutes: [15, 120, 2880] });
    expect(presets.map((preset) => preset.id)).toEqual(['15m', '2h', 'evening', 'tomorrow', '2d', 'week', 'indefinitely']);
    expect(presets.find((preset) => preset.id === '15m')?.label).toBe('In 15 minutes');
    expect(presets.find((preset) => preset.id === '2h')?.label).toBe('In 2 hours');
    expect(presets.find((preset) => preset.id === '2d')?.label).toBe('In 2 days');
  });

  it('uses the times and weekday from Settings', () => {
    const at = new Date(2026, 11, 22, 12, 0).getTime();
    const until = Object.fromEntries(
      snoozePresets(at, { morning: '07:30', evening: '20:15', weekday: 2 }).map((preset) => [preset.id, preset.until]));
    expect(until.evening).toBe(new Date(2026, 11, 22, 20, 15).getTime());
    expect(until.tomorrow).toBe(new Date(2026, 11, 23, 7, 30).getTime());
    // Today is that weekday, so next week is seven days off.
    expect(until.week).toBe(new Date(2026, 11, 29, 7, 30).getTime());
  });

  it('labels an indefinite snooze without a date', () => {
    expect(formatSnoozeUntil(SNOOZE_INDEFINITELY, now)).toBe('No date');
    expect(snoozeWakeLabel(SNOOZE_INDEFINITELY, now)).toBe('Snoozed until you wake it');
  });

  it('respects custom auto-settle durations and disabling auto-settle', () => {
    const idle35m = row({ id: 'idle-35m', updatedAt: now - 35 * 60_000 });
    const manualSettled = row({ id: 'manual', settledAt: now - 1000, updatedAt: now - 5 * 60_000 });
    expect(classifyChatBucket(idle35m, now, false, 30 * 60_000)).toBe('settled');
    expect(classifyChatBucket(idle35m, now, false, 60 * 60_000)).toBe('active');
    expect(classifyChatBucket(idle35m, now, false, null)).toBe('active');
    expect(classifyChatBucket(manualSettled, now, false, null)).toBe('settled');

    const disabled = partitionSidebarChats([idle35m, manualSettled], now, false, null);
    expect(disabled.active.map((r) => r.id)).toEqual(['idle-35m']);
    expect(disabled.settled.map((r) => r.id)).toEqual(['manual']);
  });

  it('normalizes, splits, and formats custom auto-settle durations', () => {
    expect(normalizeChatAutoSettleMs(10_000)).toBe(60_000);
    expect(splitAutoSettleDuration(45 * 60_000)).toEqual({ amount: 45, unit: 'minutes' });
    expect(splitAutoSettleDuration(2 * HOUR)).toEqual({ amount: 2, unit: 'hours' });
    expect(splitAutoSettleDuration(7 * DAY)).toEqual({ amount: 7, unit: 'days' });
    expect(formatAutoSettleDuration(60_000)).toBe('1 minute');
    expect(formatAutoSettleDuration(HOUR)).toBe('1 hour');
    expect(formatAutoSettleDuration(DAY)).toBe('1 day');
    expect(formatAutoSettleDuration(3 * DAY)).toBe('3 days');
  });
});
