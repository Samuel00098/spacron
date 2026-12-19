import { writable, get } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import {
  describeBugStep,
  type BugAssertion,
  type BugRecorderSnapshot,
  type BugReplayResult,
} from '$lib/services/bugRecorderTypes';

export type BugRecorderPhase = 'idle' | 'recording' | 'review' | 'replaying' | 'result';

export interface BugRecorderState {
  phase: BugRecorderPhase;
  snapshot: BugRecorderSnapshot | null;
  assertionKind: BugAssertion['kind'];
  assertionValue: string;
  result: BugReplayResult | null;
  error: string | null;
  busy: boolean;
}

const INITIAL_STATE: BugRecorderState = {
  phase: 'idle',
  snapshot: null,
  assertionKind: 'text',
  assertionValue: '',
  result: null,
  error: null,
  busy: false,
};

export const bugRecorderState = writable<BugRecorderState>(INITIAL_STATE);

let listenerInstalled = false;

function resetState(): void {
  bugRecorderState.set({ ...INITIAL_STATE });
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
        return { ...INITIAL_STATE, assertionKind: state.assertionKind };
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
  bugRecorderState.update((state) => ({ ...state, assertionKind: kind, error: null }));
}

export function setBugAssertionValue(value: string): void {
  // Keep the expected result bounded; it is stored in memory only.
  bugRecorderState.update((state) => ({ ...state, assertionValue: value.slice(0, 300), error: null }));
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

/** Step descriptions for the panel (pure helper, also used in tests). */
export function bugStepSummary(snapshot: BugRecorderSnapshot | null): string[] {
  if (!snapshot) return [];
  return snapshot.steps.map((step) => describeBugStep(step));
}
