import { describe, expect, it } from 'vitest';
import {
  buildCostDashboard,
  readCostBudget,
  writeCostBudget,
} from './cost-dashboard';
import type { BreakdownEntry, DailyPoint, StatsSummary } from '$lib/stores/usageStats';

function summary(over: Partial<StatsSummary> = {}): StatsSummary {
  return {
    sessions: 2,
    turns: 10,
    zeroCacheReadTurns: 0,
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 2000,
    cacheWriteTokens: 100,
    cacheReuseRate: 0.66,
    estimatedCostUsd: 1.5,
    hasPartialCost: false,
    inputCostUsd: 0.4,
    outputCostUsd: 0.9,
    cacheReadCostUsd: 0.1,
    cacheWriteCostUsd: 0.1,
    cacheSavingsUsd: 0.25,
    topModel: 'gpt',
    topProject: 'Shop',
    ...over,
  };
}

function entry(over: Partial<BreakdownEntry> = {}): BreakdownEntry {
  return {
    key: 'gpt',
    label: 'GPT',
    sessions: 1,
    turns: 5,
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: 1,
    ...over,
  };
}

function day(dayKey: string, cost: number | null): DailyPoint {
  return {
    day: dayKey,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: cost,
  };
}

describe('buildCostDashboard', () => {
  it('derives spend split, per-session/turn cost and top cost drivers', () => {
    const data = buildCostDashboard(
      {
        summary: summary(),
        modelBreakdown: [
          entry({ key: 'cheap', label: 'Cheap', estimatedCostUsd: 0.2 }),
          entry({ key: 'gpt', label: 'GPT', estimatedCostUsd: 1.0 }),
          entry({ key: 'unpriced', label: 'Local', estimatedCostUsd: null }),
        ],
        projectBreakdown: [entry({ key: 'p1', label: 'Shop', estimatedCostUsd: 1.5 })],
        daily: [day('2026-12-01', 0.5), day('2026-12-02', 0.5)],
        now: new Date(Date.UTC(2026, 11, 10)),
      },
      null,
    );

    expect(data.estimatedCostUsd).toBe(1.5);
    expect(data.costPerSessionUsd).toBe(0.75);
    expect(data.costPerTurnUsd).toBe(0.15);
    expect(data.topCostModels.map((row) => row.key)).toEqual(['gpt', 'cheap']);
    expect(data.topCostModels[0].share).toBeCloseTo(1 / 1.5);
    expect(data.topCostProjects[0].label).toBe('Shop');
    expect(data.cacheSavingsUsd).toBe(0.25);
    expect(data.unpricedModelCount).toBe(1);
    expect(data.budget.status).toBe('unset');
    expect(data.alerts.some((alert) => alert.includes('no published price'))).toBe(true);
  });

  it('computes month-to-date and projects the month run-rate', () => {
    const data = buildCostDashboard(
      {
        summary: summary({ estimatedCostUsd: 120 }),
        daily: [
          day('2026-11-30', 100),
          day('2026-12-01', 10),
          day('2026-12-10', 15),
        ],
        now: new Date(Date.UTC(2026, 11, 10)),
      },
      100,
    );

    expect(data.monthToDateUsd).toBe(25);
    // 25 over 10 days of a 31-day month.
    expect(data.projectedMonthUsd).toBeCloseTo(77.5);
    expect(data.budget.status).toBe('ok');
    expect(data.budget.percentUsed).toBe(25);
    expect(data.budget.remainingUsd).toBe(75);
  });

  it('flags warning at 80% and over at 100% of the monthly budget', () => {
    const warning = buildCostDashboard(
      {
        summary: summary(),
        daily: [day('2026-12-05', 85)],
        now: new Date(Date.UTC(2026, 11, 5)),
      },
      100,
    );
    expect(warning.budget.status).toBe('warning');
    expect(warning.alerts[0]).toContain('85% of the monthly budget');

    const over = buildCostDashboard(
      {
        summary: summary(),
        daily: [day('2026-12-05', 130)],
        now: new Date(Date.UTC(2026, 11, 5)),
      },
      100,
    );
    expect(over.budget.status).toBe('over');
    expect(over.budget.remainingUsd).toBe(-30);
    expect(over.alerts[0]).toContain('Monthly budget exceeded');
  });

  it('reports unknown budget status when costs are unavailable rather than pretending zero', () => {
    const data = buildCostDashboard(
      {
        summary: summary({ estimatedCostUsd: null, hasPartialCost: true }),
        daily: [day('2026-12-05', null)],
        now: new Date(Date.UTC(2026, 11, 5)),
      },
      50,
    );
    expect(data.estimatedCostUsd).toBeNull();
    expect(data.monthToDateUsd).toBeNull();
    expect(data.budget.status).toBe('unknown');
    expect(data.costPerSessionUsd).toBeNull();
  });

  it('does not count last month spend toward this month budget', () => {
    const data = buildCostDashboard(
      {
        summary: summary({ estimatedCostUsd: 40 }),
        daily: [day('2026-11-28', 40)],
        now: new Date(Date.UTC(2026, 11, 2)),
      },
      100,
    );
    expect(data.monthToDateUsd).toBe(0);
    expect(data.budget.status).toBe('ok');
  });
});

describe('local budget persistence', () => {
  it('writes, reads and clears the budget locally', () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
    try {
      expect(readCostBudget()).toBeNull();
      expect(writeCostBudget(75)).toBe(75);
      expect(readCostBudget()).toBe(75);
      expect(writeCostBudget(0)).toBeNull();
      expect(readCostBudget()).toBeNull();
      expect(writeCostBudget(Number.NaN)).toBeNull();
    } finally {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});
