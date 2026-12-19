/**
 * Local cost dashboard + monthly budget alerts.
 *
 * Everything here is derived from the existing usage stats snapshot/overview
 * already loaded from local CLI transcripts. Budget settings live in
 * localStorage and no network or model call is ever made.
 */
import type { BreakdownEntry, DailyPoint, StatsSummary } from '$lib/stores/usageStats';

export const COST_BUDGET_STORAGE_KEY = 'spacron_cost_budget_usd';
export const COST_BUDGET_WARNING_PERCENT = 80;

export type BudgetStatus = 'unset' | 'unknown' | 'ok' | 'warning' | 'over';

export interface CostRow {
  key: string;
  label: string;
  costUsd: number;
  tokens: number;
  share: number | null;
}

export interface CostBudgetState {
  monthlyUsd: number | null;
  spentUsd: number | null;
  remainingUsd: number | null;
  percentUsed: number | null;
  status: BudgetStatus;
}

export interface CostDashboardInput {
  summary: StatsSummary;
  modelBreakdown?: BreakdownEntry[];
  projectBreakdown?: BreakdownEntry[];
  daily?: DailyPoint[];
  range?: string;
  now?: Date;
}

export interface CostDashboard {
  estimatedCostUsd: number | null;
  partialCost: boolean;
  hasEstimatedCost: boolean;
  unpricedModelCount: number;
  costSplit: {
    inputUsd: number | null;
    outputUsd: number | null;
    cacheReadUsd: number | null;
    cacheWriteUsd: number | null;
  };
  cacheSavingsUsd: number | null;
  costPerSessionUsd: number | null;
  costPerTurnUsd: number | null;
  topCostModels: CostRow[];
  topCostProjects: CostRow[];
  monthToDateUsd: number | null;
  projectedMonthUsd: number | null;
  budget: CostBudgetState;
  alerts: string[];
}

function tokensOf(entry: BreakdownEntry): number {
  return entry.inputTokens + entry.outputTokens + entry.cacheReadTokens + entry.cacheWriteTokens;
}

function costRows(entries: BreakdownEntry[] | undefined, totalCost: number | null): CostRow[] {
  const priced = (entries ?? []).filter(
    (entry) => typeof entry.estimatedCostUsd === 'number' && entry.estimatedCostUsd > 0,
  );
  return [...priced]
    .sort((a, b) => (b.estimatedCostUsd ?? 0) - (a.estimatedCostUsd ?? 0) || tokensOf(b) - tokensOf(a))
    .slice(0, 5)
    .map((entry) => ({
      key: entry.key,
      label: entry.label,
      costUsd: entry.estimatedCostUsd ?? 0,
      tokens: tokensOf(entry),
      share:
        totalCost && totalCost > 0 && entry.estimatedCostUsd != null
          ? entry.estimatedCostUsd / totalCost
          : null,
    }));
}

function daysInMonthUtc(now: Date): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
}

export function buildCostDashboard(input: CostDashboardInput, monthlyBudgetUsd: number | null): CostDashboard {
  const { summary, modelBreakdown, projectBreakdown, daily } = input;
  const now = input.now ?? new Date();
  const estimatedCostUsd =
    typeof summary.estimatedCostUsd === 'number' && Number.isFinite(summary.estimatedCostUsd)
      ? summary.estimatedCostUsd
      : null;
  const totalCost = estimatedCostUsd ?? 0;

  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const days = daily ?? [];
  const monthDays = days.filter((day) => day.day.startsWith(monthKey));
  let monthToDateUsd: number | null = null;
  if (monthDays.some((day) => typeof day.estimatedCostUsd === 'number')) {
    monthToDateUsd = monthDays.reduce(
      (sum, day) => sum + (typeof day.estimatedCostUsd === 'number' ? day.estimatedCostUsd : 0),
      0,
    );
  } else if (estimatedCostUsd !== null) {
    // We have priced usage somewhere in this range, just none in this month.
    monthToDateUsd = 0;
  }
  const dayOfMonth = now.getUTCDate();
  const projectedMonthUsd =
    monthToDateUsd !== null && dayOfMonth > 0
      ? (monthToDateUsd / dayOfMonth) * daysInMonthUtc(now)
      : null;

  const budgetUsd =
    typeof monthlyBudgetUsd === 'number' && Number.isFinite(monthlyBudgetUsd) && monthlyBudgetUsd > 0
      ? monthlyBudgetUsd
      : null;
  let status: BudgetStatus = 'unset';
  let percentUsed: number | null = null;
  let remainingUsd: number | null = null;
  if (budgetUsd !== null) {
    if (monthToDateUsd === null) {
      status = 'unknown';
    } else {
      percentUsed = (monthToDateUsd / budgetUsd) * 100;
      remainingUsd = budgetUsd - monthToDateUsd;
      status = percentUsed >= 100 ? 'over' : percentUsed >= COST_BUDGET_WARNING_PERCENT ? 'warning' : 'ok';
    }
  }

  const unpricedModelCount = (modelBreakdown ?? []).filter(
    (entry) => entry.estimatedCostUsd === null,
  ).length;

  const alerts: string[] = [];
  if (status === 'over' && monthToDateUsd !== null && budgetUsd !== null) {
    alerts.push(
      `Monthly budget exceeded: ${formatMoney(monthToDateUsd)} of ${formatMoney(budgetUsd)} spent this month.`,
    );
  } else if (status === 'warning' && monthToDateUsd !== null && budgetUsd !== null && percentUsed !== null) {
    alerts.push(
      `${Math.round(percentUsed)}% of the monthly budget used (${formatMoney(monthToDateUsd)} of ${formatMoney(budgetUsd)}).`,
    );
  }
  if (summary.hasPartialCost || unpricedModelCount > 0) {
    alerts.push('Some models have no published price, so the spend estimate is partial.');
  }
  if (summary.hasEstimatedCost) {
    alerts.push('Some costs are rough estimates priced from the closest listed model.');
  }

  return {
    estimatedCostUsd,
    partialCost: summary.hasPartialCost === true,
    hasEstimatedCost: summary.hasEstimatedCost === true,
    unpricedModelCount,
    costSplit: {
      inputUsd: summary.inputCostUsd ?? null,
      outputUsd: summary.outputCostUsd ?? null,
      cacheReadUsd: summary.cacheReadCostUsd ?? null,
      cacheWriteUsd: summary.cacheWriteCostUsd ?? null,
    },
    cacheSavingsUsd: summary.cacheSavingsUsd ?? null,
    costPerSessionUsd:
      estimatedCostUsd !== null && summary.sessions > 0 ? estimatedCostUsd / summary.sessions : null,
    costPerTurnUsd:
      estimatedCostUsd !== null && summary.turns > 0 ? estimatedCostUsd / summary.turns : null,
    topCostModels: costRows(modelBreakdown, estimatedCostUsd),
    topCostProjects: costRows(projectBreakdown, estimatedCostUsd),
    monthToDateUsd,
    projectedMonthUsd,
    budget: {
      monthlyUsd: budgetUsd,
      spentUsd: monthToDateUsd,
      remainingUsd,
      percentUsed,
      status,
    },
    alerts,
  };
}

function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** Read the locally stored monthly budget (USD), or null when unset. */
export function readCostBudget(): number | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(COST_BUDGET_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Persist (or clear with null) the monthly budget locally. Never touches the network. */
export function writeCostBudget(monthlyUsd: number | null): number | null {
  const normalized =
    typeof monthlyUsd === 'number' && Number.isFinite(monthlyUsd) && monthlyUsd > 0 ? monthlyUsd : null;
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized === null) localStorage.removeItem(COST_BUDGET_STORAGE_KEY);
      else localStorage.setItem(COST_BUDGET_STORAGE_KEY, String(normalized));
    }
  } catch {
    // Storage unavailable — budget still works for this session via component state.
  }
  return normalized;
}
