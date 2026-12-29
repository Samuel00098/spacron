import { useEffect, useMemo, useRef, useState } from 'react';
import { analyzeContextUsage, type ContextCategorySlice, type ContextSliceTone } from '$lib/services/context-breakdown';
import { formatTokens, type ContextUsage, type TerminalChatItem } from '$lib/services/terminal-chat';
import { formatCompactSavings, type BackgroundCompactEntry } from '$lib/services/structured-chat/background-compact';
import './ContextBreakdownPopover.css';

function formatExact(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString();
}

function formatPercent(value: number): string {
  if (value > 0 && value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

function formatCost(cost: { amount: number; currency: string }): string {
  if (cost.currency.toUpperCase() === 'USD') {
    if (cost.amount > 0 && cost.amount < 0.01) return `$${cost.amount.toFixed(4)}`;
    return `$${cost.amount.toFixed(2)}`;
  }
  return `${cost.amount.toFixed(2)} ${cost.currency}`;
}

function toneClass(tone: ContextSliceTone): string {
  return `ctx-tone-${tone}`;
}

export interface ContextBreakdownPanelProps {
  usage: ContextUsage;
  items?: readonly TerminalChatItem[];
  agentLabel?: string | null;
  modelLabel?: string | null;
  align?: 'right' | 'left';
  onClose?: () => void;
  compactState?: BackgroundCompactEntry | null;
  canCompact?: boolean;
  working?: boolean;
  onCompact?: () => void;
  onCancelCompact?: () => void;
}

export function ContextBreakdownPanel({
  usage,
  items = [],
  agentLabel = null,
  modelLabel = null,
  align = 'right',
  onClose,
  compactState = null,
  canCompact = false,
  working = false,
  onCompact,
  onCancelCompact,
}: ContextBreakdownPanelProps) {
  const analysis = useMemo(() => analyzeContextUsage(usage, items), [usage, items]);
  const barDenom = analysis.window ?? Math.max(1, analysis.totalUsed);
  const messageOnlySlices = useMemo(
    () => (analysis.primarySource === 'provider'
      ? analysis.conversationSlices.filter((s) => s.id !== 'system-overhead')
      : []),
    [analysis],
  );

  const statCells = useMemo(() => {
    const cells: { label: string; value: string; hint?: string }[] = [];
    const s = analysis.stats;
    if (s?.inputTokens != null) {
      cells.push({ label: 'Fresh input', value: formatTokens(s.inputTokens), hint: `${formatExact(s.inputTokens)} uncached input tokens` });
    }
    if (s?.cachedTokens != null && s.cachedTokens > 0) {
      cells.push({
        label: 'Cache read',
        value: analysis.cacheHitPercent != null ? `${formatTokens(s.cachedTokens)} (${analysis.cacheHitPercent}%)` : formatTokens(s.cachedTokens),
        hint: `${formatExact(s.cachedTokens)} tokens served from prompt cache`,
      });
    }
    if (s?.cacheWriteTokens != null && s.cacheWriteTokens > 0) {
      cells.push({ label: 'Cache write', value: formatTokens(s.cacheWriteTokens), hint: `${formatExact(s.cacheWriteTokens)} tokens written to prompt cache` });
    }
    if (s?.outputTokens != null) {
      cells.push({ label: 'Output', value: formatTokens(s.outputTokens), hint: `${formatExact(s.outputTokens)} generated output tokens` });
    }
    if (s?.reasoningTokens != null && s.reasoningTokens > 0) {
      cells.push({ label: 'Reasoning', value: formatTokens(s.reasoningTokens), hint: `${formatExact(s.reasoningTokens)} thinking/reasoning tokens` });
    }
    if (s?.sessionTotalTokens != null && s.sessionTotalTokens > 0) {
      cells.push({ label: 'Session total', value: formatTokens(s.sessionTotalTokens), hint: `${formatExact(s.sessionTotalTokens)} cumulative tokens across turns` });
    }
    if (s?.cost) {
      cells.push({ label: 'Cost', value: formatCost(s.cost), hint: `Reported by ${agentLabel || 'agent'}` });
    }
    cells.push({ label: 'Turns', value: String(analysis.turns), hint: `${analysis.turns} user turns · ${analysis.assistantReplies} replies` });
    if (analysis.toolCalls > 0) {
      cells.push({ label: 'Tool calls', value: String(analysis.toolCalls), hint: `${analysis.toolCalls} tool invocations in this chat` });
    }
    if (analysis.avgTokensPerTurn != null && analysis.turns > 0) {
      cells.push({ label: 'Context / turn', value: formatTokens(analysis.avgTokensPerTurn), hint: `Average context growth per turn (~${formatExact(analysis.avgTokensPerTurn)})` });
    }
    if (analysis.remaining != null) {
      cells.push({ label: 'Remaining', value: formatTokens(analysis.remaining), hint: `${formatExact(analysis.remaining)} tokens left before context limit` });
    }
    return cells;
  }, [analysis, agentLabel]);

  const footnote = useMemo(() => {
    const parts: string[] = [];
    if (analysis.usedEstimated) {
      parts.push('Estimated from visible chat (~4 chars/token); this agent did not report exact counts.');
    } else if (analysis.primarySource === 'provider') {
      parts.push(`Context categories reported by ${agentLabel || 'the agent'}.`);
    } else if (analysis.compactedOrScaled) {
      parts.push('Total reported by the agent; visible history was scaled because earlier turns were compacted.');
    } else {
      parts.push('Total reported by the agent; category split estimated from visible messages (~4 chars/token).');
    }
    if (analysis.windowEstimated && analysis.window != null) {
      parts.push('Window size inferred from the model.');
    }
    if (analysis.percent != null && analysis.percent >= 75) {
      parts.push('Each reply resends the full context. Use /compact or start a new chat to reset.');
    }
    return parts.join(' ');
  }, [analysis, agentLabel]);

  return (
    <div
      className={`terminal-chat-menu ctx-popover${align === 'right' ? ' right' : ''}`}
      role="dialog"
      aria-label="Token usage breakdown"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ctx-popover-head">
        <div className="ctx-popover-title-row">
          <strong>Context tokens</strong>
          {(agentLabel || modelLabel) && (
            <span className="ctx-popover-meta" title={[agentLabel, modelLabel].filter(Boolean).join(' · ')}>
              {modelLabel || agentLabel}
            </span>
          )}
          {onClose && (
            <button type="button" className="ctx-popover-close" aria-label="Close token breakdown" onClick={onClose}>
              ×
            </button>
          )}
        </div>
        <div className="ctx-popover-summary">
          <span className="ctx-popover-big" title={analysis.window ? `${formatExact(analysis.totalUsed)} / ${formatExact(analysis.window)} tokens` : `${formatExact(analysis.totalUsed)} tokens`}>
            {analysis.usedEstimated ? '~' : ''}{formatTokens(analysis.totalUsed)}
            {analysis.window != null && <span className="ctx-popover-window"> / {formatTokens(analysis.window)}</span>}
          </span>
          {analysis.percent != null && (
            <span className={`ctx-popover-pct${analysis.percent >= 90 ? ' critical' : analysis.percent >= 75 ? ' warn' : ''}`}>
              {formatPercent(analysis.percent)} used
            </span>
          )}
        </div>
        {analysis.primarySlices.length > 0 && (
          <div className="ctx-stacked-bar" aria-hidden="true">
            {analysis.primarySlices.map((slice) => {
              const widthPct = Math.max(1.5, (slice.tokens / barDenom) * 100);
              return (
                <span
                  key={slice.id}
                  className={`ctx-stacked-seg ${toneClass(slice.tone)}`}
                  style={{ width: `${Math.min(100, widthPct)}%` }}
                  title={`${slice.label}: ${formatExact(slice.tokens)} tokens (${formatPercent(slice.shareOfUsed)})`}
                />
              );
            })}
          </div>
        )}
      </div>

      {analysis.primarySlices.length > 0 && (
        <div className="ctx-section">
          <div className="ctx-section-head">
            <span>Where tokens are used</span>
            <span className="ctx-section-tag">
              {analysis.primarySource === 'provider' ? 'Reported' : 'Est. split'}
            </span>
          </div>
          <div className="ctx-slice-list">
            {analysis.primarySlices.map((slice) => (
              <SliceRow key={slice.id} slice={slice} />
            ))}
          </div>
        </div>
      )}

      {messageOnlySlices.length > 0 && (
        <div className="ctx-section">
          <div className="ctx-section-head">
            <span>Inside conversation</span>
            <span className="ctx-section-tag">Est.</span>
          </div>
          <div className="ctx-slice-list">
            {messageOnlySlices.map((slice) => (
              <SliceRow key={slice.id} slice={slice} />
            ))}
          </div>
        </div>
      )}

      {analysis.topTools.length > 0 && (
        <div className="ctx-section">
          <div className="ctx-section-head">
            <span>Heaviest tools</span>
            <span className="ctx-section-tag">{analysis.toolCalls} call{analysis.toolCalls === 1 ? '' : 's'}</span>
          </div>
          <div className="ctx-tool-list">
            {analysis.topTools.map((tool) => (
              <div
                key={tool.name}
                className="ctx-tool-row"
                title={`${tool.name}: ${tool.calls} call${tool.calls === 1 ? '' : 's'} · ~${formatExact(tool.inputTokens)} input / ~${formatExact(tool.outputTokens)} output tokens`}
              >
                <span className="ctx-tool-name">{tool.name}</span>
                <span className="ctx-tool-calls">×{tool.calls}</span>
                <span className="ctx-tool-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(4, Math.round(tool.share))}%` }} />
                </span>
                <span className="ctx-tool-tokens">~{formatTokens(tool.tokens)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {statCells.length > 0 && (
        <div className="ctx-section">
          <div className="ctx-section-head">
            <span>Usage details</span>
          </div>
          <div className="ctx-stats-grid">
            {statCells.map((cell) => (
              <div key={cell.label} className="ctx-stat-cell" title={cell.hint}>
                <span className="ctx-stat-label">{cell.label}</span>
                <strong className="ctx-stat-value">{cell.value}</strong>
              </div>
            ))}
          </div>
        </div>
      )}

      {canCompact && onCompact && (
        <div className="ctx-compact-bar">
          <div className="ctx-compact-copy">
            <strong>Background compact</strong>
            <span>
              {compactState?.status === 'running'
                ? 'Compacting context without blocking your chat…'
                : compactState?.status === 'queued'
                  ? 'Queued to compact automatically once this turn finishes.'
                  : compactState?.status === 'done'
                    ? `Last compacted${formatCompactSavings(compactState.tokensBefore, compactState.tokensAfter) ? ` (${formatCompactSavings(compactState.tokensBefore, compactState.tokensAfter)})` : ''}.`
                    : compactState?.status === 'failed'
                      ? (compactState.error || 'Last compaction failed.')
                      : working
                        ? 'Queue compaction to run automatically right after this turn.'
                        : 'Trim conversation history in the background to free context.'}
            </span>
          </div>
          {compactState?.status === 'queued' && onCancelCompact ? (
            <button type="button" className="ctx-compact-btn" onClick={onCancelCompact}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="ctx-compact-btn"
              disabled={compactState?.status === 'running'}
              onClick={onCompact}
            >
              {compactState?.status === 'running'
                ? 'Compacting…'
                : working
                  ? 'Compact after turn'
                  : 'Compact now'}
            </button>
          )}
        </div>
      )}

      <p className="ctx-popover-note">{footnote}</p>
    </div>
  );
}

function SliceRow({ slice }: { slice: ContextCategorySlice }) {
  return (
    <div
      className="ctx-slice-row"
      title={slice.hint ? `${slice.label}: ${formatExact(slice.tokens)} tokens — ${slice.hint}` : `${slice.label}: ${formatExact(slice.tokens)} tokens`}
    >
      <span className={`ctx-dot ${toneClass(slice.tone)}`} aria-hidden="true" />
      <span className="ctx-slice-label">{slice.label}</span>
      <span className="ctx-slice-tokens">{formatTokens(slice.tokens)}</span>
      <span className="ctx-slice-pct">{formatPercent(slice.shareOfUsed)}</span>
    </div>
  );
}

export interface ContextRingProps {
  usage: ContextUsage;
  items?: readonly TerminalChatItem[];
  agentLabel?: string | null;
  modelLabel?: string | null;
  align?: 'right' | 'left';
  compactState?: BackgroundCompactEntry | null;
  canCompact?: boolean;
  working?: boolean;
  onCompact?: () => void;
  onCancelCompact?: () => void;
}

/** Clickable context usage ring + popover showing where and how tokens are used. */
export function ContextRing({
  usage,
  items = [],
  agentLabel = null,
  modelLabel = null,
  align = 'right',
  compactState = null,
  canCompact = false,
  working = false,
  onCompact,
  onCancelCompact,
}: ContextRingProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const percent = usage.window ? Math.min(100, (usage.used / usage.window) * 100) : null;
  const r = 7;
  const circumference = 2 * Math.PI * r;
  const tone = percent == null ? '' : percent >= 90 ? ' critical' : percent >= 75 ? ' warn' : '';
  const prefix = usage.usedEstimated ? '~' : '';
  const title = usage.window
    ? `Context: ${prefix}${formatTokens(usage.used)} of ${formatTokens(usage.window)} tokens (${Math.round(percent ?? 0)}%) — click for breakdown`
    : `Context: ${prefix}${formatTokens(usage.used)} tokens — click for breakdown`;

  return (
    <div className="terminal-chat-option ctx-ring-wrap" ref={rootRef}>
      <button
        type="button"
        className={`terminal-chat-context${tone}${open ? ' open' : ''}`}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={r} className="track" />
          {percent != null && (
            <circle
              cx="9"
              cy="9"
              r={r}
              className="fill"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - percent / 100)}
              transform="rotate(-90 9 9)"
            />
          )}
        </svg>
        <span>
          {compactState?.status === 'running'
            ? 'Compacting…'
            : compactState?.status === 'queued'
              ? 'Compact queued'
              : usage.window
                ? `${prefix}${formatTokens(usage.used)} / ${formatTokens(usage.window)}`
                : `${prefix}${formatTokens(usage.used)}`}
        </span>
      </button>
      {open && (
        <ContextBreakdownPanel
          usage={usage}
          items={items}
          agentLabel={agentLabel}
          modelLabel={modelLabel}
          align={align}
          onClose={() => setOpen(false)}
          compactState={compactState}
          canCompact={canCompact}
          working={working}
          onCompact={onCompact}
          onCancelCompact={onCancelCompact}
        />
      )}
    </div>
  );
}
