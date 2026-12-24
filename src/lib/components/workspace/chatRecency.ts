import {
  DEFAULT_CHAT_AUTO_SETTLE_MS,
  DEFAULT_CHAT_SNOOZE_QUICK_MINUTES,
  DEFAULT_CHAT_SNOOZE_TIMES,
  formatSnoozeQuickMinutes,
  type ChatSnoozeTimes,
} from '$lib/stores/chatViewSettings';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const AUTO_SETTLE_IDLE_MS = DEFAULT_CHAT_AUTO_SETTLE_MS;

export function chatAge(updatedAt: number, now: number): string {
  const minutes = Math.floor((now - updatedAt) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

export function isEarlierChat(
  record: { updatedAt: number; pinned?: boolean },
  now: number,
  active: boolean,
  hasStatus: boolean,
  searching: boolean,
): boolean {
  return !searching && !active && !hasStatus && !record.pinned && now - record.updatedAt >= DAY;
}

/** Far enough ahead that the chat stays snoozed until someone wakes it. */
export const SNOOZE_INDEFINITELY = 8_640_000_000_000_000;

export interface SnoozePreset {
  id: string;
  label: string;
  until: number;
}

/** That day's `HH:MM`, `days` from now (calendar days, so clock changes keep the hour). */
function clockOn(now: number, days: number, time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
}

export function snoozePresets(now = Date.now(), times: ChatSnoozeTimes = DEFAULT_CHAT_SNOOZE_TIMES): SnoozePreset[] {
  const evening = clockOn(now, 0, times.evening);
  const tomorrow = clockOn(now, 1, times.morning);
  const daysToWeek = (times.weekday - new Date(now).getDay() + 7) % 7 || 7;
  const week = clockOn(now, daysToWeek, times.morning);
  const quickList = times.quickMinutes ?? [...DEFAULT_CHAT_SNOOZE_QUICK_MINUTES];
  const quickPresets = quickList.map((minutes) => {
    const { id, label } = formatSnoozeQuickMinutes(minutes);
    return { id, label, until: now + minutes * MINUTE };
  });
  const timed = [
    ...quickPresets,
    ...(evening > now ? [{ id: 'evening', label: 'This evening', until: evening }] : []),
    { id: 'tomorrow', label: 'Tomorrow', until: tomorrow },
    { id: 'week', label: 'Next week', until: week },
  ].sort((a, b) => a.until - b.until);
  return [
    ...timed,
    { id: 'indefinitely', label: 'Indefinitely', until: SNOOZE_INDEFINITELY },
  ];
}

function calendarDays(from: number, to: number): number {
  return Math.round((new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / DAY);
}

/** When a chat comes back: "4:57 PM", "Mon 9:00 AM" or "Jan 12, 9:00 AM". */
export function snoozeClock(until: number, now: number): string {
  const date = new Date(until);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = calendarDays(now, until);
  if (days <= 1) return time;
  if (days <= 7) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The same, as a sentence for the hover card and Settings. */
export function snoozeWakeLabel(until: number, now: number): string {
  if (until >= SNOOZE_INDEFINITELY) return 'Snoozed until you wake it';
  return `Back ${calendarDays(now, until) === 1 ? 'tomorrow ' : ''}${snoozeClock(until, now)}`;
}

/** Epoch ms as a `datetime-local` value, in local time. */
export function toLocalInput(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function formatSnoozeUntil(snoozedUntil: number, now: number): string {
  if (snoozedUntil >= SNOOZE_INDEFINITELY) return 'No date';
  const remaining = snoozedUntil - now;
  if (remaining <= 0) return 'Waking';
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(remaining / HOUR);
  if (hours < 24) return `${hours}h`;
  const days = calendarDays(now, snoozedUntil);
  if (days === 1) return 'Tomorrow';
  const target = new Date(snoozedUntil);
  return days <= 7
    ? target.toLocaleDateString(undefined, { weekday: 'short' })
    : target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export type ChatAttentionBucket = 'pinned' | 'active' | 'snoozed' | 'settled';

export interface PartitionableChatRow {
  record: {
    id?: string;
    createdAt?: number;
    updatedAt: number;
    pinned?: boolean;
    settledAt?: number | null;
    snoozedUntil?: number | null;
  };
  active: boolean;
  statusKind: 'working' | 'needs-input' | 'failed' | 'unread' | 'waiting' | null;
  /** When its turn started (epoch ms), while it has one. */
  turnSince?: number | null;
}

export function classifyChatBucket(
  row: PartitionableChatRow,
  now: number,
  searching: boolean,
  autoSettleIdleMs: number | null = AUTO_SETTLE_IDLE_MS,
): ChatAttentionBucket {
  if (searching) return row.record.pinned ? 'pinned' : 'active';
  const urgent = row.statusKind === 'working' || row.statusKind === 'needs-input' || row.statusKind === 'failed';
  const shown = row.record.pinned ? 'pinned' : 'active';
  if (urgent) return shown;
  if (typeof row.record.snoozedUntil === 'number' && row.record.snoozedUntil > now) {
    return 'snoozed';
  }
  if (row.record.settledAt) {
    return 'settled';
  }
  // Put away by the user, a pinned chat keeps its pin for when it is back. It never settles on its own.
  if (row.record.pinned) return 'pinned';
  const hasAnyStatus = row.statusKind !== null;
  if (
    autoSettleIdleMs != null
    && autoSettleIdleMs > 0
    && !row.active
    && !hasAnyStatus
    && now - row.record.updatedAt >= autoSettleIdleMs
  ) {
    return 'settled';
  }
  return 'active';
}

export function partitionSidebarChats<T extends PartitionableChatRow>(
  rows: readonly T[],
  now: number,
  searching: boolean,
  autoSettleIdleMs: number | null = AUTO_SETTLE_IDLE_MS,
): {
  /** Above everything else, working or not, in an order that activity never changes. */
  pinned: T[];
  /** Unpinned chats with a turn under way. */
  running: T[];
  active: T[];
  snoozed: T[];
  settled: T[];
} {
  const running: T[] = [];
  const pinned: T[] = [];
  const active: T[] = [];
  const snoozed: T[] = [];
  const settled: T[] = [];
  for (const row of rows) {
    if (!row.record.pinned && (row.statusKind === 'working' || row.statusKind === 'needs-input')) {
      running.push(row);
      continue;
    }
    const bucket = classifyChatBucket(row, now, searching, autoSettleIdleMs);
    if (bucket === 'pinned') pinned.push(row);
    else if (bucket === 'snoozed') snoozed.push(row);
    else if (bucket === 'settled') settled.push(row);
    else active.push(row);
  }
  pinned.sort((a, b) =>
    (b.record.createdAt ?? 0) - (a.record.createdAt ?? 0)
    || (a.record.id ?? '').localeCompare(b.record.id ?? ''),
  );
  // Newest turn first, with deterministic tie-breakers so `updatedAt` (which
  // ticks on every streamed step) can never make two running chats trade places.
  running.sort((a, b) =>
    (b.turnSince ?? 0) - (a.turnSince ?? 0)
    || (b.record.createdAt ?? 0) - (a.record.createdAt ?? 0)
    || (a.record.id ?? '').localeCompare(b.record.id ?? ''),
  );
  // Snoozed sorted by soonest wake time first.
  snoozed.sort((a, b) => (a.record.snoozedUntil ?? 0) - (b.record.snoozedUntil ?? 0));
  return { running, pinned, active, snoozed, settled };
}
