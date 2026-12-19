import { describe, expect, it, vi } from 'vitest';
import type { BugReplayResult } from './bugRecorderTypes';
import type { BugReportDispatch } from './bug-report-dispatch';
import type { StructuredEvent } from './structured-chat/event-journal';
import {
  BugVerificationController,
  BugVerificationTracker,
  classifyBugBaseline,
  decideAutoVerification,
  verificationPassed,
  type BugVerificationState,
  type PreviewIdentityProbe,
} from './bug-verification';

const ROUTE = 'http://localhost:3000/checkout';
const REPORT = 'Bug report from Record Bug\nExpected result: Order summary';

function result(overrides: Partial<BugReplayResult> = {}): BugReplayResult {
  return {
    ok: false,
    startedAt: 100,
    finishedAt: 200,
    steps: [
      { index: 0, type: 'click', label: 'Click Pay', ok: true },
      { index: 1, type: 'click', label: 'Click Confirm', ok: true },
    ],
    assertion: {
      kind: 'text',
      value: 'Order summary',
      passed: false,
      actual: 'Payment failed',
    },
    finalUrl: ROUTE,
    beforeScreenshot: null,
    afterScreenshot: null,
    ...overrides,
  };
}

const expected = { kind: 'text' as const, value: 'Order summary' };

const dispatch: BugReportDispatch = {
  key: 'bug:100:tab-1',
  paneId: 12,
  recordId: 'rec-1',
  projectId: 'proj-1',
  projectName: 'Shop',
  provider: 'codex',
  command: 'codex',
  providerName: 'Codex',
  checkout: '/repo/shop',
  report: REPORT,
  sentAt: 1000,
  turnId: 'turn-1',
  userItemId: 'u1',
  userTurnIndex: 0,
  itemCountAtSend: 2,
};

function event(overrides: Partial<StructuredEvent>): StructuredEvent {
  return {
    id: 'evt-1',
    sessionId: 'rec-1',
    seq: 1,
    turnId: 'turn-1',
    type: 'turn.completed',
    at: 2000,
    provider: 'codex',
    payload: {},
    ...overrides,
  };
}

function record() {
  return { id: 'rec-1', cwd: '/repo/shop', projectId: 'proj-1', provider: 'codex' };
}

describe('classifyBugBaseline', () => {
  it('treats a completed step list with a failed assertion and summary error as reproduced', () => {
    expect(classifyBugBaseline(
      result({ error: 'Expected result was not met.' }),
      expected,
    )).toBe('reproduced-failure');
    expect(classifyBugBaseline(result(), expected)).toBe('reproduced-failure');
  });

  it('classifies a failed step as unmet-step rather than a corpus assertion failure', () => {
    expect(classifyBugBaseline(
      result({
        steps: [
          { index: 0, type: 'click', label: 'Click Pay', ok: false, reason: 'not-found' },
        ],
        assertion: null,
        error: 'Stopped at step 1: the target element was not found.',
      }),
      expected,
    )).toBe('unmet-step');
  });

  it('classifies zero steps, missing assertion, or non-assertion errors as interrupted', () => {
    expect(classifyBugBaseline(
      result({ steps: [], assertion: null, error: 'Could not replay: timeout' }),
      expected,
    )).toBe('interrupted');
    expect(classifyBugBaseline(
      result({ assertion: null, error: 'The page did not finish loading.' }),
      expected,
    )).toBe('interrupted');
  });

  it('rejects expectations that do not match the replay assertion', () => {
    expect(classifyBugBaseline(result(), { kind: 'text', value: 'Thank you' })).toBe('stale-expectation');
    expect(classifyBugBaseline(result(), { kind: 'urlPath', value: 'Order summary' })).toBe('stale-expectation');
    expect(classifyBugBaseline(null, expected)).toBe('none');
  });

  it('reports a passing baseline as passed, never as a reproducible failure', () => {
    expect(classifyBugBaseline(
      result({
        ok: true,
        assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
      }),
      expected,
    )).toBe('passed');
  });
});

describe('verificationPassed', () => {
  const passing = result({
    ok: true,
    assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
  });

  it('passes only when all steps ran and the matching assertion passed cleanly', () => {
    expect(verificationPassed(passing, expected)).toBe(true);
    expect(verificationPassed({ ...passing, error: 'Something failed.' }, expected)).toBe(false);
    expect(verificationPassed({ ...passing, steps: [] }, expected)).toBe(false);
    expect(verificationPassed({
      ...passing,
      steps: [{ index: 0, type: 'click', label: 'Click Pay', ok: false }],
    }, expected)).toBe(false);
    expect(verificationPassed(passing, { kind: 'text', value: 'Thank you' })).toBe(false);
    expect(verificationPassed(passing, { kind: 'urlPath', value: 'Order summary' })).toBe(false);
    expect(verificationPassed(null, expected)).toBe(false);
  });
});

describe('decideAutoVerification', () => {
  const probe: PreviewIdentityProbe = {
    loaded: true,
    servedCheckout: '/repo/shop',
    buildId: 'build-2',
  };

  it('waits while the preview has not loaded', () => {
    expect(decideAutoVerification({ loaded: false, servedCheckout: '/repo/shop', buildId: 'b2' }, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    }).mode).toBe('wait');
    expect(decideAutoVerification(null, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    }).mode).toBe('wait');
  });

  it('verifies only with a reproducible baseline, reset fixture, matching checkout and new build', () => {
    expect(decideAutoVerification(probe, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
      baselineBuildId: 'build-1',
    })).toEqual({ mode: 'verify', reasons: [] });
  });

  it('falls back to manual when build identity or checkout cannot be confirmed', () => {
    const manual = decideAutoVerification({ loaded: true, servedCheckout: null, buildId: null }, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    });
    expect(manual.mode).toBe('manual');
    expect(manual.reasons.join(' ')).toMatch(/checkout/i);
    expect(manual.reasons.join(' ')).toMatch(/build/i);

    const wrongCheckout = decideAutoVerification({ ...probe, servedCheckout: '/repo/old' }, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    });
    expect(wrongCheckout.mode).toBe('manual');

    const staleBuild = decideAutoVerification(probe, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
      baselineBuildId: 'build-2',
    });
    expect(staleBuild.mode).toBe('wait');
    expect(staleBuild.reasons.join(' ')).toMatch(/still serves the build from before/i);
  });

  it('falls back to manual when the pre-fix build identity is missing', () => {
    const missingBaseline = decideAutoVerification(probe, {
      baseline: 'reproduced-failure',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    });
    expect(missingBaseline.mode).toBe('manual');
    expect(missingBaseline.reasons.join(' ')).toMatch(/before the fix/i);
  });

  it('refuses verification without a reproducible baseline or fixture confirmation', () => {
    expect(decideAutoVerification(probe, {
      baseline: 'unmet-step',
      fixtureResettable: true,
      expectedCheckout: '/repo/shop',
    }).mode).toBe('manual');
    expect(decideAutoVerification(probe, {
      baseline: 'reproduced-failure',
      fixtureResettable: false,
      expectedCheckout: '/repo/shop',
    }).mode).toBe('manual');
  });
});

describe('BugVerificationTracker', () => {
  it('matches the first completion for the report turn and ignores duplicates', () => {
    const tracker = new BugVerificationTracker({ dispatch, report: REPORT });
    expect(tracker.handle(12, event({ id: 'e1' }), record())).toEqual({
      action: 'matched',
      turnId: 'turn-1',
    });
    expect(tracker.handle(12, event({ id: 'e1' }), record())).toEqual({
      action: 'ignore',
      reason: 'duplicate',
    });
    expect(tracker.handle(12, event({ id: 'e2' }), record())).toEqual({
      action: 'ignore',
      reason: 'duplicate',
    });
  });

  it('ignores unrelated panes, sessions, checkouts and turns', () => {
    const tracker = new BugVerificationTracker({ dispatch, report: REPORT });
    expect(tracker.handle(99, event({ id: 'e1' }), record())).toEqual({
      action: 'ignore',
      reason: 'unrelated-pane',
    });
    expect(tracker.handle(12, event({ id: 'e2', sessionId: 'other' }), record())).toEqual({
      action: 'ignore',
      reason: 'unrelated-session',
    });
    expect(tracker.handle(12, event({ id: 'e3' }), { ...record(), cwd: '/repo/other' })).toEqual({
      action: 'ignore',
      reason: 'checkout-mismatch',
    });
    expect(tracker.handle(12, event({ id: 'e4', turnId: 'turn-2' }), record())).toEqual({
      action: 'ignore',
      reason: 'unrelated-turn',
    });
  });

  it('learns the report turn from the user message and ignores other user messages', () => {
    const withoutTurn: BugReportDispatch = { ...dispatch, turnId: null, userItemId: null };
    const tracker = new BugVerificationTracker({ dispatch: withoutTurn, report: REPORT });
    const userItem = { id: 'u1', kind: 'user', text: `${REPORT}\n\nProject instructions` };
    expect(tracker.handle(12, event({
      id: 'e1',
      type: 'user.message',
      turnId: null,
      payload: { item: userItem },
    }), record())).toEqual({ action: 'ignore', reason: 'irrelevant-event' });
    expect(tracker.handle(12, event({
      id: 'e2',
      type: 'user.message',
      turnId: 'turn-9',
      payload: { item: userItem },
    }), record())).toEqual({ action: 'report-turn', turnId: 'turn-9' });
    expect(tracker.handle(12, event({
      id: 'e3',
      type: 'user.message',
      turnId: 'turn-10',
      payload: { item: { id: 'u2', kind: 'user', text: 'Another request' } },
    }), record())).toEqual({ action: 'ignore', reason: 'unrelated-turn' });
    expect(tracker.handle(12, event({ id: 'e4', turnId: 'turn-9' }), record())).toEqual({
      action: 'matched',
      turnId: 'turn-9',
    });
  });

  it('reports interrupted turns instead of matching them', () => {
    const tracker = new BugVerificationTracker({ dispatch, report: REPORT });
    expect(tracker.handle(12, event({
      id: 'e1',
      type: 'turn.completed',
      payload: { reason: 'usage limit' },
    }), record())).toEqual({
      action: 'interrupted',
      turnId: 'turn-1',
      reason: 'usage limit',
    });
    expect(tracker.isFinished).toBe(true);
  });
});

interface Harness {
  controller: BugVerificationController;
  states: BugVerificationState[];
  emit: (paneId: number, ev: StructuredEvent) => void;
  flush: () => Promise<void>;
  replay: ReturnType<typeof vi.fn>;
  probe: ReturnType<typeof vi.fn>;
  unsubscribed: () => boolean;
}

function harness(
  overrides: Partial<ConstructorParameters<typeof BugVerificationController>[0]> = {},
): Harness {
  let listener: ((paneId: number, ev: StructuredEvent) => void) | null = null;
  let unsubscribed = false;
  const states: BugVerificationState[] = [];
  const replay = vi.fn(async () => result({
    ok: true,
    assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
    error: undefined,
  }));
  const probe = vi.fn(async (): Promise<PreviewIdentityProbe> => ({
    loaded: true,
    servedCheckout: '/repo/shop',
    buildId: 'build-2',
  }));
  const controller = new BugVerificationController({
    request: {
      key: dispatch.key,
      dispatch,
      report: REPORT,
      fixtureResettable: true,
      baseline: 'reproduced-failure',
      expected,
      expectedCheckout: '/repo/shop',
      baselineBuildId: 'build-1',
    },
    subscribeEvents: (fn) => {
      listener = fn;
      return () => {
        listener = null;
        unsubscribed = true;
      };
    },
    getRecord: () => record(),
    probePreview: probe,
    runReplay: replay,
    onChange: (state) => states.push(state),
    ...overrides,
  });
  return {
    controller,
    states,
    emit: (paneId, ev) => listener?.(paneId, ev),
    flush: async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    },
    replay,
    probe,
    unsubscribed: () => unsubscribed,
  };
}

describe('BugVerificationController', () => {
  it('replays once after the matching turn and passes on a clean assertion', async () => {
    const h = harness();
    h.controller.start();
    expect(h.states.at(-1)?.phase).toBe('armed');

    h.emit(12, event({ id: 'e1' }));
    await h.flush();
    await h.flush();

    expect(h.replay).toHaveBeenCalledTimes(1);
    expect(h.unsubscribed()).toBe(true);
    const final = h.states.at(-1)!;
    expect(final.phase).toBe('passed');
    expect(final.replayAttempted).toBe(true);
    expect(final.result?.ok).toBe(true);

    // A later duplicate completion does nothing.
    h.emit(12, event({ id: 'e2' }));
    await h.flush();
    expect(h.replay).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().phase).toBe('passed');
  });

  it('never retries when the replay fails, and reports the reason', async () => {
    const h = harness({
      runReplay: async () => result({ error: 'Expected result was not met.' }),
    });
    h.controller.start();
    h.emit(12, event({ id: 'e1' }));
    await h.flush();
    await h.flush();
    expect(h.controller.getState().phase).toBe('failed');
    expect(h.controller.getState().reason).toMatch(/Still|Expected result|did not verify/i);
  });

  it('falls back to manual when preview identity cannot be proved', async () => {
    const h = harness({
      probePreview: async () => ({ loaded: true, servedCheckout: null, buildId: null }),
    });
    h.controller.start();
    h.emit(12, event({ id: 'e1' }));
    await h.flush();
    await h.flush();
    expect(h.replay).not.toHaveBeenCalled();
    const final = h.states.at(-1)!;
    expect(final.phase).toBe('manual-required');
    expect(final.reasons.length).toBeGreaterThan(0);
  });

  it('waits for a changed checkout/build before replaying', async () => {
    if (vi.isFakeTimers()) vi.useRealTimers();
    const wait = new Promise<void>((resolve) => setTimeout(resolve, 5));
    let calls = 0;
    const h = harness({
      previewPollMs: 5,
      previewTimeoutMs: 300,
      probePreview: async () => {
        calls += 1;
        if (calls <= 2) {
          await wait;
          return { loaded: true, servedCheckout: '/repo/shop', buildId: 'build-1' };
        }
        return { loaded: true, servedCheckout: '/repo/shop', buildId: 'build-2' };
      },
    });
    h.controller.start();
    h.emit(12, event({ id: 'e1' }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    await h.flush();
    expect(h.replay).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().phase).toBe('passed');
  });

  it('asks for a manual replay when a stale build never changes', async () => {
    if (vi.isFakeTimers()) vi.useRealTimers();
    const h = harness({
      previewPollMs: 10,
      previewTimeoutMs: 35,
      probePreview: async () => ({
        loaded: true,
        servedCheckout: '/repo/shop',
        buildId: 'build-1',
      }),
    });
    h.controller.start();
    h.emit(12, event({ id: 'e1' }));
    await new Promise((resolve) => setTimeout(resolve, 90));
    await h.flush();
    expect(h.replay).not.toHaveBeenCalled();
    const final = h.states.at(-1)!;
    expect(final.phase).toBe('manual-required');
    expect(final.reason).toMatch(/in time/i);
  });

  it('does not replay when cancelled after matching or on unrelated events', async () => {
    const h = harness();
    h.controller.start();
    h.emit(99, event({ id: 'e1' }));
    h.emit(12, event({ id: 'e2', turnId: 'other-turn' }));
    await h.flush();
    expect(h.replay).not.toHaveBeenCalled();
    expect(h.controller.getState().phase).toBe('armed');

    h.controller.cancel();
    expect(h.replay).not.toHaveBeenCalled();
    expect(h.controller.getState().phase).toBe('cancelled');
    h.emit(12, event({ id: 'e3' }));
    await h.flush();
    expect(h.replay).not.toHaveBeenCalled();
  });

  it('times out without replaying when no matching turn completes', () => {
    const callbacks: Array<() => void> = [];
    const h = harness({
      matchTimeoutMs: 500,
      schedule: (fn) => {
        callbacks.push(fn);
        return () => {};
      },
    });
    h.controller.start();
    callbacks[0]?.();
    expect(h.replay).not.toHaveBeenCalled();
    expect(h.controller.getState().phase).toBe('timed-out');
  });

  it('does not replay for a non-reproducible baseline or unconfirmed fixture', async () => {
    const h = harness({
      request: {
        key: dispatch.key,
        dispatch,
        report: REPORT,
        fixtureResettable: false,
        baseline: 'reproduced-failure',
        expected,
        expectedCheckout: '/repo/shop',
      },
    });
    h.controller.start();
    h.emit(12, event({ id: 'e1' }));
    await h.flush();
    expect(h.replay).not.toHaveBeenCalled();
    expect(h.controller.getState().phase).toBe('manual-required');
  });
});
