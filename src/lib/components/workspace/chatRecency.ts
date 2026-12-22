const DAY = 86_400_000;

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
