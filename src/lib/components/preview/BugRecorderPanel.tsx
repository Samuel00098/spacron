import { useEffect, useMemo, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { activeProject } from '$lib/stores/workspace';
import { allProjectSettings, projectConfigFor } from '$lib/stores/projectSettings';
import { activeWorktreeByProject, workingRootFor, worktreesByProject } from '$lib/stores/projectWorktrees';
import { useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';
import { canSendToSharedAgent } from '$lib/services/shared-agent-send';
import {
  BUG_REPORT_LIMIT,
  bugReportDispatchKey,
  projectInstructionsOverhead,
  reportLength,
  validateBugReportDraft,
} from '$lib/services/bug-report';
import {
  bugRecorderState,
  cancelBugVerification,
  discardBugRecording,
  editBugReportText,
  effectiveBugReportText,
  effectiveObservedFailure,
  regenerateBugReportText,
  replayBugRecording,
  sendBugReport,
  setBugAgentCommand,
  setBugAssertionKind,
  setBugAssertionValue,
  setBugObservedFailure,
  startBugVerification,
  stopBugRecording,
  syncBugRecorder,
} from '$lib/stores/bugRecorder';
import { bugProofs, loadBugProofs } from '$lib/stores/bugProofs';
import { classifyBugBaseline, isReproducibleBaseline, type BugVerificationPhase } from '$lib/services/bug-verification';
import BugProofCard from '$lib/components/bug/BugProofCard';
import { bugRouteOf, describeBugStep } from '$lib/services/bugRecorderTypes';
import './BugRecorderPanel.css';

const MAX_REPORTED_STEPS = 40;

const VERIFICATION_LABEL: Record<BugVerificationPhase, string> = {
  armed: 'Waiting for the matching agent turn…',
  matched: 'Agent turn finished. Checking the preview build…',
  'waiting-preview': 'Waiting for the preview to serve the changed checkout…',
  verifying: 'Replaying the recorded steps once…',
  passed: 'Replay passed after the fix.',
  failed: 'The replay did not verify the fix.',
  'manual-required': 'Manual replay needed.',
  interrupted: 'The agent turn was interrupted.',
  'timed-out': 'No matching agent turn completed in time.',
  cancelled: 'Verification cancelled.',
};

const VERIFICATION_ACTIVE: ReadonlySet<BugVerificationPhase> = new Set([
  'armed',
  'matched',
  'waiting-preview',
  'verifying',
]);

/**
 * In-memory local bug recorder + replay panel.
 *
 * Recording, replay and report generation are local and make no model calls.
 * A report leaves the app only when the user explicitly presses Send to agent
 * once; nothing else is attached.
 */
export default function BugRecorderPanel() {
  const state = useStore(bugRecorderState);
  const project = useStore(activeProject);
  const projectSettings = useStore(allProjectSettings);
  const worktrees = useStore(worktreesByProject);
  const activeWorktrees = useStore(activeWorktreeByProject);
  const catalog = useStructuredAgentCatalog();
  const availableAgents = useMemo(
    () => catalog.filter((entry) => entry.installed && canSendToSharedAgent(entry.command)),
    [catalog],
  );
  const proofsByProject = useStore(bugProofs);
  const [verifyOptIn, setVerifyOptIn] = useState(false);
  const [fixtureConfirmed, setFixtureConfirmed] = useState(false);

  useEffect(() => {
    void syncBugRecorder();
    // Leaving the panel stops any live watcher; a cancelled watcher never replays.
    return () => cancelBugVerification();
  }, []);

  useEffect(() => {
    if (project?.id) void loadBugProofs(project.id, project.root_path);
  }, [project?.id, project?.root_path]);

  useEffect(() => {
    if (availableAgents.length === 0) return;
    if (!state.agentCommand || !availableAgents.some((entry) => entry.command === state.agentCommand)) {
      setBugAgentCommand(availableAgents[0].command);
    }
  }, [availableAgents, state.agentCommand]);

  const projectId = project?.id ?? '';
  const projectName = project?.name?.trim() || project?.root_path || '';
  const checkout = useMemo(
    () => (project ? workingRootFor(project.id, project.root_path) : ''),
    // Re-evaluate when the project or active worktree changes.
    [project, worktrees, activeWorktrees],
  );
  const projectInstructions = project
    ? projectConfigFor(projectSettings, project.root_path, project.id)?.customInstructions ?? ''
    : '';
  const instructionsOverhead = projectInstructionsOverhead(projectInstructions);

  if (state.phase === 'idle' || !state.snapshot) return null;

  const { snapshot, result, phase, busy, error } = state;
  const recordedSteps = snapshot.steps;
  const stepCount = recordedSteps.length;
  const busyReplaying = phase === 'replaying' || (phase === 'review' && busy);
  const observedFailure = effectiveObservedFailure(state);
  const reportText = effectiveBugReportText(state);
  const reportChars = reportLength(reportText);
  const overLimit = reportChars > BUG_REPORT_LIMIT;
  const overLimitMessage = overLimit
    ? `Report is ${reportChars} characters. Shorten it by ${reportChars - BUG_REPORT_LIMIT} to fit ${BUG_REPORT_LIMIT}; nothing was cut automatically.`
    : null;
  const expectedResult = state.assertionValue;
  const selectedAgent =
    availableAgents.find((entry) => entry.command === state.agentCommand) ?? availableAgents[0] ?? null;
  const dispatchKey = bugReportDispatchKey(snapshot);
  const sentDispatch = state.dispatch && state.dispatch.key === dispatchKey ? state.dispatch : null;
  const sentBaseline = sentDispatch && state.sentAssertion
    ? classifyBugBaseline(state.sentBaseline, state.sentAssertion)
    : null;
  const baselineReproducible = sentBaseline ? isReproducibleBaseline(sentBaseline) : false;
  const proofForDispatch = projectId && sentDispatch
    ? (proofsByProject[projectId] ?? []).find((proof) => proof.dispatchKey === dispatchKey) ?? null
    : null;
  const verification = sentDispatch ? state.verification : null;
  const verificationActive = Boolean(verification && VERIFICATION_ACTIVE.has(verification.phase));
  const sendValidation = validateBugReportDraft({
    text: reportText,
    observedFailure,
    expectedResult,
  });
  const canSend = Boolean(
    project &&
      projectId &&
      selectedAgent &&
      !sendValidation &&
      !state.sending &&
      !state.busy &&
      phase !== 'replaying' &&
      !sentDispatch &&
      (!verifyOptIn || fixtureConfirmed),
  );

  const onReplay = () => {
    if (busyReplaying) return;
    void replayBugRecording();
  };

  const onSend = () => {
    if (!project || !selectedAgent || !canSend) return;
    void sendBugReport(
      {
        command: selectedAgent.command,
        providerName: selectedAgent.name,
        projectId: project.id,
        projectName,
        checkout,
      },
      {
        verifyOnce: verifyOptIn && fixtureConfirmed,
        fixtureResettable: verifyOptIn && fixtureConfirmed,
      },
    );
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

          {phase !== 'replaying' && (
            <div className="bug-recorder-send">
              <div className="bug-recorder-send-head">
                <strong>Send to agent</strong>
                <span className="bug-recorder-send-tag">One explicit send</span>
              </div>

              {sentDispatch ? (
                <div className="bug-recorder-sent" role="status">
                  <strong>
                    Sent to {sentDispatch.providerName} in a new chat.
                  </strong>
                  <p>
                    Project: {sentDispatch.projectName}
                    {sentDispatch.provider ? ` · Provider: ${sentDispatch.provider}` : ''}
                  </p>
                  <p className="bug-recorder-sent-path" title={sentDispatch.checkout}>
                    Checkout: {sentDispatch.checkout}
                  </p>
                  <p className="bug-recorder-note">
                    Chat pane #{sentDispatch.paneId} ·{' '}
                    {sentDispatch.userItemId
                      ? `linked to report turn ${sentDispatch.userItemId}`
                      : 'report turn not visible in chat state yet'}
                    . No recordings, screenshots, page HTML, logs or traces were attached.
                  </p>

                  <div className="bug-recorder-verify" aria-label="Verify after fix">
                    <div className="bug-recorder-verify-head">
                      <strong>Verify after fix</strong>
                      <span className="bug-recorder-send-tag">
                        {verificationActive ? 'Watching one turn' : 'Opt-in'}
                      </span>
                    </div>

                    {verification ? (
                      <div className={`bug-recorder-verify-state is-${verification.phase}`} role="status">
                        <strong>{VERIFICATION_LABEL[verification.phase]}</strong>
                        {verification.reason && (
                          <p>{verification.reason}</p>
                        )}
                        {verification.reasons.length > 1 && (
                          <ul>
                            {verification.reasons.map((reason, index) => (
                              <li key={`${index}-${reason}`}>{reason}</li>
                            ))}
                          </ul>
                        )}
                        {verificationActive && (
                          <button
                            type="button"
                            className="bug-recorder-btn"
                            onClick={() => cancelBugVerification()}
                          >
                            Cancel verification
                          </button>
                        )}
                        {!verificationActive &&
                          verification.phase !== 'passed' &&
                          verification.phase !== 'failed' && (
                            <button
                              type="button"
                              className="bug-recorder-btn"
                              disabled={busy || busyReplaying || !state.sentAssertion}
                              onClick={() => void replayBugRecording()}
                            >
                              Replay manually
                            </button>
                          )}
                      </div>
                    ) : (
                      <>
                        <p className="bug-recorder-note">
                          {baselineReproducible
                            ? 'The baseline replay reproduced the failure. Opting in watches only the matching agent turn, then replays once against the changed checkout.'
                            : sentBaseline === 'none'
                              ? 'No baseline replay was recorded. Automatic verification is unavailable; replay manually after the fix.'
                              : 'The baseline replay was not a clean assertion failure. Automatic verification is unavailable; replay manually after the fix.'}
                        </p>
                        {baselineReproducible && (
                          <>
                            <label className="bug-recorder-check">
                              <input
                                type="checkbox"
                                checked={fixtureConfirmed}
                                onChange={(event) => setFixtureConfirmed(event.target.checked)}
                              />
                              My test fixture is disposable and can be reset safely.
                            </label>
                            <label className="bug-recorder-check">
                              <input
                                type="checkbox"
                                checked={verifyOptIn}
                                disabled={!fixtureConfirmed}
                                onChange={(event) => setVerifyOptIn(event.target.checked)}
                              />
                              After the matching agent turn finishes, verify once.
                            </label>
                            <button
                              type="button"
                              className="bug-recorder-btn"
                              disabled={!verifyOptIn || !fixtureConfirmed}
                              onClick={() => startBugVerification({ fixtureResettable: fixtureConfirmed })}
                            >
                              Start verification
                            </button>
                            <p className="bug-recorder-note">
                              If the preview cannot prove it is serving the changed checkout and a new
                              build, Spacron will ask for a manual replay instead of claiming a pass.
                            </p>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="bug-recorder-field">
                    <label htmlFor="bug-recorder-observed-input">Observed failure</label>
                    <textarea
                      id="bug-recorder-observed-input"
                      rows={2}
                      value={observedFailure}
                      placeholder={
                        result?.ok
                          ? 'Replay passed. Describe the failure you saw, if you still want to send it.'
                          : 'What actually happened?'
                      }
                      onChange={(event) => setBugObservedFailure(event.target.value)}
                    />
                  </div>

                  <div className="bug-recorder-field">
                    <div className="bug-recorder-expected-head">
                      <label htmlFor="bug-recorder-report-input">Outgoing report</label>
                      <span
                        className={`bug-recorder-count${overLimit ? ' is-over' : ''}`}
                        aria-live="polite"
                      >
                        {reportChars} / {BUG_REPORT_LIMIT} characters
                      </span>
                    </div>
                    <textarea
                      id="bug-recorder-report-input"
                      className="bug-recorder-report"
                      rows={9}
                      spellCheck={false}
                      value={reportText}
                      onChange={(event) => editBugReportText(event.target.value)}
                    />
                    <div className="bug-recorder-report-tools">
                      {state.reportEdited ? (
                        <>
                          <span>Edited manually.</span>
                          <button
                            type="button"
                            className="bug-recorder-link"
                            onClick={() => regenerateBugReportText()}
                          >
                            Reset to template
                          </button>
                        </>
                      ) : (
                        <span>Generated locally from the recording. Edit if needed.</span>
                      )}
                    </div>
                  </div>

                  <div className="bug-recorder-target">
                    {project ? (
                      <>
                        <p className="bug-recorder-target-summary">
                          Will send to <strong>{projectName}</strong> with{' '}
                          <strong>
                            {selectedAgent
                              ? `${selectedAgent.name} (${selectedAgent.agent})`
                              : 'no chat-capable agent'}
                          </strong>
                          .
                        </p>
                        <div className="bug-recorder-target-row">
                          <label htmlFor="bug-recorder-agent-select">Agent</label>
                          <select
                            id="bug-recorder-agent-select"
                            value={selectedAgent?.command ?? ''}
                            disabled={availableAgents.length === 0 || state.sending}
                            onChange={(event) => setBugAgentCommand(event.target.value)}
                          >
                            {availableAgents.length === 0 && (
                              <option value="">No chat-capable agents available</option>
                            )}
                            {availableAgents.map((agent) => (
                              <option key={agent.command} value={agent.command}>
                                {agent.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className="bug-recorder-target-path" title={checkout}>
                          Checkout: {checkout}
                        </p>
                        <p className="bug-recorder-target-note">
                          {instructionsOverhead > 0
                            ? `Spacron chat will append ${instructionsOverhead} characters of project instructions outside this report's ${BUG_REPORT_LIMIT}-character limit.`
                            : 'No project instructions will be appended by Spacron chat.'}{' '}
                          Provider instructions and token usage: unknown.
                        </p>
                      </>
                    ) : (
                      <p className="bug-recorder-note">Open a project to send this report to an agent.</p>
                    )}
                  </div>

                  {overLimitMessage && (
                    <p className="bug-recorder-error" role="alert">
                      {overLimitMessage}
                    </p>
                  )}
                  {!overLimit && sendValidation && (observedFailure.trim() || expectedResult.trim()) && (
                    <p className="bug-recorder-note">{sendValidation}</p>
                  )}
                  {state.sendError && state.sendError !== (overLimitMessage ?? sendValidation) && (
                    <p className="bug-recorder-error" role="alert">
                      {state.sendError}
                    </p>
                  )}

                  <div className="bug-recorder-verify" aria-label="Opt-in verification">
                    <label className="bug-recorder-check">
                      <input
                        type="checkbox"
                        checked={fixtureConfirmed}
                        onChange={(event) => {
                          setFixtureConfirmed(event.target.checked);
                          if (!event.target.checked) setVerifyOptIn(false);
                        }}
                      />
                      My test fixture is disposable and can be reset safely.
                    </label>
                    <label className="bug-recorder-check">
                      <input
                        type="checkbox"
                        checked={verifyOptIn}
                        disabled={!fixtureConfirmed}
                        onChange={(event) => setVerifyOptIn(event.target.checked)}
                      />
                      Verify once after the matching agent turn finishes (opt-in; never sends follow-ups).
                    </label>
                    {verifyOptIn && !fixtureConfirmed && (
                      <p className="bug-recorder-note">Confirm the fixture can be reset first.</p>
                    )}
                  </div>

                  <button
                    type="button"
                    className="bug-recorder-btn is-primary bug-recorder-send-btn"
                    disabled={!canSend}
                    title={
                      sendValidation ??
                      (verifyOptIn && !fixtureConfirmed
                        ? 'Confirm the test fixture can be reset first'
                        : !project
                          ? 'Open a project first'
                          : undefined)
                    }
                    onClick={onSend}
                  >
                    {state.sending
                      ? 'Sending…'
                      : selectedAgent
                        ? `Send to ${selectedAgent.name}`
                        : 'Send to agent'}
                  </button>
                </>
              )}
            </div>
          )}

          {proofForDispatch && (
            <div className="bug-recorder-proof">
              <BugProofCard proof={proofForDispatch} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
