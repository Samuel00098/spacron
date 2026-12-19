import { useEffect, useMemo, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { bugRecorderState, discardBugProof, replayProof } from '$lib/stores/bugRecorder';
import { bugReportDispatchKey } from '$lib/services/bug-report';
import {
  buildBugFollowUpText,
  proofFreshness,
  readCheckoutRevision,
  validateBugFollowUpText,
  type BugProof,
  type BugProofEvidence,
  type CheckoutRevision,
} from '$lib/services/bug-proof';
import { dispatchBugProofFollowUp } from '$lib/services/bug-proof-followup';
import { BUG_REPORT_LIMIT, reportLength } from '$lib/services/bug-report';
import './BugProofCard.css';

const REVISION_POLL_MS = 5000;

function formatTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return 'unknown time';
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString();
  }
}

function shortHash(value: string | null | undefined): string {
  const text = String(value ?? '').trim();
  if (!text) return 'unknown';
  return text.length > 14 ? `${text.slice(0, 12)}…` : text;
}

function EvidenceBlock({ title, evidence }: { title: string; evidence: BugProofEvidence }) {
  return (
    <div className={`bug-proof-evidence is-${evidence.outcome}`}>
      <div className="bug-proof-evidence-head">
        <strong>{title}</strong>
        <span className="bug-proof-evidence-outcome">
          {evidence.outcome === 'passed' ? 'Passed' : 'Failed'}
        </span>
      </div>
      {evidence.finalUrl && (
        <p className="bug-proof-line" title={evidence.finalUrl}>Route: {evidence.finalUrl}</p>
      )}
      {evidence.steps.length > 0 && (
        <ol className="bug-proof-steps">
          {evidence.steps.map((step, index) => (
            <li key={`${index}-${step.label}`} className={step.ok ? 'is-pass' : 'is-fail'}>
              <span className="bug-proof-step-mark" aria-hidden="true">{step.ok ? '✓' : '✕'}</span>
              <span>{step.label}</span>
              {!step.ok && (step.detail || step.reason) && (
                <small>{step.detail || step.reason}</small>
              )}
            </li>
          ))}
        </ol>
      )}
      {evidence.assertion && (
        <dl className="bug-proof-assertion">
          <dt>
            Expected {evidence.assertion.kind === 'urlPath' ? 'URL path' : 'visible text'}
          </dt>
          <dd>{evidence.assertion.expected}</dd>
          <dt>Actual</dt>
          <dd>{evidence.assertion.actual || '(empty)'}</dd>
        </dl>
      )}
      {evidence.error && <p className="bug-proof-note">{evidence.error}</p>}
      {(evidence.beforeScreenshot || evidence.afterScreenshot) && (
        <details className="bug-proof-shots">
          <summary>Before / after screenshots</summary>
          <div className="bug-proof-shot-grid">
            {evidence.beforeScreenshot && (
              <figure>
                <img src={evidence.beforeScreenshot} alt="Replay screen before steps" />
                <figcaption>Before</figcaption>
              </figure>
            )}
            {evidence.afterScreenshot && (
              <figure>
                <img src={evidence.afterScreenshot} alt="Replay screen after steps" />
                <figcaption>After</figcaption>
              </figure>
            )}
          </div>
        </details>
      )}
      {evidence.screenshotsSkipped && (
        <p className="bug-proof-note">A screenshot was omitted because it exceeded the local proof size limit.</p>
      )}
    </div>
  );
}

/**
 * Shared local proof view for the bug panel, Inbox and worktree review.
 * Everything is local; no model calls and no automatic follow-up dispatch.
 */
export default function BugProofCard({ proof }: { proof: BugProof }) {
  const recorder = useStore(bugRecorderState);
  const [revision, setRevision] = useState<CheckoutRevision | null | undefined>(undefined);
  const [replayBusy, setReplayBusy] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [followUpText, setFollowUpText] = useState(() => buildBugFollowUpText(proof));
  const [followUpSending, setFollowUpSending] = useState(false);
  const [followUpSent, setFollowUpSent] = useState<string | null>(null);
  const [followUpError, setFollowUpError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      const next = await readCheckoutRevision(proof.projectId, proof.checkout);
      refreshing = false;
      if (active) setRevision(next);
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), REVISION_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [proof.projectId, proof.checkout, proof.id, proof.verifiedAt]);

  const freshness = revision === undefined ? 'checking' : proofFreshness(proof, revision);
  const replayAvailable = Boolean(
    recorder.snapshot &&
    recorder.phase !== 'idle' &&
    bugReportDispatchKey(recorder.snapshot) === proof.dispatchKey,
  );
  const followUpValidation = useMemo(() => validateBugFollowUpText(followUpText), [followUpText]);
  const followUpLength = reportLength(followUpText);

  const onReplay = async () => {
    if (replayBusy) return;
    setReplayBusy(true);
    setReplayError(null);
    const result = await replayProof(proof);
    if (!result.ok) setReplayError(result.error ?? 'Replay failed.');
    setReplayBusy(false);
  };

  const openFollowUp = () => {
    setFollowUpText(buildBugFollowUpText(proof));
    setFollowUpError(null);
    setFollowUpOpen(true);
  };

  const onSendFollowUp = async () => {
    if (followUpSending || followUpValidation || followUpSent) return;
    setFollowUpSending(true);
    setFollowUpError(null);
    try {
      const result = await dispatchBugProofFollowUp(proof, followUpText);
      setFollowUpSent(`Follow-up sent in a new chat (pane #${result.paneId}).`);
      setFollowUpOpen(false);
    } catch (err) {
      setFollowUpError(err instanceof Error ? err.message : String(err));
    } finally {
      setFollowUpSending(false);
    }
  };

  return (
    <section className="bug-proof-card" aria-label="Bug proof" data-proof-id={proof.id}>
      <header className="bug-proof-head">
        <div className="bug-proof-title">
          <strong>
            {proof.outcome === 'passed' ? 'Fix verified' : 'Fix not verified'}
          </strong>
          <small>
            {proof.source === 'auto' ? 'Automatic re-check' : 'Manual replay'} · {formatTime(proof.verifiedAt)}
          </small>
        </div>
        <span
          className={`bug-proof-freshness is-${freshness}`}
          title={
            freshness === 'stale'
              ? 'The checkout changed after this proof was captured.'
              : freshness === 'fresh'
                ? 'The checkout matches the verified revision and fingerprint.'
                : 'The current checkout revision could not be confirmed.'
          }
        >
          {freshness === 'fresh' && 'Current'}
          {freshness === 'stale' && 'Stale — code changed'}
          {freshness === 'unknown' && 'Freshness unknown'}
          {freshness === 'checking' && 'Checking checkout…'}
        </span>
      </header>

      <div className="bug-proof-meta">
        <span title={proof.checkout}>Checkout: {proof.checkout}</span>
        <span>
          {proof.projectName || 'Unknown project'}
          {proof.providerName ? ` · ${proof.providerName}` : ''}
        </span>
        <span>{proof.route || 'Route not recorded'}</span>
      </div>

      <dl className="bug-proof-results">
        <dt>Expected {proof.expected.kind === 'urlPath' ? 'URL path' : 'visible text'}</dt>
        <dd>{proof.expected.value}</dd>
        <dt>Actual {proof.after.assertion ? '(after fix)' : ''}</dt>
        <dd>
          {proof.after.assertion
            ? proof.after.assertion.actual || '(empty)'
            : proof.after.error || '(assertion not evaluated)'}
        </dd>
        <dt>Result</dt>
        <dd>
          {proof.outcome === 'passed' ? 'Passed' : 'Failed'}
          {proof.baseline === 'reproduced-failure'
            ? ' · baseline reproduced the failure'
            : proof.baseline === 'none'
              ? ' · no baseline replay recorded'
              : ` · baseline: ${proof.baseline}`}
        </dd>
      </dl>

      <div className="bug-proof-evidence-list">
        {proof.before && <EvidenceBlock title="Before fix (baseline)" evidence={proof.before} />}
        <EvidenceBlock title="After fix (verification)" evidence={proof.after} />
      </div>

      <dl className="bug-proof-revisions">
        <dt>Revision</dt>
        <dd className="mono" title={proof.revision?.head ?? ''}>
          {proof.outcome === 'passed' || proof.outcome === 'failed'
            ? shortHash(proof.revision?.head)
            : 'unknown'}
        </dd>
        <dt>Working-tree fingerprint</dt>
        <dd className="mono" title={proof.revision?.fingerprint ?? ''}>
          {proof.revision?.fingerprint ?? 'unknown'}
        </dd>
        {proof.baselineRevision && (
          <>
            <dt>Baseline revision</dt>
            <dd className="mono" title={proof.baselineRevision.head}>
              {shortHash(proof.baselineRevision.head)} · {proof.baselineRevision.fingerprint}
            </dd>
          </>
        )}
      </dl>

      <details className="bug-proof-report">
        <summary>Local report sent to the agent</summary>
        <pre>{proof.report}</pre>
      </details>

      {!replayAvailable && (
        <p className="bug-proof-note">
          Replay needs the original recording in memory. It was not kept after discarding or restarting.
        </p>
      )}
      {replayError && <p className="bug-proof-error" role="alert">{replayError}</p>}

      <div className="bug-proof-actions">
        <button
          type="button"
          className="bug-proof-btn is-primary"
          disabled={!replayAvailable || replayBusy || recorder.busy}
          title={
            replayAvailable
              ? 'Replay the recorded steps locally using the live recording; no agent message is sent.'
              : 'The recording is no longer in memory.'
          }
          onClick={() => void onReplay()}
        >
          {replayBusy ? 'Replaying…' : 'Replay'}
        </button>
        {confirmingDiscard ? (
          <>
            <button
              type="button"
              className="bug-proof-btn is-danger"
              onClick={() => void discardBugProof(proof)}
            >
              Confirm discard
            </button>
            <button
              type="button"
              className="bug-proof-btn"
              onClick={() => setConfirmingDiscard(false)}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className="bug-proof-btn"
            onClick={() => setConfirmingDiscard(true)}
          >
            Discard proof
          </button>
        )}
        <button
          type="button"
          className="bug-proof-btn"
          disabled={Boolean(followUpSent) || followUpSending}
          onClick={openFollowUp}
        >
          {followUpSent ? 'Follow-up sent' : 'Send follow-up…'}
        </button>
      </div>

      {followUpSent && <p className="bug-proof-note">{followUpSent}</p>}

      {followUpOpen && (
        <div className="bug-proof-followup">
          <p className="bug-proof-note">
            Explicit follow-up to the same agent and checkout in a new chat. Text only;
            no screenshots, recordings, page HTML, logs or traces are attached.
          </p>
          <textarea
            aria-label="Follow-up message"
            rows={6}
            value={followUpText}
            disabled={followUpSending}
            onChange={(event) => setFollowUpText(event.target.value)}
          />
          <div className="bug-proof-followup-meta">
            <span className={followUpLength > BUG_REPORT_LIMIT ? 'is-over' : ''}>
              {followUpLength} / {BUG_REPORT_LIMIT} characters
            </span>
            {followUpValidation && <span>{followUpValidation}</span>}
          </div>
          {followUpError && <p className="bug-proof-error" role="alert">{followUpError}</p>}
          <div className="bug-proof-actions">
            <button
              type="button"
              className="bug-proof-btn is-primary"
              disabled={Boolean(followUpValidation) || followUpSending}
              onClick={() => void onSendFollowUp()}
            >
              {followUpSending ? 'Sending…' : 'Confirm send follow-up'}
            </button>
            <button
              type="button"
              className="bug-proof-btn"
              disabled={followUpSending}
              onClick={() => setFollowUpOpen(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
