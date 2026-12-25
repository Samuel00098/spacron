import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

import { get } from '$lib/stores/storeCompat';
import { agentRemoteControl } from '$lib/stores/settings';
import { codexTerminalRemote, withCodexServer } from './codex-terminal';

const CHAT = '01a2ad04-fa5e-70e0-a5de-c97c7738e0ba';
const YOLO = '--dangerously-bypass-approvals-and-sandbox';
const launch = (line: string, command = 'codex') => withCodexServer(4, 'codex', command, line);

describe('withCodexServer', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (name: string) => (name === 'codex_terminal_start' ? 'unix://C:/A B/s' : 'connected'));
    agentRemoteControl.set({});
    codexTerminalRemote.set({});
  });

  it('runs a Codex terminal on its own server with remote control on', async () => {
    expect(await launch(`codex ${YOLO} --no-daemon -c a=1`)).toBe(`codex ${YOLO} --remote "unix://C:/A B/s" -c a=1`);
    expect(invoke).toHaveBeenCalledWith('codex_terminal_start', { id: 4, notifyFlags: '', resume: null });
    expect(invoke).toHaveBeenCalledWith('codex_terminal_remote', { id: 4, enabled: true });
    await vi.waitFor(() => expect(get(codexTerminalRemote)[4]).toBe('connected'));
  });

  it('gives a resumed chat its permissions through the server', async () => {
    expect(await launch(`codex resume ${CHAT} ${YOLO} --no-daemon`)).toBe(`codex resume ${CHAT} --remote "unix://C:/A B/s"`);
    expect(invoke).toHaveBeenCalledWith('codex_terminal_start', {
      id: 4, notifyFlags: '', resume: { threadId: CHAT, approvalPolicy: 'never', sandbox: 'danger-full-access' },
    });
    expect(await launch(`codex resume ${CHAT} --sandbox read-only --ask-for-approval on-request --no-daemon`))
      .toBe(`codex resume ${CHAT} --remote "unix://C:/A B/s"`);
    expect(invoke).toHaveBeenCalledWith('codex_terminal_start', {
      id: 4, notifyFlags: '', resume: { threadId: CHAT, approvalPolicy: 'on-request', sandbox: 'read-only' },
    });
  });

  it('launches as before when the server cannot start', async () => {
    invoke.mockRejectedValue('no');
    expect(await launch(`codex resume ${CHAT} ${YOLO} --no-daemon`)).toBe(`codex resume ${CHAT} ${YOLO} --no-daemon`);
    expect(get(codexTerminalRemote)).toEqual({});
  });

  it('starts no server when it is not wanted or cannot work', async () => {
    for (const [line, command] of [
      ['npx codex --no-daemon', 'npx codex'],
      ['codex --remote ws://x --no-daemon', 'codex'],
      [`codex resume --last ${YOLO} --no-daemon`, 'codex'],
      ['codex', 'codex'],
    ]) expect(await launch(line, command)).toBe(line);
    agentRemoteControl.set({ codex: false });
    expect(await launch('codex --no-daemon')).toBe('codex --no-daemon');
    expect(invoke).not.toHaveBeenCalled();
  });
});
