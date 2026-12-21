import { statusTone, type StatusTone } from './chatStatus';

export type ArenaPlacement = 'empty' | 'copy' | 'git';

export type ArenaCost = { amount: number; currency: string };

export type ArenaCompetitorView = {
  index: number;
  chatId: string | null;
  command: string;
  name: string;
  brand?: string;
  model: string | null;
  effort: string | null;
  worktreePath: string | null;
  branch: string | null;
  hasFiles: boolean;
  error: string | null;
  running: boolean;
  phase: string;
  elapsedMs: number;
  since: number | null;
  cost: ArenaCost | null;
  estimatedUsd: number | null;
  tokens: number | null;
  latestReply: string | null;
};

export type ArenaRunView = {
  id: string;
  task: string;
  matchName?: string;
  ranks?: number[];
  createdAt: number;
  competitors: ArenaCompetitorView[];
};

export type ArenaAgentOption = {
  id: string;
  command: string;
  name: string;
  installed: boolean;
  brand?: string;
};

export type ArenaSlotDraft = {
  id: number;
  command: string;
  name: string;
  brand?: string;
  model?: string;
  effort?: string;
};

export function formatArenaDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatArenaMoney(amount: number, currency = 'USD'): string {
  const decimals = amount > 0 && amount < 0.01 ? 4 : 2;
  return `${currency === 'USD' ? '$' : `${currency} `}${amount.toFixed(decimals)}`;
}

export function hasDuplicateSlots(slots: readonly ArenaSlotDraft[]): boolean {
  const filled = slots.filter((slot) => Boolean(slot.command));
  const keys = new Set(filled.map((slot) => JSON.stringify([slot.command, slot.model || '', slot.effort || ''])));
  return keys.size < filled.length;
}

export function arenaRunSummary(run: ArenaRunView): { status: string; tone: StatusTone; runningCount: number } {
  const runningCount = run.competitors.filter((c) => c.running).length;
  if (run.competitors.some((c) => c.phase === 'Needs input')) {
    return { status: 'Needs input', tone: statusTone('Needs input'), runningCount };
  }
  if (runningCount > 0) {
    return { status: runningCount === 1 ? '1 running' : `${runningCount} running`, tone: 'ok', runningCount };
  }
  if (run.competitors.length > 0 && run.competitors.every((c) => Boolean(c.error) || c.phase === 'Failed')) {
    return { status: 'Failed', tone: 'bad', runningCount: 0 };
  }
  if (run.competitors.some((c) => Boolean(c.error) || c.phase === 'Failed')) {
    return { status: 'Partial', tone: 'warn', runningCount: 0 };
  }
  return { status: 'Finished', tone: 'idle', runningCount: 0 };
}

export function competitorLabel(competitor: Pick<ArenaCompetitorView, 'index' | 'name'>, revealed: boolean): string {
  return revealed ? competitor.name : `Competitor ${competitor.index}`;
}

export type ArenaGridLayout = {
  columns: number;
  rows: number;
  scrollable: boolean;
  rowMinHeight: number;
};

/**
 * Computes a balanced side-by-side grid for N opened Arena competitors.
 * - 1 -> 1x1
 * - 2 -> 2x1 (side by side)
 * - 3 -> 3x1 on wide screens (>= 760px), otherwise 2x2
 * - 4 -> 2x2 (two up, two at the bottom)
 * - 5..6+ -> 3 columns on wide screens (>= 820px), otherwise 2 columns
 */
export function resolveArenaGrid(count: number, width: number, height: number): ArenaGridLayout {
  const n = Math.max(1, Math.floor(count));
  if (n === 1) return { columns: 1, rows: 1, scrollable: false, rowMinHeight: 0 };

  let columns: number;
  if (n === 2) {
    columns = 2;
  } else if (n === 3) {
    columns = width >= 760 ? 3 : 2;
  } else if (n === 4) {
    columns = 2;
  } else {
    columns = width >= 820 ? 3 : 2;
  }

  const rows = Math.ceil(n / columns);
  const availableHeight = Math.max(160, height - 56);
  const perRow = availableHeight / rows;
  const minFitHeight = rows <= 2 ? 120 : 165;
  const scrollable = perRow < minFitHeight;
  const rowMinHeight = scrollable ? Math.max(180, Math.round(availableHeight * 0.48)) : 0;

  return { columns, rows, scrollable, rowMinHeight };
}

export function formatArenaTimestamp(ts: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function sampleArenaRuns(): ArenaRunView[] {
  const now = Date.now();
  return [
    {
      id: 'sample-arena-1',
      task: 'Build a clean responsive pricing section with monthly and yearly toggle',
      createdAt: now - 12 * 60_000,
      competitors: [
        {
          index: 1,
          chatId: 'sample-arena-c1',
          command: 'codex',
          name: 'Codex',
          brand: 'codex',
          model: 'gpt-5.4',
          effort: 'high',
          worktreePath: null,
          branch: null,
          hasFiles: false,
          error: null,
          running: false,
          phase: 'Idle',
          elapsedMs: 42_000,
          since: null,
          cost: { amount: 0.03, currency: 'USD' },
          estimatedUsd: 0.03,
          tokens: 9420,
          latestReply: 'Created a three-tier pricing layout with an accessible billing switch and smooth keyboard focus rings.',
        },
        {
          index: 2,
          chatId: 'sample-arena-c2',
          command: 'claude',
          name: 'Claude Code',
          brand: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'medium',
          worktreePath: null,
          branch: null,
          hasFiles: false,
          error: null,
          running: false,
          phase: 'Idle',
          elapsedMs: 36_000,
          since: null,
          cost: { amount: 0.04, currency: 'USD' },
          estimatedUsd: 0.04,
          tokens: 11280,
          latestReply: 'Implemented a monochrome bento pricing grid with annual savings badges and mobile stacking.',
        },
      ],
    },
  ];
}
