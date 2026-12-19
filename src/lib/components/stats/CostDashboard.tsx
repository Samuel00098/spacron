import { useMemo, useState } from 'react';
import {
  type BreakdownEntry,
  type DailyPoint,
  type StatsSummary,
} from '$lib/stores/usageStats';
import {
  buildCostDashboard,
  readCostBudget,
  writeCostBudget,
  type CostRow,
} from '$lib/services/cost-dashboard';
import { compactTokens, modelColor, usd } from './UsageCharts';
import './CostDashboard.css';

function AlertIcon() {
  return (
    <svg
      className="cost-alert-icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 8v4.5" />
      <path d="M12 16h.01" />
    </svg>
  );
}

function CostListPanel({
  title,
  emptyText,
  rows,
  colorForRow,
}: {
  title: string;
  emptyText: string;
  rows: CostRow[];
  colorForRow?: (row: CostRow) => string | undefined;
}) {
  const maxCost = rows[0]?.costUsd ?? 0;

  return (
    <div className="cost-list-panel">
      <div className="cost-list-head">
        <h5 className="cost-list-title">{title}</h5>
        {rows.length > 0 && <span className="cost-list-col-hint">Tokens · Est. cost</span>}
      </div>
      {rows.length === 0 ? (
        <p className="cost-list-empty">{emptyText}</p>
      ) : (
        <ul className="cost-list-rows">
          {rows.map((row) => {
            const pct = maxCost > 0 ? Math.max(4, Math.round((row.costUsd / maxCost) * 100)) : 0;
            const barColor = colorForRow?.(row);
            return (
              <li key={row.key} className="cost-list-row">
                <div className="cost-row-top">
                  <span className="cost-row-label" title={row.key}>
                    {row.label}
                  </span>
                  <span className="cost-row-tokens">{compactTokens(row.tokens)}</span>
                  <span className="cost-row-value">{usd(row.costUsd)}</span>
                </div>
                <div className="cost-row-track" aria-hidden="true">
                  <span
                    className="cost-row-bar"
                    style={{
                      width: `${pct}%`,
                      ...(barColor ? { background: barColor } : {}),
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Local cost dashboard: spend split, top cost drivers, monthly run-rate and an
 * explicit local budget alert. Reads the already-loaded usage stats; makes no
 * model or network calls.
 */
export default function CostDashboard({
  summary,
  modelBreakdown,
  projectBreakdown,
  daily,
  range,
}: {
  summary: StatsSummary;
  modelBreakdown: BreakdownEntry[];
  projectBreakdown: BreakdownEntry[];
  daily: DailyPoint[];
  range: string;
}) {
  const [budgetInput, setBudgetInput] = useState(() => {
    const current = readCostBudget();
    return current === null ? '' : String(current);
  });
  const [budget, setBudget] = useState<number | null>(() => readCostBudget());

  const data = useMemo(
    () =>
      buildCostDashboard(
        { summary, modelBreakdown, projectBreakdown, daily, range },
        budget,
      ),
    [summary, modelBreakdown, projectBreakdown, daily, range, budget],
  );
  const modelLabel = budget === null ? 'no budget' : `${usd(budget)}/month`;

  function applyBudget() {
    const parsed = Number(budgetInput.trim());
    const next = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    const saved = writeCostBudget(next);
    setBudget(saved);
    setBudgetInput(saved === null ? '' : String(saved));
  }

  function clearBudget() {
    setBudgetInput('');
    setBudget(writeCostBudget(null));
  }

  const budgetAlert =
    data.budget.status === 'over' &&
    data.budget.spentUsd !== null &&
    data.budget.monthlyUsd !== null
      ? `Monthly budget exceeded: ${usd(data.budget.spentUsd)} of ${usd(data.budget.monthlyUsd)} spent this month.`
      : data.budget.status === 'warning' &&
          data.budget.spentUsd !== null &&
          data.budget.monthlyUsd !== null &&
          data.budget.percentUsed !== null
        ? `${Math.round(data.budget.percentUsed)}% of the monthly budget used (${usd(data.budget.spentUsd)} of ${usd(data.budget.monthlyUsd)}).`
        : null;

  const pricingNotes: string[] = [];
  if (data.partialCost || data.unpricedModelCount > 0) {
    pricingNotes.push('Some models have no published price, so spend totals are partial.');
  }
  if (data.hasEstimatedCost) {
    pricingNotes.push('Some costs are rough estimates priced from the closest listed model.');
  }

  const sessionCountLabel = `${summary.sessions.toLocaleString('en-US')} ${
    summary.sessions === 1 ? 'session' : 'sessions'
  }`;

  const budgetProgressPct =
    data.budget.percentUsed !== null
      ? Math.min(100, Math.max(0, data.budget.percentUsed))
      : null;

  return (
    <section className="stats-block cost-dashboard" aria-label="Cost dashboard">
      <div className="cost-head">
        <div className="cost-head-copy">
          <h4 className="cost-title">Cost dashboard</h4>
          <p className="stats-panel-sub">
            Local spend estimate, run-rate and budget alerts. Updates with the usage view above;
            zero model calls.
          </p>
        </div>
        <span
          className={`cost-budget-badge is-${data.budget.status}`}
          title="Budget is stored on this machine only"
        >
          {(data.budget.status === 'ok' ||
            data.budget.status === 'warning' ||
            data.budget.status === 'over') && (
            <span className="cost-budget-dot" aria-hidden="true" />
          )}
          {data.budget.status === 'unset'
            ? 'No budget set'
            : data.budget.status === 'unknown'
              ? 'Budget status unknown'
              : `${Math.round(data.budget.percentUsed ?? 0)}% of ${usd(data.budget.monthlyUsd)}`}
        </span>
      </div>

      {budgetAlert && (
        <div
          className={`cost-alert is-${data.budget.status}`}
          role="status"
        >
          <AlertIcon />
          <span>{budgetAlert}</span>
        </div>
      )}

      <div className="cost-grid">
        <div className="cost-card">
          <span className="cost-card-label">Range estimate</span>
          <span className="cost-card-value">{usd(data.estimatedCostUsd)}</span>
          <span className="cost-card-sub">
            {data.partialCost ? 'Partial · unpriced models excluded' : 'Priced models only'}
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Month to date</span>
          <span className="cost-card-value">{usd(data.monthToDateUsd)}</span>
          <span className="cost-card-sub">
            {data.projectedMonthUsd !== null
              ? `Projected ${usd(data.projectedMonthUsd)} this month`
              : 'No daily cost points yet'}
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Per session</span>
          <span className="cost-card-value">{usd(data.costPerSessionUsd)}</span>
          <span className="cost-card-sub">
            {usd(data.costPerTurnUsd)} per turn · {sessionCountLabel}
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Cache savings</span>
          <span className="cost-card-value">{usd(data.cacheSavingsUsd)}</span>
          <span className="cost-card-sub">
            Input {usd(data.costSplit.inputUsd)} · Output {usd(data.costSplit.outputUsd)}
          </span>
        </div>
      </div>

      <div className="cost-budget-bar">
        <div className="cost-budget-main">
          <div className="cost-budget-copy">
            <label htmlFor="cost-budget-input" className="cost-budget-label">
              Monthly budget (USD)
            </label>
            <span className={`cost-budget-meta is-${data.budget.status}`}>
              {data.budget.status === 'unset'
                ? 'Stored locally on this machine. Alerts at 80% and 100%.'
                : data.budget.status === 'unknown'
                  ? 'Monthly spend unavailable for this range.'
                  : data.budget.remainingUsd !== null && data.budget.remainingUsd >= 0
                    ? `${usd(data.budget.spentUsd)} spent · ${usd(data.budget.remainingUsd)} left this month`
                    : `${usd(data.budget.spentUsd)} spent · ${usd(Math.abs(data.budget.remainingUsd ?? 0))} over budget`}
            </span>
          </div>

          <div className="cost-budget-actions">
            <div className="cost-budget-field">
              <span className="cost-budget-prefix" aria-hidden="true">$</span>
              <input
                id="cost-budget-input"
                type="number"
                min="0"
                step="1"
                value={budgetInput}
                placeholder="e.g. 50"
                onChange={(event) => setBudgetInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') applyBudget();
                }}
              />
            </div>
            <button
              type="button"
              className="cost-btn cost-btn-primary"
              onClick={applyBudget}
              title={`Currently ${modelLabel}`}
            >
              Save budget
            </button>
            {budget !== null && (
              <button
                type="button"
                className="cost-btn"
                onClick={clearBudget}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {budgetProgressPct !== null && (
          <div className="cost-budget-track" aria-hidden="true">
            <span
              className={`cost-budget-fill is-${data.budget.status}`}
              style={{ width: `${budgetProgressPct}%` }}
            />
          </div>
        )}
      </div>

      <div className="cost-lists">
        <CostListPanel
          title="Top cost models"
          emptyText="No priced model cost in this range."
          rows={data.topCostModels}
          colorForRow={(row) => modelColor(row.label)}
        />
        <CostListPanel
          title="Top cost projects"
          emptyText="No priced project cost in this range."
          rows={data.topCostProjects}
        />
      </div>

      {pricingNotes.length > 0 && (
        <p className="cost-footnote">{pricingNotes.join(' ')}</p>
      )}
    </section>
  );
}
