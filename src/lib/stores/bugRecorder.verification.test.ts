import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => {
  let listener: ((paneId: number, event: unknown) => void) | null = null;
  return {
    setListener: (fn: ((paneId: number, event: unknown) => void) | null) => { listener = fn; },
    emit: (paneId: number, event: unknown) => listener?.(paneId, event),
    dispatchBugReport: vi.fn(),
    replay: vi.fn(),
    recordForPane: vi.fn(),
    subscribeEvents: vi.fn((fn: (paneId: number, event: unknown) => void) => {
      listener = fn;
      return () => { listener = null; };
    }),
    invoke: vi.fn(),
    readProjectState: vi.fn(),
    writeProjectState: vi.fn(),
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('$lib/platform/bridge', () => ({
  getElectronBridge: () => ({
    browser: { bugRecorder: { replay: mocks.replay } },
  }),
}));
vi.mock('$lib/services/bug-report-dispatch', () => ({
  dispatchBugReport: mocks.dispatchBugReport,
}));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  subscribeStructuredEvents: mocks.subscribeEvents,
  recordForPane: mocks.recordForPane,
}));
vi.mock('$lib/services/project-state', () => ({
  readProjectState: mocks.readProjectState,
  writeProjectState: mocks.writeProjectState,
}));

import {
  __resetBugVerificationForTests,
  __setBugVerificationPreviewProbeForTests,
  bugRecorderState,
  cancelBugVerification,
  sendBugReport,
  startBugVerification,
  type BugRecorderState,
} from './bugRecorder';
import { __resetBugProofsStoreForTests, localProofsFor } from './bugProofs';
import type { BugRecorderSnapshot, BugReplayResult } from '$lib/services/bugRecorderTypes';

const target = {
  command: 'codex',
  providerName: 'Codex',
  projectId: 'proj-1',
  projectName: 'Shop',
  checkout: '/repo/shop',
};

const snapshot: BugRecorderSnapshot = {
  phase: 'stopped',
  tabId: 'tab-1',
  startUrl: 'http://localhost:3000/checkout',
  startedAt: 100,
  stopReason: null,
  steps: [
    {
      type: 'click',
      at: 101,
      url: 'http://localhost:3000/checkout',
      locator: {
        strategy: 'role',
        value: 'button:Pay',
        role: 'button',
        name: 'Pay',
        label: 'Pay',
        tag: 'button',
      },
    },
  ],
};

function failedResult(): BugReplayResult {
  return {
    ok: false,
    startedAt: 1,
    finishedAt: 2,
    steps: [{ index: 0, type: 'click', label: 'Click Pay', ok: true }],
    assertion: { kind: 'text', value: 'Order summary', passed: false, actual: 'Payment failed' },
    finalUrl: 'http://localhost:3000/checkout',
    beforeScreenshot: 'data:image/png;base64,AAAA',
    afterScreenshot: 'data:image/png;base64,BBBB',
    error: 'Expected result was not met.',
  };
}

function passedResult(): BugReplayResult {
  return {
    ...failedResult(),
    ok: true,
    assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
    error: undefined,
    beforeScreenshot: null,
    afterScreenshot: null,
  };
}

function seedState(overrides: Partial<BugRecorderState> = {}): void {
  const current = get(bugRecorderState);
  bugRecorderState.set({
    ...current,
    phase: 'result',
    snapshot,
    assertionKind: 'text',
    assertionValue: 'Order summary',
    result: failedResult(),
    error: null,
    busy: false,
    observedFailure: '',
    observedEdited: false,
    reportText: '',
    reportEdited: false,
    agentCommand: 'codex',
    dispatch: null,
    sending: false,
    sendError: null,
    sentAssertion: null,
    sentBaseline: null,
    sentObservedFailure: '',
    baselineRevision: null,
    verification: null,
    ...overrides,
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('bug recorder verification and proof wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetBugVerificationForTests();
    __resetBugProofsStoreForTests();
    mocks.setListener(null);
    mocks.readProjectState.mockResolvedValue(null);
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'workspace_checkout_revision') {
        return { head: 'b'.repeat(40), fingerprint: 'fp-after' };
      }
      return null;
    });
    mocks.dispatchBugReport.mockImplementation(async (key: string, _target: unknown, report: string) => ({
      key,
      paneId: 12,
      recordId: 'rec-1',
      projectId: 'proj-1',
      projectName: 'Shop',
      provider: 'codex',
      command: 'codex',
      providerName: 'Codex',
      checkout: '/repo/shop',
      report,
      sentAt: 200,
      turnId: 'turn-1',
      userItemId: 'u1',
      userTurnIndex: 0,
      itemCountAtSend: 2,
    }));
    mocks.recordForPane.mockReturnValue({
      id: 'rec-1',
      cwd: '/repo/shop',
      projectId: 'proj-1',
      provider: 'codex',
    });
    mocks.replay.mockResolvedValue(passedResult());
  });

  it('does not verify unless the user explicitly opted in', async () => {
    seedState();
    await sendBugReport(target);
    expect(get(bugRecorderState).dispatch).not.toBeNull();
    expect(get(bugRecorderState).verification).toBeNull();
    expect(mocks.subscribeEvents).not.toHaveBeenCalled();
  });

  it('replays once after the matching successful turn and saves a local proof', async () => {
    let previewBuildId = 'build-1';
    seedState();
    __setBugVerificationPreviewProbeForTests(() => ({
      loaded: true,
      servedCheckout: '/repo/shop',
      buildId: previewBuildId,
    }));
    await sendBugReport(target, { verifyOnce: true, fixtureResettable: true });
    expect(get(bugRecorderState).verification?.phase).toBe('armed');
    // Simulate the preview rebuilding after the fix.
    previewBuildId = 'build-2';

    // Unrelated completion must not trigger a replay.
    mocks.emit(12, {
      id: 'evt-other',
      sessionId: 'other-session',
      seq: 1,
      turnId: 'turn-other',
      type: 'turn.completed',
      at: 1,
      provider: 'codex',
      payload: {},
    });
    await flush();
    expect(mocks.replay).not.toHaveBeenCalled();
    expect(get(bugRecorderState).verification?.phase).toBe('armed');

    const completion = {
      id: 'evt-done',
      sessionId: 'rec-1',
      seq: 2,
      turnId: 'turn-1',
      type: 'turn.completed',
      at: 2,
      provider: 'codex',
      payload: {},
    };
    mocks.emit(12, completion);
    // Duplicate completion event id must not cause a second replay.
    mocks.emit(12, completion);
    await flush();
    expect(mocks.replay).toHaveBeenCalledTimes(1);
    expect(get(bugRecorderState).verification?.phase).toBe('passed');

    const proofs = localProofsFor('proj-1');
    expect(proofs).toHaveLength(1);
    expect(proofs[0]).toMatchObject({
      outcome: 'passed',
      source: 'auto',
      baseline: 'reproduced-failure',
      checkout: '/repo/shop',
      projectName: 'Shop',
    });
    expect(proofs[0].after.assertion?.actual).toBe('Order summary');
    expect(proofs[0].revision).toEqual({ head: 'b'.repeat(40), fingerprint: 'fp-after' });
  });

  it('never treats an unchanged preview build as a pass', async () => {
    seedState();
    __setBugVerificationPreviewProbeForTests(() => ({
      loaded: true,
      servedCheckout: '/repo/shop',
      buildId: 'build-1',
    }));
    await sendBugReport(target, { verifyOnce: true, fixtureResettable: true });
    expect(get(bugRecorderState).baselineBuildId).toBe('build-1');
    mocks.emit(12, {
      id: 'evt-done',
      sessionId: 'rec-1',
      seq: 2,
      turnId: 'turn-1',
      type: 'turn.completed',
      at: 2,
      provider: 'codex',
      payload: {},
    });
    await flush();
    expect(mocks.replay).not.toHaveBeenCalled();
    expect(get(bugRecorderState).verification?.phase).toBe('waiting-preview');
    expect(localProofsFor('proj-1')).toEqual([]);
    cancelBugVerification();
    expect(mocks.replay).not.toHaveBeenCalled();
  });

  it('falls back to manual replay when preview build identity cannot be proven', async () => {
    seedState();
    await sendBugReport(target, { verifyOnce: true, fixtureResettable: true });
    mocks.emit(12, {
      id: 'evt-done',
      sessionId: 'rec-1',
      seq: 2,
      turnId: 'turn-1',
      type: 'turn.completed',
      at: 2,
      provider: 'codex',
      payload: {},
    });
    await flush();
    expect(mocks.replay).not.toHaveBeenCalled();
    const state = get(bugRecorderState);
    expect(state.verification?.phase).toBe('manual-required');
    expect(state.verification?.reason).toMatch(/checkout|build/i);
  });

  it('requires fixture confirmation and a reproducible baseline before starting', async () => {
    seedState();
    await sendBugReport(target);
    expect(startBugVerification({ fixtureResettable: false })).toBe(false);
    expect(get(bugRecorderState).verification?.phase).toBe('manual-required');
    expect(get(bugRecorderState).verification?.reason).toMatch(/fixture/i);

    seedState({ sentBaseline: { ...failedResult(), steps: [] } });
    expect(get(bugRecorderState).verification).toBeNull();
    // Reset store dispatch and try a fresh baseline failure for a non-reproducible state.
    __resetBugVerificationForTests();
    bugRecorderState.update((state) => ({ ...state, verification: null }));
    seedState({
      phase: 'result',
      result: failedResult(),
      assertionValue: 'Order summary',
    });
    await sendBugReport(target);
    bugRecorderState.update((state) => ({
      ...state,
      sentBaseline: {
        ...failedResult(),
        steps: [{ index: 0, type: 'click', label: 'Click Pay', ok: false }],
      },
    }));
    expect(startBugVerification({ fixtureResettable: true })).toBe(false);
    expect(get(bugRecorderState).verification?.phase).toBe('manual-required');
    expect(mocks.subscribeEvents).not.toHaveBeenCalled();
  });

  it('cancelling stops the watcher so a later matching completion never replays', async () => {
    seedState();
    await sendBugReport(target, { verifyOnce: true, fixtureResettable: true });
    cancelBugVerification();
    expect(get(bugRecorderState).verification?.phase).toBe('cancelled');
    mocks.emit(12, {
      id: 'evt-done',
      sessionId: 'rec-1',
      seq: 2,
      turnId: 'turn-1',
      type: 'turn.completed',
      at: 2,
      provider: 'codex',
      payload: {},
    });
    await flush();
    expect(mocks.replay).not.toHaveBeenCalled();
    expect(localProofsFor('proj-1')).toEqual([]);
  });
});
