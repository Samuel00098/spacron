import { describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const { loadAgentHistory } = vi.hoisted(() => ({ loadAgentHistory: vi.fn(async () => [{ agent: 'claude', id: 'a' }]) }));
vi.mock('$lib/services/agent-history', () => ({ loadAgentHistory }));

const { historyRows, refreshHistory } = await import('./agentHistory');

describe('refreshHistory', () => {
  it('shares one scan between callers and keeps the result for later', async () => {
    await Promise.all([refreshHistory(), refreshHistory()]);
    expect(loadAgentHistory).toHaveBeenCalledTimes(1);
    expect(get(historyRows)).toHaveLength(1);
  });

  it('keeps the last list when a later scan fails', async () => {
    loadAgentHistory.mockRejectedValueOnce(new Error('unreadable'));
    await expect(refreshHistory()).rejects.toThrow('unreadable');
    expect(get(historyRows)).toHaveLength(1);
  });
});
