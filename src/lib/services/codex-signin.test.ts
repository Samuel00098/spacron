import { expect, it, vi } from 'vitest';
import { signInCodex } from './codex-signin';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), listen: vi.fn(), refreshAccounts: vi.fn(), refreshUsage: vi.fn(), showToast: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => mocks);
vi.mock('@tauri-apps/api/event', () => mocks);
vi.mock('$lib/stores/agentAccounts', () => mocks);
vi.mock('$lib/stores/usage', () => mocks);
vi.mock('$lib/stores/notification', () => mocks);

it('opens the browser and refreshes account and usage only after completion', async () => {
  const stop = vi.fn();
  mocks.listen.mockResolvedValue(stop);
  const authUrl = 'https://auth.openai.com/example';
  mocks.invoke.mockResolvedValue({ authUrl });
  await signInCodex();
  expect(mocks.invoke.mock.calls).toEqual([
    ['chatgpt_login_start', { deviceCode: false }],
    ['preview_open_in_browser', { url: authUrl }],
  ]);
  expect(mocks.refreshAccounts).not.toHaveBeenCalled();
  mocks.listen.mock.calls[0][1]({ payload: { success: true } });
  expect(stop).toHaveBeenCalledOnce();
  expect(mocks.refreshAccounts).toHaveBeenCalledOnce();
  expect(mocks.refreshUsage).toHaveBeenCalledWith(true);
});

it('cancels a failed browser launch and allows a retry', async () => {
  const stop = vi.fn();
  mocks.listen.mockResolvedValue(stop);
  mocks.invoke.mockResolvedValueOnce({ authUrl: 'https://auth.openai.com/example' })
    .mockRejectedValueOnce(new Error('browser unavailable')).mockResolvedValue(undefined);
  await signInCodex();
  expect(stop).toHaveBeenCalledOnce();
  expect(mocks.invoke).toHaveBeenLastCalledWith('chatgpt_login_cancel');
  mocks.invoke.mockResolvedValue({ authUrl: 'https://auth.openai.com/retry' });
  await signInCodex();
  expect(mocks.invoke).toHaveBeenLastCalledWith('preview_open_in_browser', { url: 'https://auth.openai.com/retry' });
});
