import { writable, get } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import {
  bugRouteOf,
  describeBugStep,
  type BugAssertion,
  type BugRecorderSnapshot,
  type BugReplayResult,
} from '$lib/services/bugRecorderTypes';
import {
  autoObservedFailure,
  bugReportDispatchKey,
  buildBugReportText,
  validateBugReportDraft,
} from '$lib/services/bug-report';
import {
  dispatchBugReport,
  type BugReportDispatch,
  type BugReportTarget,
} from '$lib/services/bug-report-dispatch';
import {
  BugVerificationController,
  classifyBugBaseline,
  isReproducibleBaseline,
  type BugBaselineStatus,
  type BugVerificationState,
  type PreviewIdentityProbe,
} from '$lib/services/bug-verification';
import {
  buildBugProof,
  readCheckoutRevision,
  updateProofWithReplay,
  type BugProof,
  type CheckoutRevision,
} from '$lib/services/bug-proof';
import { deleteBugProof, proofForDispatch, saveBugProof } from '$lib/stores/bugProofs';
import { recordForPane, subscribeStructuredEvents } from '$lib/services/structured-chat/session-store';

export type BugRecorderPhase = 'idle' | 'recording' | 'review' | 'replaying' | 'result';

export interface BugRecorderState {
  phase: BugRecorderPhase;
  snapshot: BugRecorderSnapshot | null;
  assertionKind: BugAssertion['kind'];
  assertionValue: string;
  result: BugReplayResult | null;
  error: string | null;
  busy: boolean;
  /** User-edited observed failure; otherwise derived locally from a failed replay. */
  observedFailure: string;
  observedEdited: boolean;
  /** User-edited outgoing report; otherwise generated from the template. */
  reportText: string;
  reportEdited: boolean;
  /** Chat-capable agent command selected for an explicit send. */
  agentCommand: string;
  dispatch: BugReportDispatch | null;
  sending: boolean;
  sendError: string | null;
  /** Snapshot of what was sent, so verification/proof stay tied to that report. */
  sentAssertion: BugAssertion | null;
  sentBaseline: BugReplayResult | null;
  sentObservedFailure: string;
  baselineRevision: CheckoutRevision | null;
  /** Preview build identity observed at send time, when a probe can prove it. */
  baselineBuildId: string | null;
  /** Opt-in verification state for the current sent report. */
  verification: BugVerificationState | null;
}

const INITIAL_STATE: BugRecorderState = {
  phase: 'idle',
  snapshot: null,
  assertionKind: 'text',
  assertionValue: '',
  result: null,
  error: null,
  busy: false,
  observedFailure: '',
  observedEdited: false,
  reportText: '',
  reportEdited: false,
  agentCommand: '',
  dispatch: null,
  sending: false,
  sendError: null,
  sentAssertion: null,
  sentBaseline: null,
  sentObservedFailure: '',
  baselineRevision: null,
  baselineBuildId: null,
  verification: null,
};

export const bugRecorderState = writable<BugRecorderState>(INITIAL_STATE);

let listenerInstalled = false;

interface ActiveVerification {
  controller: BugVerificationController;
  cancelledSilently: boolean;
}

let activeVerification: ActiveVerification | null = null;
let previewProbeForTests: (() => PreviewIdentityProbe | Promise<PreviewIdentityProbe>) | null = null;

const VERIFICATION_ACTIVE_PHASES = new Set(['armed', 'matched', 'waiting-preview', 'verifying']);

/** Test hook: inject a preview probe that can prove checkout/build identity. */
export function __setBugVerificationPreviewProbeForTests(
  probe: (() => PreviewIdentityProbe | Promise<PreviewIdentityProbe>) | null,
): void {
  previewProbeForTests = probe;
}

/** Test hook: stop any live verification watcher between cases. */
export function __resetBugVerificationForTests(): void {
  cancelVerificationSilently();
  previewProbeForTests = null;
}

async function readPreviewIdentityProbe(): Promise<PreviewIdentityProbe> {
  try {
    if (previewProbeForTests) return await previewProbeForTests();
  } catch {
    return { loaded: true, servedCheckout: null, buildId: null };
  }
  // The normal preview proxy has no build identity to prove; be honest.
  return { loaded: true, servedCheckout: null, buildId: null };
}

function cancelVerificationSilently(): void {
  const current = activeVerification;
  if (!current) return;
  activeVerification = null;
  current.cancelledSilently = true;
  current.controller.cancel();
}

function resetState(): void {
  cancelVerificationSilently();
  bugRecorderState.set({ ...INITIAL_STATE });
}

export function bugBaselineForState(state: BugRecorderState): {
  expected: BugAssertion | null;
  baseline: BugBaselineStatus;
} {
  const expected = state.sentAssertion ?? (
    state.assertionValue.trim()
      ? { kind: state.assertionKind, value: state.assertionValue.trim() }
      : null
  );
  if (!expected) return { expected: null, baseline: 'none' };
  const baselineResult = state.dispatch ? state.sentBaseline : state.result;
  return { expected, baseline: classifyBugBaseline(baselineResult, expected) };
}

/** Effective observed-failure text shown in the report editor. */
export function effectiveObservedFailure(state: BugRecorderState): string {
  if (state.observedEdited) return state.observedFailure;
  return autoObservedFailure(state.result, state.snapshot);
}

/** Outgoing report text (edited override, or freshly generated from steps). */
export function effectiveBugReportText(state: BugRecorderState): string {
  if (!state.snapshot) return '';
  if (state.reportEdited) return state.reportText;
  return buildBugReportText({
    snapshot: state.snapshot,
    observedFailure: effectiveObservedFailure(state),
    expectedResult: state.assertionValue,
  });
}

function ensureBugRecorderListener(): void {
  if (listenerInstalled) return;
  const bridge = getElectronBridge();
  if (!bridge) return;
  listenerInstalled = true;
  bridge.listen('browser:bug-recording', (raw) => {
    const snapshot = raw as BugRecorderSnapshot | null;
    if (!snapshot) return;
    bugRecorderState.update((state) => {
      if (snapshot.phase === 'idle') {
        if (state.phase !== 'idle') cancelVerificationSilently();
        return { ...INITIAL_STATE };
      }
      if (!state.snapshot || state.snapshot.tabId !== snapshot.tabId) return state;
      if (state.phase === 'replaying') return { ...state, snapshot };
      const phase: BugRecorderPhase =
        snapshot.phase === 'recording' ? 'recording' : state.phase === 'recording' ? 'review' : state.phase;
      return {
        ...state,
        snapshot,
        phase: phase === 'idle' ? 'review' : phase,
      };
    });
  });
}

/** Restore a recording that is still live in the main process (e.g. after a panel remount). */
export async function syncBugRecorder(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  ensureBugRecorderListener();
  try {
    const snapshot = await bridge.browser.bugRecorder.get();
    if (!snapshot || snapshot.phase === 'idle') return;
    bugRecorderState.update((state) => {
      if (state.phase !== 'idle') return state;
      return {
        ...state,
        snapshot,
        phase: snapshot.phase === 'recording' ? 'recording' : 'review',
      };
    });
  } catch {
    // Recorder IPC unavailable (e.g. older main process); leave idle.
  }
}

export async function startBugRecording(tabId: string): Promise<{ ok: boolean; error?: string }> {
  const bridge = getElectronBridge();
  if (!bridge) return { ok: false, error: 'Record Bug is only available in the desktop app.' };
  ensureBugRecorderListener();
  cancelVerificationSilently();
  bugRecorderState.update((state) => ({ ...state, busy: true, error: null }));
  try {
    const result = await bridge.browser.bugRecorder.start(tabId);
    if (!result.ok) {
      bugRecorderState.update((state) => ({ ...state, busy: false, error: result.error }));
      return { ok: false, error: result.error };
    }
    bugRecorderState.update((state) => ({
      ...state,
      phase: 'recording',
      snapshot: result.snapshot,
      result: null,
      error: null,
      busy: false,
      observedFailure: '',
      observedEdited: false,
      reportText: '',
      reportEdited: false,
      dispatch: null,
      sending: false,
      sendError: null,
      sentAssertion: null,
      sentBaseline: null,
      sentObservedFailure: '',
      baselineRevision: null,
      baselineBuildId: null,
      verification: null,
    }));
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    bugRecorderState.update((state) => ({ ...state, busy: false, error }));
    return { ok: false, error };
  }
}

export async function stopBugRecording(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  bugRecorderState.update((state) => ({ ...state, busy: true }));
  try {
    const snapshot = await bridge.browser.bugRecorder.stop();
    bugRecorderState.update((state) => ({
      ...state,
      snapshot: snapshot ?? state.snapshot,
      phase: 'review',
      busy: false,
    }));
  } catch (err) {
    bugRecorderState.update((state) => ({
      ...state,
      busy: false,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

export async function discardBugRecording(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  try {
    await bridge.browser.bugRecorder.discard();
  } catch {
    // Discard is best-effort; the local state is cleared either way.
  }
  resetState();
}

export function setBugAssertionKind(kind: BugAssertion['kind']): void {
  bugRecorderState.update((state) => ({ ...state, assertionKind: kind, error: null, sendError: null }));
}

export function setBugAssertionValue(value: string): void {
  // Stored in memory only and never silently trimmed; report validation rejects oversized output.
  bugRecorderState.update((state) => ({ ...state, assertionValue: value, error: null, sendError: null }));
}

export function setBugObservedFailure(value: string): void {
  bugRecorderState.update((state) => ({
    ...state,
    observedFailure: value,
    observedEdited: true,
    sendError: null,
  }));
}

export function editBugReportText(value: string): void {
  bugRecorderState.update((state) => ({
    ...state,
    reportText: value,
    reportEdited: true,
    sendError: null,
  }));
}

/** Drop manual report edits and regenerate from the recording template. */
export function regenerateBugReportText(): void {
  bugRecorderState.update((state) => ({
    ...state,
    reportText: '',
    reportEdited: false,
    sendError: null,
  }));
}

export function setBugAgentCommand(command: string): void {
  bugRecorderState.update((state) => ({ ...state, agentCommand: command, sendError: null }));
}

async function executeReplay(expected: BugAssertion): Promise<BugReplayResult> {
  const bridge = getElectronBridge();
  if (!bridge) throw new Error('Record Bug replay is only available in the desktop app.');
  bugRecorderState.update((current) => ({
    ...current,
    phase: 'replaying',
    busy: true,
    result: null,
    error: null,
    sendError: null,
  }));
  try {
    const result = await bridge.browser.bugRecorder.replay({
      kind: expected.kind,
      value: expected.value,
    });
    bugRecorderState.update((current) => ({
      ...current,
      phase: 'result',
      result,
      busy: false,
      error: result.error ?? null,
    }));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    bugRecorderState.update((current) => ({
      ...current,
      phase: 'review',
      busy: false,
      error: message,
    }));
    throw err;
  }
}

async function recordProofFromResult(params: {
  dispatch: BugReportDispatch;
  expected: BugAssertion;
  result: BugReplayResult;
  source: 'auto' | 'manual';
  verificationTurnId?: string | null;
}): Promise<BugProof | null> {
  const { dispatch, expected, result, source } = params;
  const projectId = dispatch.projectId ?? '';
  if (!projectId) return null;
  const revision = await readCheckoutRevision(projectId, dispatch.checkout);
  const existing = proofForDispatch(projectId, dispatch.key);
  let proof: BugProof;
  if (existing) {
    proof = updateProofWithReplay(existing, result, revision, Date.now());
    proof = { ...proof, source, turnId: params.verificationTurnId ?? proof.turnId };
  } else {
    const state = get(bugRecorderState);
    const snapshot = state.snapshot;
    const sentAssertion = state.sentAssertion;
    const baselineExpected = sentAssertion ?? expected;
    proof = buildBugProof({
      dispatch,
      route: snapshot ? bugRouteOf(snapshot.startUrl) : result.finalUrl,
      expected: baselineExpected,
      observedFailure: state.sentObservedFailure,
      baseline: classifyBugBaseline(state.sentBaseline, baselineExpected),
      baselineResult: state.sentBaseline,
      baselineRevision: state.baselineRevision,
      result,
      revision,
      source,
      turnId: params.verificationTurnId ?? null,
    });
    if (baselineExpected.kind !== expected.kind || baselineExpected.value.trim() !== expected.value.trim()) {
      // Manual replay with a changed expectation must not be presented as
      // proof of the report that was sent.
      return null;
    }
  }
  await saveBugProof(projectId, proof);
  return proof;
}

export async function replayBugRecording(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  const state = get(bugRecorderState);
  if (state.busy || state.phase === 'replaying') return;
  if (!state.snapshot || state.phase === 'idle') return;
  if (state.snapshot.phase === 'recording') {
    await stopBugRecording();
  }
  const current = get(bugRecorderState);
  if (!current.assertionValue.trim()) {
    bugRecorderState.update((stateAfter) => ({
      ...stateAfter,
      error: 'Describe what should happen (visible text or URL path) before replaying.',
    }));
    return;
  }
  const expected: BugAssertion = {
    kind: current.assertionKind,
    value: current.assertionValue.trim(),
  };
  try {
    const result = await executeReplay(expected);
    const after = get(bugRecorderState);
    const dispatch = after.dispatch;
    const sent = after.sentAssertion;
    if (
      dispatch &&
      after.snapshot &&
      dispatch.key === bugReportDispatchKey(after.snapshot) &&
      sent &&
      sent.kind === expected.kind &&
      sent.value.trim() === expected.value
    ) {
      await recordProofFromResult({ dispatch, expected: sent, result, source: 'manual' });
    }
  } catch {
    // executeReplay already recorded the error for the panel.
  }
}

/** Replay a stored proof's expectation using the still-live in-memory recording. */
export async function replayProof(proof: BugProof): Promise<{ ok: boolean; error?: string }> {
  const bridge = getElectronBridge();
  if (!bridge) return { ok: false, error: 'Replay is only available in the desktop app.' };
  const state = get(bugRecorderState);
  if (
    !state.snapshot ||
    state.phase === 'idle' ||
    bugReportDispatchKey(state.snapshot) !== proof.dispatchKey
  ) {
    return {
      ok: false,
      error: 'The original recording is no longer in memory. Record the bug again to replay it.',
    };
  }
  if (state.busy || state.phase === 'replaying') {
    return { ok: false, error: 'A replay is already running.' };
  }
  try {
    const result = await executeReplay(proof.expected);
    const revision = await readCheckoutRevision(proof.projectId, proof.checkout);
    const updated = updateProofWithReplay(proof, result, revision, Date.now());
    await saveBugProof(proof.projectId, updated);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function setManualVerification(
  dispatch: BugReportDispatch,
  reason: string,
  reasons: string[],
): void {
  const at = Date.now();
  bugRecorderState.update((current) => ({
    ...current,
    verification: {
      key: dispatch.key,
      phase: 'manual-required',
      turnId: dispatch.turnId,
      reason,
      reasons,
      startedAt: at,
      updatedAt: at,
      replayAttempted: false,
      buildId: null,
      result: null,
    },
  }));
}

/**
 * Opt-in verification after one explicit send. Requires a reproducible
 * baseline failure and an explicit fixture-reset confirmation. The default
 * preview probe cannot prove a build identity, so the controller falls back
 * to a manual replay prompt rather than claiming a pass.
 */
export function startBugVerification(options: { fixtureResettable?: boolean } = {}): boolean {
  const state = get(bugRecorderState);
  if (state.phase === 'idle' || !state.snapshot) return false;
  if (activeVerification) return false;
  const dispatch = state.dispatch;
  if (!dispatch || dispatch.key !== bugReportDispatchKey(state.snapshot)) return false;
  const expected = state.sentAssertion ?? (
    state.assertionValue.trim()
      ? { kind: state.assertionKind, value: state.assertionValue.trim() }
      : null
  );
  if (!expected) return false;
  if (state.verification && VERIFICATION_ACTIVE_PHASES.has(state.verification.phase)) return false;
  if (state.verification?.phase === 'passed' || state.verification?.phase === 'failed') return false;

  const baseline = classifyBugBaseline(state.sentBaseline, expected);
  if (!isReproducibleBaseline(baseline)) {
    const reason = 'A reproducible baseline assertion failure is required before automatic verification. Replay manually instead.';
    setManualVerification(dispatch, reason, [reason]);
    return false;
  }
  if (options.fixtureResettable !== true) {
    const reason = 'Confirm the test fixture can be reset before automatic verification.';
    setManualVerification(dispatch, reason, ['The test fixture is not confirmed resettable.']);
    return false;
  }

  const owner: ActiveVerification = {
    controller: null as unknown as BugVerificationController,
    cancelledSilently: false,
  };
  const controller = new BugVerificationController({
    request: {
      key: dispatch.key,
      dispatch,
      report: dispatch.report,
      fixtureResettable: true,
      baseline,
      expected,
      expectedCheckout: dispatch.checkout,
      baselineBuildId: state.baselineBuildId,
    },
    subscribeEvents: (listener) => subscribeStructuredEvents(listener),
    getRecord: (paneId) => {
      const record = recordForPane(paneId);
      return record
        ? { id: record.id, cwd: record.cwd, projectId: record.projectId, provider: record.provider }
        : null;
    },
    probePreview: () => readPreviewIdentityProbe(),
    runReplay: async () => {
      const current = get(bugRecorderState);
      return executeReplay(current.sentAssertion ?? expected);
    },
    onChange: (next) => {
      if (owner.cancelledSilently) return;
      bugRecorderState.update((current) => ({ ...current, verification: next }));
      if (!VERIFICATION_ACTIVE_PHASES.has(next.phase)) {
        if (activeVerification === owner) activeVerification = null;
      }
      if ((next.phase === 'passed' || next.phase === 'failed') && next.result) {
        const current = get(bugRecorderState);
        const currentDispatch = current.dispatch;
        if (currentDispatch && currentDispatch.key === next.key) {
          void recordProofFromResult({
            dispatch: currentDispatch,
            expected: current.sentAssertion ?? expected,
            result: next.result,
            source: 'auto',
            verificationTurnId: next.turnId,
          });
        }
      }
    },
  });
  owner.controller = controller;
  activeVerification = owner;
  controller.start();
  return true;
}

/** Stop watching for the agent turn / preview. A cancelled watcher never replays. */
export function cancelBugVerification(): void {
  const current = activeVerification;
  if (!current) return;
  activeVerification = null;
  current.controller.cancel();
}

export async function discardBugProof(proof: Pick<BugProof, 'id' | 'projectId'>): Promise<void> {
  await deleteBugProof(proof.projectId, proof.id);
}

export interface SendBugReportOptions {
  /** Explicit opt-in to one verification replay after the matching agent turn. */
  verifyOnce?: boolean;
  /** User confirmed the test fixture is disposable/resettable. */
  fixtureResettable?: boolean;
}

/**
 * Explicit one-time send of the generated/edited report to one selected agent.
 * The store and dispatch helper both refuse duplicate sends for the same
 * recording; a failed send stays retryable.
 */
export async function sendBugReport(
  target: BugReportTarget,
  options: SendBugReportOptions = {},
): Promise<{ ok: boolean; error?: string }> {
  const state = get(bugRecorderState);
  const key = bugReportDispatchKey(state.snapshot);
  if (state.phase === 'idle' || !state.snapshot) {
    return { ok: false, error: 'There is no recorded bug to send.' };
  }
  if (state.sending) return { ok: true };
  if (state.dispatch && state.dispatch.key === key) return { ok: true };

  const reportText = effectiveBugReportText(state);
  const observed = effectiveObservedFailure(state);
  const expected = state.assertionValue;
  const validation = validateBugReportDraft({
    text: reportText,
    observedFailure: observed,
    expectedResult: expected,
  });
  if (validation) {
    bugRecorderState.update((current) => ({ ...current, sendError: validation }));
    return { ok: false, error: validation };
  }
  if (!target.projectId) {
    const error = 'Open a project before sending a bug report.';
    bugRecorderState.update((current) => ({ ...current, sendError: error }));
    return { ok: false, error };
  }
  if (!target.command) {
    const error = 'Choose an agent that supports Spacron chat.';
    bugRecorderState.update((current) => ({ ...current, sendError: error }));
    return { ok: false, error };
  }

  const expectedAssertion: BugAssertion = { kind: state.assertionKind, value: expected.trim() };
  const baselineResult = state.result;
  const verificationRequested = Boolean(options.verifyOnce && options.fixtureResettable);
  bugRecorderState.update((current) => ({ ...current, sending: true, sendError: null }));
  try {
    // Capture the pre-fix checkout and (when opting in) the pre-fix preview
    // build alongside the dispatch, so a stale build cannot pass.
    const dispatchPromise = dispatchBugReport(key, target, reportText);
    const [baselineRevision, baselineProbe, dispatch] = await Promise.all([
      readCheckoutRevision(target.projectId, target.checkout),
      verificationRequested ? readPreviewIdentityProbe() : Promise.resolve(null),
      dispatchPromise,
    ]);
    bugRecorderState.update((current) => ({
      ...current,
      sending: false,
      dispatch,
      sendError: null,
      sentAssertion: expectedAssertion,
      sentBaseline: baselineResult,
      sentObservedFailure: observed,
      baselineRevision,
      baselineBuildId: baselineProbe?.buildId ?? null,
      verification: null,
    }));
    if (verificationRequested) {
      startBugVerification({ fixtureResettable: true });
    }
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    bugRecorderState.update((current) => ({
      ...current,
      sending: false,
      sendError: error,
    }));
    return { ok: false, error };
  }
}

/** Step descriptions for the panel (pure helper, also used in tests). */
export function bugStepSummary(snapshot: BugRecorderSnapshot | null): string[] {
  if (!snapshot) return [];
  return snapshot.steps.map((step) => describeBugStep(step));
}
