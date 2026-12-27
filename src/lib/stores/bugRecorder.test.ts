import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => ({
  dispatchBugReport: vi.fn(),
}));

vi.mock('$lib/platform/bridge', () => ({ getElectronBridge: () => null, isElectronRuntime: () => false }));
vi.mock('$lib/services/bug-report-dispatch', () => ({
  dispatchBugReport: mocks.dispatchBugReport,
}));

import {
  bugRecorderState,
  editBugReportText,
  effectiveBugReportText,
  effectiveObservedFailure,
  regenerateBugReportText,
  sendBugReport,
  setBugAssertionValue,
  setBugObservedFailure,
  type BugRecorderState,
} from './bugRecorder';
import type { BugRecorderSnapshot, BugReplayResult } from '$lib/services/bugRecorderTypes';

const target = {
  command: 'codex',
  providerName: 'Codex',
  projectId: 'proj-1',
  projectName: 'Shop',
  checkout: '/repo/shop-wt',
};

function snapshot(): BugRecorderSnapshot {
  return {
    phase: 'stopped',
    tabId: 'tab-1',
    startUrl: 'http://localhost:3000/checkout?token=secret',
    startedAt: 100,
    stopReason: null,
    steps: [
      { type: 'navigate', at: 100, url: 'http://localhost:3000/checkout?token=secret' },
      {
        type: 'click',
        at: 101,
        url: 'http://localhost:3000/checkout',
        locator: {
          strategy: 'role',
          value: 'button:Checkout',
          role: 'button',
          name: 'Checkout',
          label: 'Checkout',
          tag: 'button',
        },
      },
    ],
  };
}

function failedResult(): BugReplayResult {
  return {
    ok: false,
    startedAt: 1,
    finishedAt: 2,
    steps: [
      { index: 0, type: 'navigate', label: 'Open', ok: true },
      { index: 1, type: 'click', label: 'Click Checkout', ok: true },
    ],
    assertion: {
      kind: 'text',
      value: 'Order summary',
      passed: false,
      actual: 'hunter2-secret body text',
    },
    finalUrl: 'http://localhost:3000/checkout',
    beforeScreenshot: 'data:image/png;base64,AAAA',
    afterScreenshot: 'data:image/png;base64,BBBB',
    error: 'Expected result was not met.',
  };
}

function resetRecorderState(overrides: Partial<BugRecorderState> = {}): void {
  const current = get(bugRecorderState);
  bugRecorderState.set({
    ...current,
    phase: 'result',
    snapshot: snapshot(),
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
    ...overrides,
  });
}

describe('bug recorder report store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dispatchBugReport.mockImplementation(async (key, _target, report) => ({
      key,
      paneId: -52,
      recordId: 'rec-1',
      projectId: 'proj-1',
      projectName: 'Shop',
      provider: 'codex',
      command: 'codex',
      providerName: 'Codex',
      checkout: '/repo/shop-wt',
      report,
      sentAt: 200,
      turnId: 'turn-1',
      userItemId: 'u1',
      userTurnIndex: 0,
      itemCountAtSend: 1,
    }));
  });

  it('auto-fills observed failure without page body text and builds the report locally', () => {
    resetRecorderState();
    const state = get(bugRecorderState);
    const observed = effectiveObservedFailure(state);
    expect(observed).toContain('Order summary');
    expect(observed).not.toContain('hunter2-secret');
    const report = effectiveBugReportText(state);
    expect(report).toContain('Route: http://localhost:3000/checkout');
    expect(report).not.toContain('token=secret');
    expect(report).toContain('1. Click "Checkout"');
    expect(report).toContain('Expected result: Order summary');
    expect(report).not.toContain('data:image/png');
    expect(report).not.toContain('hunter2-secret');
  });

  it('sends the generated report once for the recording even on double submit', async () => {
    resetRecorderState();
    const report = effectiveBugReportText(get(bugRecorderState));

    const first = await sendBugReport(target);
    const second = await sendBugReport(target);

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(mocks.dispatchBugReport).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchBugReport).toHaveBeenCalledWith('bug:100:tab-1', target, report);
    expect(get(bugRecorderState).dispatch).toMatchObject({ paneId: -52, userItemId: 'u1' });
  });

  it('ignores a second send while the first is still in flight', async () => {
    resetRecorderState();
    let resolveSend: (value: unknown) => void = () => {};
    mocks.dispatchBugReport.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );

    const first = sendBugReport(target);
    const second = await sendBugReport(target);
    expect(second).toEqual({ ok: true });
    expect(get(bugRecorderState).sending).toBe(true);
    resolveSend({
      key: 'bug:100:tab-1', paneId: -52, recordId: 'rec-1', projectId: 'proj-1', projectName: 'Shop',
      provider: 'codex', command: 'codex', providerName: 'Codex', checkout: '/repo/shop-wt',
      report: '', sentAt: 1, turnId: null, userItemId: null, userTurnIndex: null, itemCountAtSend: 0,
    });
    await expect(first).resolves.toEqual({ ok: true });
    expect(mocks.dispatchBugReport).toHaveBeenCalledTimes(1);
  });

  it('refuses an oversized report without trimming it and never calls the sender', async () => {
    resetRecorderState();
    const expected = `Order summary ${'確認'.repeat(50)}`;
    setBugAssertionValue(expected);
    setBugObservedFailure('x'.repeat(1300));
    const report = effectiveBugReportText(get(bugRecorderState));

    const result = await sendBugReport(target);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Shorten it by \d+ to fit 1200; nothing was cut automatically\./);
    expect(report).toContain(expected);
    expect(effectiveBugReportText(get(bugRecorderState))).toBe(report);
    expect(mocks.dispatchBugReport).not.toHaveBeenCalled();
    expect(get(bugRecorderState).sendError).toMatch(/Shorten/);
  });

  it('sends the user-edited report, and resetting brings the template back', async () => {
    resetRecorderState();
    editBugReportText('Custom report body');
    expect(effectiveBugReportText(get(bugRecorderState))).toBe('Custom report body');
    await sendBugReport(target);
    expect(mocks.dispatchBugReport).toHaveBeenCalledWith('bug:100:tab-1', target, 'Custom report body');
    regenerateBugReportText();
    expect(effectiveBugReportText(get(bugRecorderState))).toContain('Bug report from Record Bug');
  });

  it('rejects blank observed failure or expected result without sending', async () => {
    resetRecorderState({ result: null, assertionValue: 'Order summary' });
    expect((await sendBugReport(target)).ok).toBe(false);
    resetRecorderState({ assertionValue: '' });
    expect((await sendBugReport(target)).ok).toBe(false);
    expect(mocks.dispatchBugReport).not.toHaveBeenCalled();
  });

  it('keeps a failed send retryable and reports the error', async () => {
    resetRecorderState();
    mocks.dispatchBugReport.mockRejectedValueOnce(new Error('agent failed to start'));
    const failed = await sendBugReport(target);
    expect(failed).toEqual({ ok: false, error: 'agent failed to start' });
    expect(get(bugRecorderState).sendError).toBe('agent failed to start');
    expect(get(bugRecorderState).dispatch).toBeNull();

    const retry = await sendBugReport(target);
    expect(retry).toEqual({ ok: true });
    expect(mocks.dispatchBugReport).toHaveBeenCalledTimes(2);
    expect(get(bugRecorderState).dispatch).not.toBeNull();
  });
});
