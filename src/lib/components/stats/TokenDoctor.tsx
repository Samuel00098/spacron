import { useId, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { diagnose, shortTokens, type DoctorReport } from '$lib/services/token-doctor';
import { tokenSaver } from '$lib/stores/tokenSaver';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import './TokenDoctor.css';

const NAMES = { claude: 'Claude Code', codex: 'Codex' } as const;

function sessionKey(agent: string, id: string): string {
  return `${agent}:${id}`;
}

function formatSessionTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`token-doctor-chevron${open ? ' open' : ''}`}
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/**
 * Why tokens went where they did, session by session. Reads only when asked:
 * the transcripts are large, and nobody needs this on every visit to Stats.
 */
export default function TokenDoctor() {
  const saver = useStore(tokenSaver);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [openSessions, setOpenSessions] = useState<Set<string>>(() => new Set());
  const reportId = useId();

  const diagnosed = useMemo(
    () =>
      (report?.sessions ?? []).map((session) => ({
        key: sessionKey(session.agent, session.id),
        session,
        causes: diagnose(session),
      })),
    [report],
  );

  const expandableKeys = useMemo(
    () => diagnosed.filter((row) => row.causes.length > 0).map((row) => row.key),
    [diagnosed],
  );

  const allExpanded =
    expandableKeys.length > 0 && expandableKeys.every((key) => openSessions.has(key));

  const run = () => {
    if (busy) return;
    setBusy(true);
    setError('');
    void invoke<DoctorReport>('token_doctor_report')
      .then((next) => {
        setReport(next);
        setExpanded(true);
        const firstWithCauses = next.sessions.find((s) => diagnose(s).length > 0);
        setOpenSessions(
          firstWithCauses
            ? new Set([sessionKey(firstWithCauses.agent, firstWithCauses.id)])
            : new Set(),
        );
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  const handleToggleReport = () => {
    if (busy) return;
    if (!report) {
      run();
      return;
    }
    setExpanded((prev) => !prev);
  };

  const toggleSession = (key: string) => {
    setOpenSessions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAllSessions = () => {
    setOpenSessions(allExpanded ? new Set() : new Set(expandableKeys));
  };

  const showBody = Boolean((report && expanded) || error);

  return (
    <section className="settings-card token-doctor-card">
      <div className={`token-doctor-head${showBody ? ' is-open' : ''}`}>
        <button
          type="button"
          className="token-doctor-trigger"
          onClick={handleToggleReport}
          disabled={busy}
          aria-expanded={Boolean(report && expanded)}
          aria-controls={report ? reportId : undefined}
        >
          <span className="token-doctor-title-row">
            <span className="token-doctor-title">Token doctor</span>
            {report && !expanded && (
              <span className="token-doctor-count-tag">
                {report.sessions.length}{' '}
                {report.sessions.length === 1 ? 'session' : 'sessions'}
              </span>
            )}
          </span>
          <span className="token-doctor-sub">
            Finds what made your Claude Code and Codex sessions expensive.
          </span>
        </button>

        <div className="token-doctor-actions">
          <div className="token-doctor-saver">
            <span className="token-doctor-saver-label">Token saver</span>
            <button
              type="button"
              className={`settings-toggle${saver ? ' active' : ''}`}
              onClick={() => tokenSaver.set(!saver)}
              aria-label="Toggle token saver"
              aria-pressed={saver}
            >
              <span />
            </button>
          </div>

          {report && (
            <button
              type="button"
              className="token-doctor-btn"
              onClick={run}
              disabled={busy}
            >
              {busy ? 'Checking…' : 'Check again'}
            </button>
          )}

          <button
            type="button"
            className={`token-doctor-toggle-btn${report && expanded ? ' open' : ''}`}
            onClick={handleToggleReport}
            disabled={busy}
            aria-expanded={Boolean(report && expanded)}
            aria-controls={report ? reportId : undefined}
          >
            <span>
              {busy && !report
                ? 'Checking…'
                : report
                  ? expanded
                    ? 'Hide report'
                    : 'Show report'
                  : 'Check my sessions'}
            </span>
            <ChevronIcon open={Boolean(report && expanded)} />
          </button>
        </div>
      </div>

      {error && <p className="token-doctor-error">Could not check: {error}</p>}

      {report && expanded && (
        <div id={reportId} className="token-doctor-dropdown">
          {report.sessions.length === 0 ? (
            <p className="token-doctor-empty">
              No Claude Code or Codex sessions in the last {report.days} days.
            </p>
          ) : (
            <>
              <div className="token-doctor-summary">
                <div className="token-doctor-summary-row">
                  <div className="token-doctor-agents">
                    <span className="token-doctor-period">Last {report.days} days</span>
                    {report.agents.map((a) => (
                      <span key={a.agent} className="token-doctor-agent-chip">
                        <span className="token-doctor-agent-mark" aria-hidden="true">
                          <AgentBrandMark command={a.agent} name={NAMES[a.agent]} />
                        </span>
                        <span>{NAMES[a.agent]}</span>
                        <span>{shortTokens(a.totalTokens)}</span>
                        <span className="token-doctor-chip-meta">
                          {a.sessions} {a.sessions === 1 ? 'session' : 'sessions'}
                        </span>
                      </span>
                    ))}
                  </div>

                  {expandableKeys.length > 1 && (
                    <button
                      type="button"
                      className="token-doctor-expand-all"
                      onClick={toggleAllSessions}
                    >
                      {allExpanded ? 'Collapse all' : 'Expand all'}
                    </button>
                  )}
                </div>

                <p className="token-doctor-note">
                  Most of this is cached input, which costs less than new input. Largest sessions first.
                </p>
              </div>

              <div className="token-doctor-list">
                {diagnosed.map(({ key, session: s, causes }, index) => {
                  const hasCauses = causes.length > 0;
                  const isOpen = hasCauses && openSessions.has(key);
                  const panelId = `${reportId}-session-${index}`;

                  const rowContent = (
                    <>
                      <span className="token-doctor-session-main">
                        <span className="token-doctor-session-top">
                          <span className="token-doctor-agent-mark" aria-hidden="true">
                            <AgentBrandMark command={s.agent} name={NAMES[s.agent]} />
                          </span>
                          <span className="token-doctor-tokens">
                            {shortTokens(s.totalTokens)}
                          </span>
                          <span className="token-doctor-sep" aria-hidden="true">·</span>
                          <span className="token-doctor-agent-name">{NAMES[s.agent]}</span>
                          <span className="token-doctor-sep" aria-hidden="true">·</span>
                          <span className="token-doctor-project">
                            {s.project || 'unknown folder'}
                          </span>
                          {s.model && <span className="token-doctor-model">{s.model}</span>}
                        </span>

                        <span className="token-doctor-session-meta">
                          <span title={new Date(s.lastActiveMs).toLocaleString()}>
                            {formatSessionTime(s.lastActiveMs)}
                          </span>
                          <span className="token-doctor-sep" aria-hidden="true">·</span>
                          <span>
                            {s.replies} {s.replies === 1 ? 'reply' : 'replies'}
                          </span>
                          <span className="token-doctor-sep" aria-hidden="true">·</span>
                          <span>{shortTokens(s.cachedTokens)} cached</span>
                          <span className="token-doctor-sep" aria-hidden="true">·</span>
                          <span>{shortTokens(s.outputTokens)} written</span>
                        </span>
                      </span>

                      <span className="token-doctor-session-right">
                        {hasCauses ? (
                          <>
                            <span className={`token-doctor-tips-badge${isOpen ? ' open' : ''}`}>
                              {causes.length} {causes.length === 1 ? 'tip' : 'tips'}
                            </span>
                            <ChevronIcon open={isOpen} />
                          </>
                        ) : (
                          <span className="token-doctor-tips-badge is-clean">No issues</span>
                        )}
                      </span>
                    </>
                  );

                  return (
                    <div key={key} className="token-doctor-session">
                      {hasCauses ? (
                        <button
                          type="button"
                          className="token-doctor-session-head is-clickable"
                          onClick={() => toggleSession(key)}
                          aria-expanded={isOpen}
                          aria-controls={panelId}
                        >
                          {rowContent}
                        </button>
                      ) : (
                        <div className="token-doctor-session-head">{rowContent}</div>
                      )}

                      {isOpen && (
                        <div id={panelId} className="token-doctor-causes">
                          <ul className="token-doctor-cause-list">
                            {causes.map((cause) => (
                              <li key={cause} className="token-doctor-cause-item">
                                <span className="token-doctor-cause-dot" aria-hidden="true" />
                                <span>{cause}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
