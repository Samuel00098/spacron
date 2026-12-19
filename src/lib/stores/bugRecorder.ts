import { writable, get } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import {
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
};

export const bugRecorderState = writable<BugRecorderState>(INITIAL_STATE);

let listenerInstalled = false;

function resetState(): void {
  bugRecorderState.set({ ...INITIAL_STATE });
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

export async function replayBugRecording(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  const state = get(bugRecorderState);
  if (state.busy || state.phase === 'replaying') return;
  if (!state.snapshot || state.phase === 'idle') return;
  if (state.snapshot.phase === 'recording') {
    await stopBugRecording();
  }
  if (!state.assertionValue.trim()) {
    bugRecorderState.update((current) => ({
      ...current,
      error: 'Describe what should happen (visible text or URL path) before replaying.',
    }));
    return;
  }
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
      kind: get(bugRecorderState).assertionKind,
      value: get(bugRecorderState).assertionValue.trim(),
    });
    bugRecorderState.update((current) => ({
      ...current,
      phase: 'result',
      result,
      busy: false,
      error: result.error ?? null,
    }));
  } catch (err) {
    bugRecorderState.update((current) => ({
      ...current,
      phase: 'review',
      busy: false,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

/**
 * Explicit one-time send of the generated/edited report to one selected agent.
 * The store and dispatch helper both refuse duplicate sends for the same
 * recording; a failed send stays retryable.
 */
export async function sendBugReport(target: BugReportTarget): Promise<{ ok: boolean; error?: string }> {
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

  bugRecorderState.update((current) => ({ ...current, sending: true, sendError: null }));
  try {
    const dispatch = await dispatchBugReport(key, target, reportText);
    bugRecorderState.update((current) => ({
      ...current,
      sending: false,
      dispatch,
      sendError: null,
    }));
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
