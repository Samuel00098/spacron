const HOUR = 3_600_000;
const DAY = 86_400_000;
const AUTO_SETTLE_IDLE_MS = 7 * DAY;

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

export interface SnoozePreset {
  id: string;
  label: string;
  until: number;
}

export function snoozePresets(now = Date.now()): SnoozePreset[] {
  const tomorrow = new Date(now + DAY);
  tomorrow.setHours(9, 0, 0, 0);
  const nextWeek = new Date(now + 7 * DAY);
  nextWeek.setHours(9, 0, 0, 0);
  return [
    { id: '1h', label: 'In 1 hour', until: now + HOUR },
    { id: '4h', label: 'In 4 hours', until: now + 4 * HOUR },
    { id: 'tomorrow', label: 'Tomorrow 9:00 AM', until: tomorrow.getTime() },
    { id: 'week', label: 'Next week', until: nextWeek.getTime() },
  ];
}

export function formatSnoozeUntil(snoozedUntil: number, now: number): string {
  const remaining = snoozedUntil - now;
  if (remaining <= 0) return 'Waking';
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(remaining / HOUR);
  if (hours < 24) return `${hours}h`;
  const target = new Date(snoozedUntil);
  const current = new Date(now);
  const diffDays = Math.round((new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
    - new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime()) / DAY);
  if (diffDays === 1) return 'Tomorrow';
  return target.toLocaleDateString(undefined, { weekday: 'short' });
}

export type ChatAttentionBucket = 'pinned' | 'active' | 'snoozed' | 'settled';

export interface PartitionableChatRow {
  record: {
    updatedAt: number;
    pinned?: boolean;
    settledAt?: number | null;
    snoozedUntil?: number | null;
  };
  active: boolean;
  statusKind: 'working' | 'needs-input' | 'failed' | 'unread' | 'waiting' | null;
}

export function classifyChatBucket(
  row: PartitionableChatRow,
  now: number,
  searching: boolean,
): ChatAttentionBucket {
  if (searching) return row.record.pinned ? 'pinned' : 'active';
  const urgent = row.statusKind === 'working' || row.statusKind === 'needs-input' || row.statusKind === 'failed';
  if (row.record.pinned) return 'pinned';
  if (urgent) return 'active';
  if (typeof row.record.snoozedUntil === 'number' && row.record.snoozedUntil > now) {
    return 'snoozed';
  }
  if (row.record.settledAt) {
    return 'settled';
  }
  const hasAnyStatus = row.statusKind !== null;
  if (!row.active && !hasAnyStatus && now - row.record.updatedAt >= AUTO_SETTLE_IDLE_MS) {
    return 'settled';
  }
  return 'active';
}

export function partitionSidebarChats<T extends PartitionableChatRow>(
  rows: readonly T[],
  now: number,
  searching: boolean,
): {
  pinned: T[];
  active: T[];
  snoozed: T[];
  settled: T[];
} {
  const pinned: T[] = [];
  const active: T[] = [];
  const snoozed: T[] = [];
  const settled: T[] = [];
  for (const row of rows) {
    const bucket = classifyChatBucket(row, now, searching);
    if (bucket === 'pinned') pinned.push(row);
    else if (bucket === 'snoozed') snoozed.push(row);
    else if (bucket === 'settled') settled.push(row);
    else active.push(row);
  }
  // Snoozed sorted by soonest wake time first.
  snoozed.sort((a, b) => (a.record.snoozedUntil ?? 0) - (b.record.snoozedUntil ?? 0));
  return { pinned, active, snoozed, settled };
}
