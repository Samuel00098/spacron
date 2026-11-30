import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { openAcpSession } from './acp-transport';

describe('ACP stdin keepalive', () => {
  let answer: (value: unknown) => void;
  const writes = () => invoke.mock.calls.filter(([name]) => name === 'acp_write_raw');

  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    invoke.mockImplementation((name: string) => {
      if (name === 'acp_start') return Promise.resolve({ id: 7 });
      if (name === 'acp_request') return new Promise((resolve) => { answer = resolve; });
      return Promise.resolve();
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  async function writesDuring(method: string, command: string, args: string[], rawArgs?: string) {
    const session = await openAcpSession(command, args, '/repo', {}, rawArgs);
    const pending = session.request(method, {});
    await vi.advanceTimersByTimeAsync(3000);
    const during = writes().length;
    answer({ result: {} });
    await pending;
    await vi.advanceTimersByTimeAsync(3000);
    expect(writes()).toHaveLength(during);
    return during;
  }

  it('keeps a Kilo turn fed until the prompt answers', async () => {
    expect(await writesDuring('session/prompt', 'cmd.exe', [], '/d /s /c kilo acp')).toBe(3);
    expect(writes()[0][1]).toEqual({ id: 7, text: '\n' });
  });

  it('recognises a direct or quoted Kilo path', async () => {
    expect(await writesDuring('session/prompt', '/usr/bin/kilocode', ['acp'])).toBe(3);
    invoke.mockClear();
    expect(await writesDuring('session/prompt', 'cmd.exe', [], String.raw`/d /s /c "C:\a b\kilo.cmd" acp`)).toBe(3);
  });

  it('writes nothing for other agents or other requests', async () => {
    expect(await writesDuring('session/prompt', 'cmd.exe', [], '/d /s /c opencode acp')).toBe(0);
    expect(await writesDuring('session/new', 'cmd.exe', [], '/d /s /c kilo acp')).toBe(0);
  });
});
