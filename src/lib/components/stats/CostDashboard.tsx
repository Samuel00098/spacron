import { useMemo, useState } from 'react';
import {
  formatTokens,
  formatUsd,
  type BreakdownEntry,
  type DailyPoint,
  type StatsSummary,
} from '$lib/stores/usageStats';
import {
  buildCostDashboard,
  readCostBudget,
  writeCostBudget,
} from '$lib/services/cost-dashboard';
import './CostDashboard.css';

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
  const modelLabel = budget === null ? 'no budget' : `${formatUsd(budget)}/month`;

  function applyBudget() {
    const parsed = Number(budgetInput.trim());
    const next = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    setBudget(writeCostBudget(next));
  }

  function clearBudget() {
    setBudgetInput('');
    setBudget(writeCostBudget(null));
  }

  return (
    <section className="stats-block cost-dashboard" aria-label="Cost dashboard">
      <div className="stats-section-head">
        <div>
          <h4>Cost dashboard</h4>
          <p className="stats-panel-sub">
            Local spend estimate, run-rate and budget alerts. Updates with the usage view above;
            zero model calls.
          </p>
        </div>
        <span
          className={`cost-budget-badge is-${data.budget.status}`}
          title="Budget is stored on this machine only"
        >
          {data.budget.status === 'unset'
            ? 'No budget set'
            : data.budget.status === 'unknown'
              ? 'Budget status unknown'
              : `${Math.round(data.budget.percentUsed ?? 0)}% of ${formatUsd(data.budget.monthlyUsd)}`}
        </span>
      </div>

      {data.alerts.length > 0 && (
        <ul className="cost-alerts" role="status">
          {data.alerts.map((alert) => (
            <li key={alert} className={`cost-alert${data.budget.status === 'over' ? ' is-over' : ''}`}>
              {alert}
            </li>
          ))}
        </ul>
      )}

      <div className="cost-grid">
        <div className="cost-card">
          <span className="cost-card-label">Range estimate</span>
          <span className="cost-card-value">{formatUsd(data.estimatedCostUsd)}</span>
          <span className="cost-card-sub">
            {data.partialCost ? 'Partial: unpriced models excluded' : 'Priced models only'}
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Month to date</span>
          <span className="cost-card-value">{formatUsd(data.monthToDateUsd)}</span>
          <span className="cost-card-sub">
            {data.projectedMonthUsd !== null
              ? `Projected ${formatUsd(data.projectedMonthUsd)} this month`
              : 'No daily cost points yet'}
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Per session / turn</span>
          <span className="cost-card-value">
            {formatUsd(data.costPerSessionUsd)}
          </span>
          <span className="cost-card-sub">
            {formatUsd(data.costPerTurnUsd)} per turn · {summary.sessions} sessions
          </span>
        </div>
        <div className="cost-card">
          <span className="cost-card-label">Cache savings</span>
          <span className="cost-card-value">{formatUsd(data.cacheSavingsUsd)}</span>
          <span className="cost-card-sub">
            Input {formatUsd(data.costSplit.inputUsd)} · Output {formatUsd(data.costSplit.outputUsd)}
          </span>
        </div>
      </div>

      <div className="cost-budget-row">
        <label htmlFor="cost-budget-input">Monthly budget (USD)</label>
        <div className="cost-budget-actions">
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
          <button type="button" className="cost-btn" onClick={applyBudget} title={`Currently ${modelLabel}`}>
            Save budget
          </button>
          <button type="button" className="cost-btn" onClick={clearBudget} disabled={budget === null}>
            Clear
          </button>
        </div>
        {data.budget.status !== 'unset' && data.budget.remainingUsd !== null && (
          <span className="cost-budget-remaining">
            {data.budget.remainingUsd >= 0
              ? `${formatUsd(data.budget.remainingUsd)} left this month`
              : `${formatUsd(Math.abs(data.budget.remainingUsd))} over budget`}
          </span>
        )}
      </div>

      <div className="cost-lists">
        <div className="cost-list">
          <h5>Top cost models</h5>
          {data.topCostModels.length === 0 ? (
            <p className="shell-hint">No priced model cost in this range.</p>
          ) : (
            <ul>
              {data.topCostModels.map((row) => (
                <li key={row.key}>
                  <span className="cost-row-label" title={row.key}>{row.label}</span>
                  <span className="cost-row-tokens">{formatTokens(row.tokens)}</span>
                  <span className="cost-row-value">{formatUsd(row.costUsd)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="cost-list">
          <h5>Top cost projects</h5>
          {data.topCostProjects.length === 0 ? (
            <p className="shell-hint">No priced project cost in this range.</p>
          ) : (
            <ul>
              {data.topCostProjects.map((row) => (
                <li key={row.key}>
                  <span className="cost-row-label" title={row.key}>{row.label}</span>
                  <span className="cost-row-tokens">{formatTokens(row.tokens)}</span>
                  <span className="cost-row-value">{formatUsd(row.costUsd)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
