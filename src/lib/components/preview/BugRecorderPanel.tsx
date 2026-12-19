import { useEffect } from 'react';
import { useStore } from '$lib/react/useStore';
import {
  bugRecorderState,
  discardBugRecording,
  replayBugRecording,
  setBugAssertionKind,
  setBugAssertionValue,
  stopBugRecording,
  syncBugRecorder,
} from '$lib/stores/bugRecorder';
import { bugRouteOf, describeBugStep } from '$lib/services/bugRecorderTypes';
import './BugRecorderPanel.css';

const MAX_REPORTED_STEPS = 40;

/**
 * In-memory local bug recorder + replay panel.
 *
 * All work is local (DOM scripting + input events); no model calls are made
 * here and nothing is sent to an agent. Recordings are discarded on close.
 */
export default function BugRecorderPanel() {
  const state = useStore(bugRecorderState);

  useEffect(() => {
    void syncBugRecorder();
  }, []);

  if (state.phase === 'idle' || !state.snapshot) return null;

  const { snapshot, result, phase, busy, error } = state;
  const recordedSteps = snapshot.steps;
  const stepCount = recordedSteps.length;
  const busyReplaying = phase === 'replaying' || (phase === 'review' && busy);

  const onReplay = () => {
    if (busyReplaying) return;
    void replayBugRecording();
  };

  return (
    <div className={`bug-recorder-panel is-${phase}`} role="region" aria-label="Record bug">
      <div className="bug-recorder-header">
        <div className="bug-recorder-title">
          <span
            className={`bug-recorder-dot${phase === 'recording' ? ' is-live' : ''}`}
            aria-hidden="true"
          />
          <div>
            <strong>
              {phase === 'recording' && 'Recording bug'}
              {phase === 'review' && 'Review the bug'}
              {phase === 'replaying' && 'Replaying steps…'}
              {phase === 'result' && (result?.ok ? 'Replay passed' : 'Replay failed')}
            </strong>
            <small title={snapshot.startUrl}>
              {bugRouteOf(snapshot.startUrl)} · {stepCount} step{stepCount === 1 ? '' : 's'}
            </small>
          </div>
        </div>
        <button
          type="button"
          className="bug-recorder-close"
          aria-label="Discard recording"
          title="Discard recording"
          onClick={() => void discardBugRecording()}
        >
          ×
        </button>
      </div>

      {phase === 'recording' && (
        <>
          <p className="bug-recorder-hint">
            Click and scroll in the page. Only clicks, scrolls and page routes are kept, in memory.
            Nothing is sent to an agent.
          </p>
          <ol className="bug-recorder-steps" aria-label="Recorded steps">
            {recordedSteps.map((step, index) => (
              <li key={`${step.at}-${index}`}>
                <span className="bug-recorder-step-index">{index + 1}</span>
                <span>{describeBugStep(step)}</span>
              </li>
            ))}
          </ol>
          {snapshot.stopReason && <p className="bug-recorder-note">{snapshot.stopReason}</p>}
          <div className="bug-recorder-actions">
            <button
              type="button"
              className="bug-recorder-btn is-primary"
              disabled={busy}
              onClick={() => void stopBugRecording()}
            >
              Stop recording
            </button>
            <button
              type="button"
              className="bug-recorder-btn"
              disabled={busy}
              onClick={() => void discardBugRecording()}
            >
              Discard
            </button>
          </div>
        </>
      )}

      {(phase === 'review' || phase === 'replaying' || phase === 'result') && (
        <>
          <ol className="bug-recorder-steps" aria-label="Recorded steps">
            {recordedSteps.map((step, index) => {
              const stepResult = result?.steps.find((item) => item.index === index);
              return (
                <li
                  key={`${step.at}-${index}`}
                  className={stepResult ? (stepResult.ok ? 'is-pass' : 'is-fail') : undefined}
                >
                  <span className="bug-recorder-step-index">{index + 1}</span>
                  <span>{describeBugStep(step)}</span>
                  {stepResult && (
                    <span className="bug-recorder-step-mark" aria-label={stepResult.ok ? 'passed' : 'failed'}>
                      {stepResult.ok ? '✓' : '✕'}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {snapshot.stopReason && phase !== 'result' && (
            <p className="bug-recorder-note">{snapshot.stopReason}</p>
          )}

          {phase === 'result' && result && (
            <div className={`bug-recorder-result${result.ok ? ' is-pass' : ' is-fail'}`}>
              <strong>{result.ok ? 'Expected result met' : 'Expected result not met'}</strong>
              {result.error && <p>{result.error}</p>}
              {result.assertion && !result.steps.some((step) => !step.ok) && (
                <dl className="bug-recorder-assertion">
                  <dt>Expected {result.assertion.kind === 'urlPath' ? 'URL path' : 'visible text'}</dt>
                  <dd>{result.assertion.value}</dd>
                  <dt>Actual</dt>
                  <dd>{result.assertion.actual || '(empty)'}</dd>
                </dl>
              )}
              {result.steps.some((step) => !step.ok) && (
                <ul className="bug-recorder-failures">
                  {result.steps
                    .filter((step) => !step.ok)
                    .map((step) => (
                      <li key={step.index}>
                        Step {step.index + 1} ({step.label}): {step.detail || step.reason || 'failed'}
                      </li>
                    ))}
                </ul>
              )}
              {(result.beforeScreenshot || result.afterScreenshot) && (
                <details className="bug-recorder-evidence">
                  <summary>Before / after screenshots</summary>
                  <div className="bug-recorder-shots">
                    {result.beforeScreenshot && (
                      <figure>
                        <img src={result.beforeScreenshot} alt="Page before replay" />
                        <figcaption>Before</figcaption>
                      </figure>
                    )}
                    {result.afterScreenshot && (
                      <figure>
                        <img src={result.afterScreenshot} alt="Page after replay" />
                        <figcaption>After</figcaption>
                      </figure>
                    )}
                  </div>
                </details>
              )}
            </div>
          )}

          {error && (
            <p className="bug-recorder-error" role="alert">
              {error}
            </p>
          )}

          {phase !== 'replaying' && (
            <div className="bug-recorder-expected">
              <div className="bug-recorder-expected-head">
                <label htmlFor="bug-recorder-expected-input">Expected result</label>
                <div className="bug-recorder-kind" role="group" aria-label="Expected result type">
                  <button
                    type="button"
                    aria-pressed={state.assertionKind === 'text'}
                    className={state.assertionKind === 'text' ? 'is-active' : ''}
                    onClick={() => setBugAssertionKind('text')}
                  >
                    Visible text
                  </button>
                  <button
                    type="button"
                    aria-pressed={state.assertionKind === 'urlPath'}
                    className={state.assertionKind === 'urlPath' ? 'is-active' : ''}
                    onClick={() => setBugAssertionKind('urlPath')}
                  >
                    URL path
                  </button>
                </div>
              </div>
              <input
                id="bug-recorder-expected-input"
                type="text"
                value={state.assertionValue}
                maxLength={300}
                placeholder={state.assertionKind === 'text' ? 'e.g. Order summary' : 'e.g. /checkout/complete'}
                onChange={(event) => setBugAssertionValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onReplay();
                }}
              />
              <small>
                Replay reloads the starting route, repeats the {Math.min(stepCount, MAX_REPORTED_STEPS)} steps,
                then checks this {state.assertionKind === 'text' ? 'text is visible' : 'URL path matches'}.
              </small>
            </div>
          )}

          <div className="bug-recorder-actions">
            <button
              type="button"
              className="bug-recorder-btn is-primary"
              disabled={busy || busyReplaying || !state.assertionValue.trim()}
              onClick={onReplay}
            >
              {phase === 'replaying'
                ? 'Replaying…'
                : phase === 'result'
                  ? 'Replay again'
                  : 'Replay & check'}
            </button>
            <button
              type="button"
              className="bug-recorder-btn"
              disabled={busy || phase === 'replaying'}
              onClick={() => void discardBugRecording()}
            >
              Discard
            </button>
          </div>
        </>
      )}
    </div>
  );
}
