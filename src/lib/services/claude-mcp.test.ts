import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ closed: 0 }));

// Like the real transport (`acp.rs`): a line that parses as JSON is delivered
// as a notification, and only other output as a raw line.
vi.mock('$lib/services/acp-transport', () => ({
  withTimeout: <T>(promise: Promise<T>) => promise,
  openAgentSession: async () => {
    let notify: (frame: unknown) => void = () => {};
    return {
      onNotification: async (handler: (frame: unknown) => void) => { notify = handler; },
      onRawLine: async () => {},
      writeRaw: async (line: string) => {
        const { request_id, request } = JSON.parse(line);
        const response = request.subtype === 'mcp_status' ? { mcpServers: [{ name: 'plugin:a:b', status: 'connected' }] } : {};
        queueMicrotask(() => notify({ type: 'control_response', response: { subtype: 'success', request_id, response } }));
      },
      close: async () => { fake.closed += 1; },
    };
  },
}));

import { listClaudeMcpServers } from './claude-mcp';

describe('asking Claude for its servers', () => {
  it('reads answers that arrive as notifications, and closes the session', async () => {
    vi.useFakeTimers();
    const asked = listClaudeMcpServers('/p');
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(asked).resolves.toEqual([{ name: 'plugin:a:b', status: 'connected' }]);
    expect(fake.closed).toBe(1);
    vi.useRealTimers();
  });
});
