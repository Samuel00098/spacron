import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { diagnose, shortTokens, type DoctorReport } from '$lib/services/token-doctor';
import { tokenSaver } from '$lib/stores/tokenSaver';

const NAMES = { claude: 'Claude Code', codex: 'Codex' } as const;

/**
 * Why tokens went where they did, session by session. Reads only when asked:
 * the transcripts are large, and nobody needs this on every visit to Stats.
 */
export default function TokenDoctor() {
  const saver = useStore(tokenSaver);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = () => {
    setBusy(true);
    setError('');
    void invoke<DoctorReport>('token_doctor_report')
      .then(setReport)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <section className="settings-card">
      <div className="stats-toolbar">
        <div>
          <h4 style={{ margin: 0 }}>Token doctor</h4>
          <p className="stats-panel-sub">
            Finds what made your Claude Code and Codex sessions expensive.
          </p>
        </div>
        <div className="stats-actions">
          <span className="stats-panel-sub">Token saver</span>
          <button
            type="button"
            className={`settings-toggle${saver ? ' active' : ''}`}
            onClick={() => tokenSaver.set(!saver)}
            aria-label="Toggle token saver"
            aria-pressed={saver}
          >
            <span />
          </button>
          <button type="button" className="stats-action-btn" onClick={run} disabled={busy}>
            {busy ? 'Checking…' : report ? 'Check again' : 'Check my sessions'}
          </button>
        </div>
      </div>

      {error && <p className="stats-error-note">Could not check: {error}</p>}

      {report && (
        <div className="settings-card-body" style={{ padding: '0 18px 14px' }}>
          {report.sessions.length === 0 ? (
            <p className="stats-panel-sub">No Claude Code or Codex sessions in the last {report.days} days.</p>
          ) : (
            <>
              <p className="stats-panel-sub">
                Last {report.days} days:{' '}
                {report.agents.map((a) => `${NAMES[a.agent]} ${shortTokens(a.totalTokens)} tokens in ${a.sessions} sessions`).join(' · ')}.
                Most of this is cached input, which costs less than new input. Largest sessions first.
              </p>
              {report.sessions.map((s) => {
                const causes = diagnose(s);
                return (
                  <div key={`${s.agent}:${s.id}`} style={{ borderTop: '1px solid var(--border)', padding: '8px 0' }}>
                    <div style={{ fontSize: 12.5 }}>
                      <strong>{shortTokens(s.totalTokens)}</strong> · {NAMES[s.agent]} · {s.project || 'unknown folder'}
                      {s.model && ` · ${s.model}`}
                    </div>
                    <p className="stats-panel-sub">
                      {new Date(s.lastActiveMs).toLocaleString()} · {s.replies} replies ·{' '}
                      {shortTokens(s.cachedTokens)} cached · {shortTokens(s.outputTokens)} written
                    </p>
                    {causes.map((cause) => (
                      <p key={cause} className="stats-panel-sub" style={{ color: 'var(--text-primary)' }}>• {cause}</p>
                    ))}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </section>
  );
}
