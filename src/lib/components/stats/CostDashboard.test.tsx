// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import CostDashboard from './CostDashboard';
import { COST_BUDGET_STORAGE_KEY } from '$lib/services/cost-dashboard';
import type { BreakdownEntry, DailyPoint, StatsSummary } from '$lib/stores/usageStats';

const SAMPLE_SUMMARY: StatsSummary = {
  sessions: 559,
  turns: 28_703,
  zeroCacheReadTurns: 0,
  inputTokens: 120_000_000,
  outputTokens: 18_000_000,
  cacheReadTokens: 4_800_000_000,
  cacheWriteTokens: 50_000_000,
  cacheReuseRate: 0.96,
  estimatedCostUsd: 1435.18,
  hasPartialCost: true,
  hasEstimatedCost: true,
  inputCostUsd: 154.07,
  outputCostUsd: 246.27,
  cacheReadCostUsd: 900.0,
  cacheWriteCostUsd: 134.84,
  cacheSavingsUsd: 12766.15,
  topModel: 'claude-opus-5-5',
  topProject: 'Samuel Works/spacron',
};

const SAMPLE_MODELS: BreakdownEntry[] = [
  {
    key: 'claude-opus-5-5',
    label: 'claude-opus-5-5',
    sessions: 210,
    turns: 8000,
    inputTokens: 50_000_000,
    outputTokens: 6_000_000,
    cacheReadTokens: 1_900_000_000,
    cacheWriteTokens: 7_110_000,
    estimatedCostUsd: 648.44,
  },
  {
    key: 'gemini-4-neon',
    label: 'gemini-4-neon',
    sessions: 120,
    turns: 4000,
    inputTokens: 20_000_000,
    outputTokens: 3_000_000,
    cacheReadTokens: 806_050_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 306.47,
  },
];

const SAMPLE_PROJECTS: BreakdownEntry[] = [
  {
    key: 'Samuel Works/spacron',
    label: 'Samuel Works/spacron',
    sessions: 300,
    turns: 12_000,
    inputTokens: 60_000_000,
    outputTokens: 8_000_000,
    cacheReadTokens: 2_225_860_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 593.63,
  },
];

function currentMonthDay(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const SAMPLE_DAILY: DailyPoint[] = [
  {
    day: currentMonthDay(),
    inputTokens: 10_000_000,
    outputTokens: 2_000_000,
    cacheReadTokens: 400_000_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 452.99,
  },
];

let storageMap: Map<string, string>;

beforeEach(() => {
  storageMap = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => void storageMap.set(key, String(value)),
      removeItem: (key: string) => void storageMap.delete(key),
      clear: () => storageMap.clear(),
      key: () => null,
      get length() {
        return storageMap.size;
      },
    } satisfies Storage,
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(COST_BUDGET_STORAGE_KEY);
});

describe('CostDashboard', () => {
  it('formats large currency and token values cleanly and keeps pricing caveats out of alert banners', () => {
    render(
      <CostDashboard
        summary={SAMPLE_SUMMARY}
        modelBreakdown={SAMPLE_MODELS}
        projectBreakdown={SAMPLE_PROJECTS}
        daily={SAMPLE_DAILY}
        range="30d"
      />,
    );

    expect(screen.getByText('$1,435.18')).toBeDefined();
    expect(screen.getByText('$12,766.15')).toBeDefined();
    expect(screen.getByText('1.96B')).toBeDefined();
    expect(screen.getByText('2.29B')).toBeDefined();
    expect(screen.getByText('No budget set')).toBeDefined();

    // Routine partial/estimated pricing caveats belong in the quiet footnote, not an alert banner.
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      screen.getByText(/Some models have no published price.*rough estimates/i),
    ).toBeDefined();

    // Clear button stays hidden until a budget is actually set.
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('saves, warns/alerts, and clears the local monthly budget', () => {
    render(
      <CostDashboard
        summary={SAMPLE_SUMMARY}
        modelBreakdown={SAMPLE_MODELS}
        projectBreakdown={SAMPLE_PROJECTS}
        daily={SAMPLE_DAILY}
        range="30d"
      />,
    );

    const input = screen.getByLabelText(/Monthly budget/i);
    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save budget' }));

    expect(screen.getByText('113% of $400.00')).toBeDefined();
    expect(screen.getByRole('status').textContent).toContain('Monthly budget exceeded');
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('No budget set')).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });
});
