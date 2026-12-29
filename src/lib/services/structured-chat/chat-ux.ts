/**
 * Pure UX helpers for keyboard-first chat workflows:
 * - Stepping reasoning effort with Shift+ArrowUp / Shift+ArrowDown
 * - Picking the most recently archived/closed chat to reopen
 */
import type { StructuredSessionRecord } from './session-store';

/**
 * Step reasoning effort up (`delta = +1`) or down (`delta = -1`) within a
 * model's ordered `efforts` list. Returns `null` when stepping cannot change
 * the current effort (already at the boundary or fewer than 2 options).
 */
export function stepReasoningEffort(
  efforts: readonly string[],
  current: string | null | undefined,
  delta: 1 | -1,
): string | null {
  if (efforts.length < 2) return null;
  const idx = current ? efforts.indexOf(current) : -1;
  if (idx < 0) {
    return delta > 0 ? efforts[efforts.length - 1] : efforts[0];
  }
  const next = idx + delta;
  if (next < 0 || next >= efforts.length) return null;
  return efforts[next];
}

/**
 * Find the most recently closed or archived structured chat eligible to reopen.
 * Prefers chats belonging to `activeProjectId` when one is open, falling back
 * to any other archived/closed chat with conversation content.
 */
export function pickReopenableClosedChat(
  records: Iterable<StructuredSessionRecord>,
  activeProjectId?: string | null,
): StructuredSessionRecord | null {
  const candidates: StructuredSessionRecord[] = [];
  for (const r of records) {
    if (!r || r.side || r.fromPill) continue;
    const isClosedOrArchived = Boolean(r.archived) || r.lifecycle === 'closed';
    if (!isClosedOrArchived) continue;
    const hasContent = Boolean(r.nativeSessionId || r.lastSeq > 0 || (r.title && !r.titleAuto));
    if (!hasContent) continue;
    candidates.push(r);
  }
  if (!candidates.length) return null;

  const sortTime = (r: StructuredSessionRecord) => r.archivedAt ?? r.updatedAt ?? r.createdAt ?? 0;
  candidates.sort((a, b) => {
    const aMatch = activeProjectId && a.projectId === activeProjectId ? 1 : 0;
    const bMatch = activeProjectId && b.projectId === activeProjectId ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return sortTime(b) - sortTime(a);
  });
  return candidates[0] ?? null;
}
