import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
}));

vi.mock('./shared-agent-send', () => ({ sendToSharedAgentChat: mocks.send }));

import {
  __resetBugProofFollowUpForTests,
  dispatchBugProofFollowUp,
} from './bug-proof-followup';

const proof = {
  id: 'proof:bug:1',
  projectId: 'proj-1',
  checkout: '/repo/shop',
  agentCommand: 'codex',
};

describe('dispatchBugProofFollowUp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetBugProofFollowUpForTests();
    mocks.send.mockResolvedValue(77);
  });

  it('sends the explicit text once to the same agent and checkout', async () => {
    const result = await dispatchBugProofFollowUp(proof, '  Please fix the footer  ');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({
      command: 'codex',
      projectId: 'proj-1',
      cwd: '/repo/shop',
      text: 'Please fix the footer',
    });
    expect(result.paneId).toBe(77);
    expect(result.text).toBe('Please fix the footer');
  });

  it('dedupes double clicks and repeated confirms to one dispatch', async () => {
    let resolveSend!: (value: number) => void;
    mocks.send.mockImplementationOnce(() => new Promise<number>((resolve) => { resolveSend = resolve; }));
    const first = dispatchBugProofFollowUp(proof, 'Follow up');
    const second = dispatchBugProofFollowUp(proof, 'Follow up');
    resolveSend(77);
    await expect(first).resolves.toMatchObject({ paneId: 77 });
    await expect(second).resolves.toMatchObject({ paneId: 77 });
    await dispatchBugProofFollowUp(proof, 'Follow up');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed send retryable', async () => {
    mocks.send.mockRejectedValueOnce(new Error('agent offline'));
    await expect(dispatchBugProofFollowUp(proof, 'Follow up')).rejects.toThrow('agent offline');
    await expect(dispatchBugProofFollowUp(proof, 'Follow up')).resolves.toMatchObject({ paneId: 77 });
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('rejects blank, oversized or unlinked follow-ups without sending', async () => {
    await expect(dispatchBugProofFollowUp(proof, '   ')).rejects.toThrow(/Enter/);
    await expect(dispatchBugProofFollowUp(proof, 'x'.repeat(1300))).rejects.toThrow(/limit/);
    await expect(dispatchBugProofFollowUp({ ...proof, projectId: '' }, 'hi')).rejects.toThrow(/project/);
    await expect(dispatchBugProofFollowUp({ ...proof, agentCommand: '' }, 'hi')).rejects.toThrow(/agent/);
    await expect(dispatchBugProofFollowUp({ ...proof, checkout: '' }, 'hi')).rejects.toThrow(/checkout/);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
