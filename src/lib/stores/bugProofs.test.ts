import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => ({
  readProjectState: vi.fn(),
  writeProjectState: vi.fn(),
}));

vi.mock('$lib/services/project-state', () => ({
  readProjectState: mocks.readProjectState,
  writeProjectState: mocks.writeProjectState,
}));

import { buildBugProof } from '$lib/services/bug-proof';
import type { BugReportDispatch } from '$lib/services/bug-report-dispatch';
import type { BugReplayResult } from '$lib/services/bugRecorderTypes';
import {
  __resetBugProofsStoreForTests,
  bugProofs,
  deleteBugProof,
  loadBugProofs,
  localProofsFor,
  proofForDispatch,
  saveBugProof,
} from './bugProofs';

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
  report: 'Bug report',
  sentAt: 1000,
  turnId: 'turn-1',
  userItemId: 'u1',
  userTurnIndex: 0,
  itemCountAtSend: 2,
};

const result: BugReplayResult = {
  ok: true,
  startedAt: 1,
  finishedAt: 2,
  steps: [{ index: 0, type: 'click', label: 'Click Pay', ok: true }],
  assertion: { kind: 'text', value: 'Order summary', passed: true, actual: 'Order summary' },
  finalUrl: 'http://localhost:3000/checkout',
  beforeScreenshot: null,
  afterScreenshot: null,
};

function proof(projectId = 'proj-1') {
  return buildBugProof({
    dispatch: { ...dispatch, projectId },
    route: 'http://localhost:3000/checkout',
    expected: { kind: 'text', value: 'Order summary' },
    observedFailure: 'Payment failed',
    baseline: 'reproduced-failure',
    baselineResult: null,
    baselineRevision: null,
    result,
    revision: { head: 'b'.repeat(40), fingerprint: 'fp-1' },
    source: 'manual',
    verifiedAt: 5000,
  });
}

describe('bug proof store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetBugProofsStoreForTests();
  });

  it('loads and parses local proofs once per project unless forced', async () => {
    const stored = proof();
    mocks.readProjectState.mockResolvedValueOnce(JSON.stringify([stored]));
    await expect(loadBugProofs('proj-1', '/repo/shop')).resolves.toEqual([stored]);
    expect(mocks.readProjectState).toHaveBeenCalledWith('proj-1', '/repo/shop', 'bug-proofs.json');
    await loadBugProofs('proj-1');
    expect(mocks.readProjectState).toHaveBeenCalledTimes(1);

    mocks.readProjectState.mockResolvedValueOnce('[]');
    await loadBugProofs('proj-1', '/repo/shop', true);
    expect(mocks.readProjectState).toHaveBeenCalledTimes(2);
    expect(get(bugProofs)['proj-1']).toEqual([]);
  });

  it('treats missing or corrupt state as empty without throwing', async () => {
    mocks.readProjectState.mockRejectedValueOnce(new Error('disk'));
    await expect(loadBugProofs('proj-1')).resolves.toEqual([]);
    mocks.readProjectState.mockResolvedValueOnce('{bad');
    await loadBugProofs('proj-2', null, true);
    expect(localProofsFor('proj-2')).toEqual([]);
  });

  it('saves, replaces duplicates by id, and finds by dispatch', async () => {
    mocks.readProjectState.mockResolvedValue(null);
    const first = proof();
    await saveBugProof('proj-1', first);
    expect(proofForDispatch('proj-1', dispatch.key)).toEqual(first);
    expect(JSON.parse(mocks.writeProjectState.mock.calls[0][2])).toEqual([first]);

    const updated = { ...first, outcome: 'failed' as const, verifiedAt: 6000 };
    await saveBugProof('proj-1', updated);
    expect(localProofsFor('proj-1')).toEqual([updated]);
  });

  it('deletes a proof and persists the remaining list', async () => {
    mocks.readProjectState.mockResolvedValue(null);
    const saved = proof();
    await saveBugProof('proj-1', saved);
    await deleteBugProof('proj-1', saved.id);
    expect(localProofsFor('proj-1')).toEqual([]);
    expect(mocks.writeProjectState).toHaveBeenLastCalledWith('proj-1', 'bug-proofs.json', '[]');
  });
});
