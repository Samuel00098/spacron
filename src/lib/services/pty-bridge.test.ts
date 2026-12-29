import { expect, it, vi } from 'vitest';
import { openAgentLogin, openPty } from './pty-bridge';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
vi.mock('$lib/stores/storeCompat', () => ({ get: () => null }));
vi.mock('$lib/stores/remoteWorkspace', () => ({ remoteTarget: null }));
vi.mock('./pty-bridge-remote', () => ({}));

it('keeps sign-in and ordinary shell creation separate and closes only once', async () => {
  invoke.mockResolvedValue(42);
  const session = await openAgentLogin('claude', 'work', { onData: vi.fn() });
  expect(invoke).toHaveBeenCalledWith('terminal_agent_login', expect.objectContaining({
    agent: 'claude', accountId: 'work', cols: 88, rows: 20,
  }));
  invoke.mock.calls[0][1].onExit.onmessage(0);
  await session.close();
  expect(invoke.mock.calls.filter(([name]) => name === 'terminal_close')).toHaveLength(1);
  await openPty(80, 24, { onData: vi.fn() }, '/work', 'bash', { A: '1' });
  expect(invoke).toHaveBeenLastCalledWith('terminal_create', expect.objectContaining({
    cwd: '/work', shellProgram: 'bash', env: { A: '1' }, cols: 80, rows: 24,
  }));
});
