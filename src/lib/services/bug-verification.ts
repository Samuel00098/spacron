/**
 * Turn-matched, opt-in verification for a sent bug report.
 *
 * Everything here is local: matching a chat turn, checking a preview identity,
 * and replaying the recorded steps make no model calls. The controller never
 * sends a follow-up, never starts another fix, and never replays on a duplicate
 * or unrelated completion.
 *
 * The important honesty rule: a verification only passes when the replay itself
 * ran every step, found its assertion, and that assertion passed against the
 * expected value that was sent. A missing button, an interrupted run, a stale
 * preview build or an unrelated turn can never produce a pass.
 */
import type { BugAssertion, BugReplayResult } from './bugRecorderTypes';
import type { BugReportDispatch } from './bug-report-dispatch';
import type { StructuredEvent } from './structured-chat/event-journal';

export function normalizeVerificationText(value: string | null | undefined): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalizePath(value: string | null | undefined): string {
  return normalizeVerificationText(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export type BugBaselineStatus =
  | 'none'
  | 'passed'
  | 'reproduced-failure'
  | 'unmet-step'
  | 'interrupted'
  | 'stale-expectation';

/**
 * Decide whether a baseline replay is a reproducible assertion failure.
 *
 * Only `reproduced-failure` is eligible for automatic verification. A replay
 * whose click target was missing (`unmet-step`), timed out/errored
 * (`interrupted`), passed, or was made against a different expected value is
 * not a baseline for "failure before the fix".
 */
export function classifyBugBaseline(
  result: BugReplayResult | null,
  expected: Pick<BugAssertion, 'kind' | 'value'>,
): BugBaselineStatus {
  const expectedValue = normalizeVerificationText(expected.value);
  if (!result || !expectedValue) return 'none';

  // A failed step means the recorded path itself broke (missing button, load
  // timeout, covered target): not a clean assertion baseline.
  if (result.steps.some((step) => !step.ok)) return 'unmet-step';
  if (result.steps.length === 0) return 'interrupted';

  const assertion = result.assertion;
  if (!assertion) return 'interrupted';
  if (
    assertion.kind !== expected.kind ||
    normalizeVerificationText(assertion.value) !== expectedValue
  ) {
    return 'stale-expectation';
  }

  if (result.ok && assertion.passed) return 'passed';
  // A failed assertion normally carries the summary error "Expected result was
  // not met." — that is still a reproduced assertion failure, not an
  // interrupted run.
  if (assertion.passed === false) return 'reproduced-failure';
  if (result.error) return 'interrupted';
  return 'interrupted';
}

export function isReproducibleBaseline(status: BugBaselineStatus): boolean {
  return status === 'reproduced-failure';
}

/** What the preview can honestly say about the build it is serving. */
export interface PreviewIdentityProbe {
  loaded: boolean;
  /** The checkout the preview is serving, when that can be known. */
  servedCheckout: string | null;
  /** A build identity that changes when the preview serves a new build. */
  buildId: string | null;
}

export interface AutoVerifyRequest {
  baseline: BugBaselineStatus;
  fixtureResettable: boolean;
  expectedCheckout: string;
  /** Build identity seen before the fix, when it was captured. */
  baselineBuildId?: string | null;
}

export type AutoVerifyDecision =
  | { mode: 'wait'; reasons: string[] }
  | { mode: 'verify'; reasons: [] }
  | { mode: 'manual'; reasons: string[] };

/**
 * Gate automatic replay. The default preview probe in this app cannot prove a
 * build identity, so the honest answer is a manual replay; the controller still
 * supports a real probe for environments that can prove it.
 */
export function decideAutoVerification(
  probe: PreviewIdentityProbe | null,
  request: AutoVerifyRequest,
): AutoVerifyDecision {
  const reasons: string[] = [];
  if (!isReproducibleBaseline(request.baseline)) {
    reasons.push('The baseline was not a reproducible assertion failure.');
  }
  if (!request.fixtureResettable) {
    reasons.push('The test fixture is not confirmed resettable.');
  }
  if (!probe) return { mode: 'wait', reasons: ['Waiting for the preview.'] };
  if (!probe.loaded) return { mode: 'wait', reasons: ['The preview is still loading.'] };

  if (!probe.servedCheckout) {
    reasons.push('The preview checkout could not be confirmed.');
  } else if (normalizePath(probe.servedCheckout) !== normalizePath(request.expectedCheckout)) {
    reasons.push('The preview is not serving the report checkout.');
  }

  let buildPending = false;
  if (!probe.buildId) {
    reasons.push('The preview build could not be confirmed.');
  } else if (!request.baselineBuildId) {
    reasons.push('The preview build before the fix was not confirmed, so a new build cannot be proven.');
  } else if (probe.buildId === request.baselineBuildId) {
    buildPending = true;
  }

  if (reasons.length > 0) return { mode: 'manual', reasons };
  if (buildPending) {
    return {
      mode: 'wait',
      reasons: ['The preview still serves the build from before the fix.'],
    };
  }
  return { mode: 'verify', reasons: [] };
}

/**
 * Pass only on a clean replay of the expected assertion. Every step must have
 * succeeded and the assertion must be the one that was sent.
 */
export function verificationPassed(
  result: BugReplayResult | null,
  expected: Pick<BugAssertion, 'kind' | 'value'>,
): boolean {
  if (!result || !result.ok || result.error) return false;
  if (result.steps.length === 0 || result.steps.some((step) => !step.ok)) return false;
  const assertion = result.assertion;
  if (!assertion || !assertion.passed) return false;
  if (assertion.kind !== expected.kind) return false;
  return normalizeVerificationText(assertion.value) === normalizeVerificationText(expected.value);
}

export interface VerificationRecord {
  id: string;
  cwd: string;
  projectId: string | null;
  provider?: string;
}

export type VerificationIgnoreReason =
  | 'duplicate'
  | 'unrelated-pane'
  | 'unrelated-session'
  | 'unrelated-turn'
  | 'checkout-mismatch'
  | 'irrelevant-event';

export type VerificationTrackerOutcome =
  | { action: 'ignore'; reason: VerificationIgnoreReason }
  | { action: 'report-turn'; turnId: string }
  | { action: 'matched'; turnId: string }
  | { action: 'interrupted'; turnId: string | null; reason: string };

/**
 * Match events to the one turn that carried this report.
 *
 * The report turn is established from the user message carrying the report
 * (the shared sender may append project instructions) or from the correlated
 * turn captured at dispatch. A completion on any other pane, session, checkout
 * or turn is ignored. The first matching completion wins; later duplicates are
 * ignored rather than replaying twice.
 */
export class BugVerificationTracker {
  private readonly seen = new Set<string>();
  private reportTurnId: string | null;
  private completed = false;
  private interrupted = false;

  constructor(
    private readonly request: {
      dispatch: BugReportDispatch;
      report: string;
    },
  ) {
    this.reportTurnId = request.dispatch.turnId;
  }

  get matchedTurnId(): string | null {
    return this.completed ? this.reportTurnId : null;
  }

  get isFinished(): boolean {
    return this.completed || this.interrupted;
  }

  handle(
    paneId: number,
    event: StructuredEvent,
    record: VerificationRecord | null,
  ): VerificationTrackerOutcome {
    if (this.isFinished) return { action: 'ignore', reason: 'duplicate' };
    if (this.seen.has(event.id)) return { action: 'ignore', reason: 'duplicate' };
    this.seen.add(event.id);

    const { dispatch, report } = this.request;
    if (paneId !== dispatch.paneId) return { action: 'ignore', reason: 'unrelated-pane' };
    if (dispatch.recordId && event.sessionId !== dispatch.recordId) {
      return { action: 'ignore', reason: 'unrelated-session' };
    }
    if (record) {
      if (dispatch.projectId && record.projectId && record.projectId !== dispatch.projectId) {
        return { action: 'ignore', reason: 'unrelated-session' };
      }
      if (
        dispatch.checkout &&
        record.cwd &&
        normalizePath(record.cwd) !== normalizePath(dispatch.checkout)
      ) {
        return { action: 'ignore', reason: 'checkout-mismatch' };
      }
    }

    const item = event.payload?.item as { id?: unknown; kind?: unknown; text?: unknown } | undefined;
    if (event.type === 'user.message' && item) {
      const itemId = typeof item.id === 'string' ? item.id : '';
      const itemText = typeof item.text === 'string' ? item.text : '';
      const isReportItem =
        (dispatch.userItemId && itemId === dispatch.userItemId) ||
        (item.kind === 'user' &&
          Boolean(normalizeVerificationText(report)) &&
          normalizeVerificationText(itemText).startsWith(normalizeVerificationText(report)));
      if (!isReportItem) return { action: 'ignore', reason: 'unrelated-turn' };
      if (event.turnId) {
        this.reportTurnId = event.turnId;
        return { action: 'report-turn', turnId: event.turnId };
      }
      return { action: 'ignore', reason: 'irrelevant-event' };
    }

    if (!this.reportTurnId) return { action: 'ignore', reason: 'irrelevant-event' };
    if (event.turnId && event.turnId !== this.reportTurnId) {
      return { action: 'ignore', reason: 'unrelated-turn' };
    }

    if (event.type === 'turn.completed') {
      const status = event.payload?.status;
      if (status !== undefined && status !== 'ready') {
        return { action: 'ignore', reason: 'unrelated-turn' };
      }
      const reason = event.payload?.reason;
      if (typeof reason === 'string' && reason.trim()) {
        this.interrupted = true;
        return { action: 'interrupted', turnId: this.reportTurnId, reason: reason.trim() };
      }
      this.completed = true;
      return { action: 'matched', turnId: this.reportTurnId };
    }

    if (event.type === 'turn.interrupted') {
      this.interrupted = true;
      const reason = typeof event.payload?.reason === 'string'
        ? event.payload.reason.trim()
        : 'The agent turn was interrupted.';
      return { action: 'interrupted', turnId: this.reportTurnId, reason };
    }

    return { action: 'ignore', reason: 'irrelevant-event' };
  }
}

export type BugVerificationPhase =
  | 'armed'
  | 'matched'
  | 'waiting-preview'
  | 'verifying'
  | 'passed'
  | 'failed'
  | 'manual-required'
  | 'interrupted'
  | 'timed-out'
  | 'cancelled';

export interface BugVerificationState {
  key: string;
  phase: BugVerificationPhase;
  turnId: string | null;
  reason: string | null;
  reasons: string[];
  startedAt: number;
  updatedAt: number;
  replayAttempted: boolean;
  buildId: string | null;
  /** The replay result once a verification replay has run. */
  result: BugReplayResult | null;
}

export interface BugVerificationRequest {
  key: string;
  dispatch: BugReportDispatch;
  report: string;
  fixtureResettable: boolean;
  baseline: BugBaselineStatus;
  expected: BugAssertion;
  /** The checkout the report was sent against; the preview must serve it. */
  expectedCheckout: string;
  baselineBuildId?: string | null;
}

export interface BugVerificationControllerDeps {
  request: BugVerificationRequest;
  subscribeEvents(listener: (paneId: number, event: StructuredEvent) => void): () => void;
  getRecord(paneId: number): VerificationRecord | null;
  probePreview(): PreviewIdentityProbe | Promise<PreviewIdentityProbe>;
  runReplay(): Promise<BugReplayResult>;
  onChange(state: BugVerificationState): void;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => () => void;
  matchTimeoutMs?: number;
  previewTimeoutMs?: number;
  previewPollMs?: number;
}

const DEFAULT_MATCH_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_PREVIEW_TIMEOUT_MS = 30_000;
const DEFAULT_PREVIEW_POLL_MS = 1_000;

/**
 * Watches one explicit send. It starts only after an opt-in send, stops after
 * the first matching completion (or timeout/interrupt), and can replay at most
 * once. It has no path to send another message.
 */
export class BugVerificationController {
  private readonly tracker: BugVerificationTracker;
  private readonly now: () => number;
  private state: BugVerificationState;
  private unsubscribe: (() => void) | null = null;
  private cancelMatchTimer: (() => void) | null = null;
  private cancelSleep: (() => void) | null = null;
  private cancelled = false;
  private replayStarted = false;

  constructor(private readonly deps: BugVerificationControllerDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.tracker = new BugVerificationTracker({
      dispatch: deps.request.dispatch,
      report: deps.request.report,
    });
    const at = this.now();
    this.state = {
      key: deps.request.key,
      phase: 'armed',
      turnId: deps.request.dispatch.turnId,
      reason: null,
      reasons: [],
      startedAt: at,
      updatedAt: at,
      replayAttempted: false,
      buildId: null,
      result: null,
    };
  }

  getState(): BugVerificationState {
    return this.state;
  }

  start(): void {
    if (this.unsubscribe) return;
    this.emit();
    this.unsubscribe = this.deps.subscribeEvents((paneId, event) => this.handleEvent(paneId, event));
    const timeout = this.deps.matchTimeoutMs ?? DEFAULT_MATCH_TIMEOUT_MS;
    this.cancelMatchTimer = this.schedule(() => {
      if (this.cancelled || this.tracker.isFinished) return;
      this.stopListening();
      this.setState({
        phase: 'timed-out',
        reason: 'No matching agent turn completed in time. Replay manually when you are ready.',
      });
    }, timeout);
  }

  /** Stop watching. A cancelled controller never replays. */
  cancel(reason = 'Verification was cancelled.'): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.stopListening();
    this.cancelSleep?.();
    this.cancelSleep = null;
    this.setState({ phase: 'cancelled', reason });
  }

  private stopListening(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelMatchTimer?.();
    this.cancelMatchTimer = null;
  }

  private emit(): void {
    this.deps.onChange(this.state);
  }

  private setState(patch: Partial<BugVerificationState>): void {
    this.state = { ...this.state, ...patch, updatedAt: this.now() };
    this.emit();
  }

  private schedule(fn: () => void, ms: number): () => void {
    if (this.deps.schedule) return this.deps.schedule(fn, ms);
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const cancelTimer = this.schedule(() => {
        this.cancelSleep = null;
        resolve();
      }, ms);
      this.cancelSleep = () => {
        cancelTimer();
        this.cancelSleep = null;
        resolve();
      };
    });
  }

  private handleEvent(paneId: number, event: StructuredEvent): void {
    if (this.cancelled || this.state.phase !== 'armed') return;
    const record = this.deps.getRecord(paneId);
    const outcome = this.tracker.handle(paneId, event, record);

    if (outcome.action === 'interrupted') {
      this.stopListening();
      this.setState({
        phase: 'interrupted',
        turnId: outcome.turnId,
        reason: outcome.reason,
      });
      return;
    }
    if (outcome.action !== 'matched') return;

    this.stopListening();
    this.setState({ phase: 'matched', turnId: outcome.turnId, reason: null });
    void this.verifyOnce();
  }

  private async verifyOnce(): Promise<void> {
    if (this.cancelled || this.replayStarted) return;

    const { baseline, fixtureResettable, expectedCheckout, baselineBuildId } = this.deps.request;
    if (!isReproducibleBaseline(baseline)) {
      this.setState({
        phase: 'manual-required',
        reason: 'The baseline was not a reproducible assertion failure. Replay manually if you still want to check it.',
      });
      return;
    }
    if (!fixtureResettable) {
      this.setState({
        phase: 'manual-required',
        reason: 'The test fixture is not confirmed resettable. Reset it, then replay manually.',
      });
      return;
    }

    this.setState({ phase: 'waiting-preview', reason: 'Waiting for the preview to serve the changed checkout.' });
    const timeout = this.deps.previewTimeoutMs ?? DEFAULT_PREVIEW_TIMEOUT_MS;
    const poll = this.deps.previewPollMs ?? DEFAULT_PREVIEW_POLL_MS;
    const deadline = this.now() + timeout;

    while (!this.cancelled) {
      let probe: PreviewIdentityProbe | null = null;
      try {
        probe = await this.deps.probePreview();
      } catch {
        probe = { loaded: true, servedCheckout: null, buildId: null };
      }
      if (this.cancelled) return;

      const decision = decideAutoVerification(probe, {
        baseline,
        fixtureResettable,
        expectedCheckout,
        baselineBuildId,
      });

      if (decision.mode === 'verify') {
        this.setState({ phase: 'verifying', reason: null, buildId: probe?.buildId ?? null });
        await this.runReplayOnce();
        return;
      }
      if (decision.mode === 'manual') {
        this.setState({
          phase: 'manual-required',
          reason: decision.reasons.join(' '),
          reasons: decision.reasons,
          buildId: probe?.buildId ?? null,
        });
        return;
      }
      if (this.now() >= deadline) {
        this.setState({
          phase: 'manual-required',
          reason: 'The preview did not become ready for verification in time. Replay manually when it is ready.',
          reasons: ['The preview did not become ready for verification in time.'],
        });
        return;
      }
      await this.sleep(Math.max(10, Math.min(poll, deadline - this.now())));
    }
  }

  private async runReplayOnce(): Promise<void> {
    if (this.replayStarted || this.cancelled) return;
    this.replayStarted = true;
    this.setState({ phase: 'verifying', replayAttempted: true });
    try {
      const result = await this.deps.runReplay();
      if (this.cancelled) return;
      const passed = verificationPassed(result, this.deps.request.expected);
      this.setState({
        phase: passed ? 'passed' : 'failed',
        reason: passed
          ? null
          : result.error || (result.assertion && !result.assertion.passed
            ? 'The expected result was still not met after the fix.'
            : 'The replay did not complete, so the fix is not verified.'),
        result,
      });
    } catch (err) {
      if (this.cancelled) return;
      this.setState({
        phase: 'failed',
        reason: err instanceof Error ? err.message : String(err),
        result: null,
      });
    }
  }
}
