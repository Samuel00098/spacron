import { chatTurns, turnElapsed, type TurnRow } from '../shared/chatTurns';

export interface TurnInfo { startedAt: number | null; endedAt: number | null; live: boolean }

interface Message {
  id: string;
  kind: string;
  text: string;
  at?: number;
  handover?: unknown;
  images?: string[];
  media?: unknown[];
  pastQuestions?: string[];
  calls?: Message[];
}

function turnRow(row: Message): TurnRow {
  const time = row.at ?? null;
  if (row.kind === 'activity') {
    const calls = row.calls ?? [row];
    return { id: row.id, kind: 'activity', time: calls[0].at ?? null, lastTime: calls[calls.length - 1].at ?? null };
  }
  if (row.kind === 'assistant') {
    // Pictures, visuals and questions stay in view, like on the desktop.
    const keep = Boolean(row.images?.length || row.media?.length || row.pastQuestions?.length || /^ *::spacron-visual\{/m.test(row.text));
    return { id: row.id, kind: 'assistant', time, keep };
  }
  return { id: row.id, kind: row.kind === 'user' ? 'user' : row.kind === 'divider' && !row.handover ? 'notice' : 'other', time };
}

/**
 * Adds one "Worked for …" row under each message and moves the steps that led to
 * the answer into it. Takes and returns rows newest first. While `live`, the
 * latest turn keeps its steps in the thread.
 */
export function foldTurns<T extends Message>(newest: readonly T[], live: boolean) {
  type Row = T | { id: string; kind: 'turn'; text: string; turn: TurnInfo; steps: T[] };
  const rows = [...newest].reverse();
  const turns = chatTurns(rows.map(turnRow));
  const headers = new Map<number, Row>();
  const folded = new Set<number>();
  turns.forEach((turn, i) => {
    const working = live && i === turns.length - 1;
    const steps = working ? [] : turn.steps;
    const { startedAt, endedAt } = turn;
    // Nothing to say about a message that has no answer yet.
    const answered = (turns[i + 1]?.start ?? rows.length) > turn.start + 1;
    if (!working && !steps.length && (!answered || !turnElapsed(startedAt, endedAt))) return;
    steps.forEach(step => folded.add(step));
    headers.set(turn.start, {
      id: `turn:${turn.id}`, kind: 'turn', text: '',
      turn: { startedAt, endedAt: turnElapsed(startedAt, endedAt) == null ? null : endedAt, live: working },
      steps: steps.map(step => rows[step]),
    });
  });
  const out: Row[] = [];
  rows.forEach((row, i) => {
    if (!folded.has(i)) out.push(row);
    const header = headers.get(i);
    if (header) out.push(header);
  });
  return out.reverse();
}

export function workedLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
