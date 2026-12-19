import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import type { BugReplayResult } from './bugRecorderTypes';
import type { BugReportDispatch } from './bug-report-dispatch';
import {
  BUG_PROOF_ACTUAL_LIMIT,
  BUG_PROOF_MAX_ITEMS,
  BUG_PROOF_MAX_SCREENSHOT_CHARS,
  BUG_PROOF_TEXT_LIMIT,
  boundBugProofs,
  buildBugFollowUpText,
  buildBugProof,
  parseBugProofs,
  proofFreshness,
  proofInboxEntries,
  proofInboxId,
  readCheckoutRevision,
  sanitizeProofActual,
  sanitizeProofRoute,
  updateProofWithReplay,
  validateBugFollowUpText,
  type BugProof,
  type BuildBugProofInput,
} from './bug-proof';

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
  report: 'Bug report from Record Bug\nExpected result: Order summary',
  sentAt: 1000,
  turnId: 'turn-1',
  userItemId: 'u1',
  userTurnIndex: 0,
  itemCountAtSend: 2,
};

function replay(overrides: Partial<BugReplayResult> = {}): BugReplayResult {
  return {
    ok: false,
    startedAt: 100,
    finishedAt: 200,
    steps: [{ index: 0, type: 'click', label: 'Click Pay', ok: true }],
    assertion: {
      kind: 'text',
      value: 'Order summary',
      passed: false,
      actual: 'Payment failed',
    },
    finalUrl: 'http://localhost:3000/checkout?token=secret-abc#frag',
    beforeScreenshot: 'data:image/png;base64,AAAA',
    afterScreenshot: 'data:image/png;base64,BBBB',
    error: 'Expected result was not met.',
    ...overrides,
  };
}

function proofInput(overrides: Partial<BuildBugProofInput> = {}): BuildBugProofInput {
  return {
    dispatch,
    route: 'http://localhost:3000/checkout?session=abc#hash',
    expected: { kind: 'text', value: 'Order summary' },
    observedFailure: 'Payment failed',
    baseline: 'reproduced-failure',
    baselineResult: replay(),
    baselineRevision: { head: 'a'.repeat(40), fingerprint: 'fp-before' },
    result: replay({
      ok: true,
      assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
      error: undefined,
    }),
    revision: { head: 'b'.repeat(40), fingerprint: 'fp-after' },
    source: 'auto',
    verifiedAt: 5000,
    ...overrides,
  };
}

describe('proof sanitisation', () => {
  it('redacts credentials and secret-like values from actual page text and bounds it', () => {
    const actual = sanitizeProofActual(
      'password=hunter2 token: abc123 Authorization: Bearer xyz.abc.def '
      + 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl '
      + `api_key=sk_live_1234567890 ${'x'.repeat(600)}`,
    );
    expect(actual).not.toContain('hunter2');
    expect(actual).not.toContain('abc123');
    expect(actual).not.toContain('xyz.abc.def');
    expect(actual).not.toContain('sk_live');
    expect(actual.length).toBeLessThanOrEqual(BUG_PROOF_ACTUAL_LIMIT);
    expect(actual.endsWith('…')).toBe(true);
    expect(sanitizeProofActual('hunter2-secret body text')).not.toContain('hunter2');
  });

  it('strips query and hash from routes', () => {
    expect(sanitizeProofRoute('http://localhost:3000/orders/42?token=abc#top')).toBe(
      'http://localhost:3000/orders/42',
    );
  });
});

describe('buildBugProof', () => {
  it('records expected/actual, before/after evidence, revision and stale check data', () => {
    const proof = buildBugProof(proofInput());
    expect(proof.id).toBe('proof:bug:100:tab-1');
    expect(proof.outcome).toBe('passed');
    expect(proof.route).toBe('http://localhost:3000/checkout');
    expect(proof.before?.outcome).toBe('failed');
    expect(proof.after.outcome).toBe('passed');
    expect(proof.after.finalUrl).toBe('http://localhost:3000/checkout');
    expect(proof.after.assertion).toMatchObject({
      expected: 'Order summary',
      actual: 'Order summary',
      passed: true,
    });
    expect(proof.baselineRevision).toEqual({ head: 'a'.repeat(40), fingerprint: 'fp-before' });
    expect(proof.revision).toEqual({ head: 'b'.repeat(40), fingerprint: 'fp-after' });
    expect(proof.after.beforeScreenshot).toBe('data:image/png;base64,AAAA');
  });

  it('never calls a failed or incomplete replay a pass', () => {
    const failed = buildBugProof(proofInput({ result: replay() }));
    expect(failed.outcome).toBe('failed');
    const missingStep = buildBugProof(proofInput({
      result: replay({ ok: false, steps: [], assertion: null, error: 'Stopped before all steps ran.' }),
    }));
    expect(missingStep.outcome).toBe('failed');
  });

  it('omits oversized screenshots with a note and never stores query strings', () => {
    const huge = `data:image/png;base64,${'A'.repeat(BUG_PROOF_MAX_SCREENSHOT_CHARS)}`;
    const proof = buildBugProof(proofInput({
      result: replay({
        ok: true,
        assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
        error: undefined,
        beforeScreenshot: huge,
        afterScreenshot: huge,
      }),
    }));
    expect(proof.after.beforeScreenshot).toBeNull();
    expect(proof.after.afterScreenshot).toBeNull();
    expect(proof.after.screenshotsSkipped).toBe(true);
    expect(proof.after.finalUrl).not.toContain('secret-abc');
  });

  it('bounds report and expectation text without silently cutting longer reports elsewhere', () => {
    const proof = buildBugProof(proofInput({
      dispatch: { ...dispatch, report: 'r'.repeat(BUG_PROOF_TEXT_LIMIT + 100) },
    }));
    expect(Array.from(proof.report).length).toBe(BUG_PROOF_TEXT_LIMIT);
    expect(proof.report.endsWith('…')).toBe(true);
  });
});

describe('proofFreshness', () => {
  const proof = buildBugProof(proofInput());

  it('is fresh only when head and working-tree fingerprint both match', () => {
    expect(proofFreshness(proof, { head: 'b'.repeat(40), fingerprint: 'fp-after' })).toBe('fresh');
    expect(proofFreshness(proof, { head: 'c'.repeat(40), fingerprint: 'fp-after' })).toBe('stale');
    expect(proofFreshness(proof, { head: 'b'.repeat(40), fingerprint: 'fp-changed' })).toBe('stale');
  });

  it('is unknown, never fresh, when either revision is unavailable', () => {
    expect(proofFreshness(proof, null)).toBe('unknown');
    expect(proofFreshness(updateProofWithReplay(proof, replay(), null), {
      head: 'b'.repeat(40),
      fingerprint: 'fp-after',
    })).toBe('unknown');
    expect(proofFreshness({ ...proof, revision: null }, {
      head: 'b'.repeat(40),
      fingerprint: 'fp-after',
    })).toBe('unknown');
  });
});

describe('proof persistence parsing and bounds', () => {
  it('round-trips a proof and sanitizes tampered stored values', () => {
    const proof = buildBugProof(proofInput());
    const raw = JSON.stringify([proof]);
    expect(parseBugProofs(raw)).toEqual([proof]);

    const tampered = JSON.parse(raw) as Array<Record<string, unknown>>;
    (tampered[0].after as Record<string, unknown>).finalUrl =
      'http://localhost:3000/checkout?token=leak';
    ((tampered[0].after as Record<string, unknown>).assertion as Record<string, unknown>).actual =
      'password=topsecret';
    (tampered[0] as Record<string, unknown>).report = 'x'.repeat(5000);
    const parsed = parseBugProofs(JSON.stringify(tampered))[0];
    expect(parsed.after.finalUrl).toBe('http://localhost:3000/checkout');
    expect(parsed.after.assertion?.actual).not.toContain('topsecret');
    expect(Array.from(parsed.report).length).toBe(BUG_PROOF_TEXT_LIMIT);

    const fakePass = JSON.parse(JSON.stringify([proof])) as Array<Record<string, unknown>>;
    fakePass[0].outcome = 'passed';
    const fakeAfter = fakePass[0].after as Record<string, unknown>;
    fakeAfter.outcome = 'failed';
    (fakeAfter.assertion as Record<string, unknown>).passed = false;
    expect(parseBugProofs(JSON.stringify(fakePass))[0].outcome).toBe('failed');
  });

  it('returns an empty list for malformed state and ignores invalid entries', () => {
    expect(parseBugProofs(null)).toEqual([]);
    expect(parseBugProofs('not json')).toEqual([]);
    expect(parseBugProofs('{"proofs":[{"id":"","after":{}}]}')).toEqual([]);
  });

  it('dedupes by id keeping the newest, caps count, and strips screenshots when oversized', () => {
    const base = buildBugProof(proofInput());
    const older = { ...base, verifiedAt: 100 };
    const newer = { ...base, verifiedAt: 200, outcome: 'failed' as const };
    expect(boundBugProofs([older, newer])).toEqual([newer]);

    const many = Array.from({ length: BUG_PROOF_MAX_ITEMS + 5 }, (_, index) => ({
      ...base,
      id: `proof:${index}`,
      verifiedAt: index,
    }));
    const bounded = boundBugProofs(many);
    expect(bounded).toHaveLength(BUG_PROOF_MAX_ITEMS);
    expect(bounded[0].id).toBe('proof:5');

    const huge: BugProof = {
      ...base,
      id: 'proof:huge',
      after: {
        ...base.after,
        beforeScreenshot: `data:image/png;base64,${'A'.repeat(9_000_000)}`,
      },
    };
    const stripped = boundBugProofs([huge]);
    expect(stripped[0].after.beforeScreenshot).toBeNull();
    expect(stripped[0].after.screenshotsSkipped).toBe(true);
  });
});

describe('proof inbox entries and follow-up', () => {
  it('derives local inbox entries that respect read and cleared state', () => {
    const proof = buildBugProof(proofInput());
    const id = proofInboxId(proof.id);
    const unread = proofInboxEntries([proof], new Set(), new Set(), 0);
    expect(unread).toHaveLength(1);
    expect(unread[0].proof).toBe(proof);
    expect(unread[0].projectId).toBe('proj-1');
    expect(unread[0].kind).toBe('proof');
    expect(unread[0].status).toBe('proof');
    expect(unread[0].read).toBe(false);
    expect(unread[0].title).toContain('Order summary');
    expect(unread[0].body).toContain('Passed after fix');

    expect(proofInboxEntries([proof], new Set([id]), new Set(), 0)[0].read).toBe(true);
    expect(proofInboxEntries([proof], new Set(), new Set([id]), 0)).toEqual([]);
    expect(proofInboxEntries([proof], new Set(), new Set(), 5000)).toEqual([]);
  });

  it('builds an explicit text-only follow-up carrying expected, actual and revision', () => {
    const proof = buildBugProof(proofInput());
    const text = buildBugFollowUpText(proof);
    expect(text).toContain('Expected result: Order summary');
    expect(text).toContain('Verification result: passed');
    expect(text).toContain('Actual: Order summary');
    expect(text).toContain(`Revision: ${'b'.repeat(40)}`);
    expect(text).toContain('Working-tree fingerprint: fp-after');
    expect(text).toContain('Checkout: /repo/shop');
    expect(validateBugFollowUpText(text)).toBeNull();
    expect(validateBugFollowUpText('')).toMatch(/Enter/);
    expect(validateBugFollowUpText('x'.repeat(1300))).toMatch(/Shorten/);
  });
});

describe('readCheckoutRevision', () => {
  it('reads head and fingerprint through the backend command', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ head: 'abc123', fingerprint: 'fp-1' });
    await expect(readCheckoutRevision('proj-1', '/repo/shop')).resolves.toEqual({
      head: 'abc123',
      fingerprint: 'fp-1',
    });
    expect(invoke).toHaveBeenCalledWith('workspace_checkout_revision', {
      projectId: 'proj-1',
      repoPath: '/repo/shop',
    });
  });

  it('returns null on backend failure or invalid responses', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('no git'));
    await expect(readCheckoutRevision('proj-1', null)).resolves.toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce({ head: '', fingerprint: 'fp' });
    await expect(readCheckoutRevision('proj-1')).resolves.toBeNull();
    expect(readCheckoutRevision('')).resolves.toBeNull();
  });
});
