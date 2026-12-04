import { describe, expect, it, vi } from 'vitest';
import { invoke } from './core';

const bridgeInvoke = vi.hoisted(() => vi.fn());
vi.mock('../bridge', () => ({ getElectronBridge: () => ({ invoke: bridgeInvoke }) }));

describe('desktop command errors', () => {
  it('uses the same connection message across commands that display errors directly', async () => {
    for (const command of ['read_aloud_voices', 'list_provider_models', 'source_control_list_workflow_runs']) {
      const cause = new Error(`RPC '${command}': Request failed: error sending request`);
      bridgeInvoke.mockRejectedValueOnce(cause);
      await expect(invoke(command)).rejects.toMatchObject({
        message: 'Internet connection issue. Check your connection and try again.',
        cause,
      });
    }
  });

  it('preserves other failures for the feature to handle', async () => {
    const cause = new Error("RPC 'read_aloud_voices': Fish Audio returned HTTP 401");
    bridgeInvoke.mockRejectedValueOnce(cause);
    await expect(invoke('read_aloud_voices')).rejects.toBe(cause);
  });
});
