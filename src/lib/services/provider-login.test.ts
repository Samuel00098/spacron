// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startProviderLogin } from './provider-login';

const mocks = vi.hoisted(() => ({
  openAgentLogin: vi.fn(), close: vi.fn(), refreshAccounts: vi.fn(), refreshUsage: vi.fn(),
  showToast: vi.fn(), invoke: vi.fn(), write: vi.fn(),
}));
vi.mock('./pty-bridge', () => mocks);
vi.mock('$lib/stores/agentAccounts', () => mocks);
vi.mock('$lib/stores/usage', () => mocks);
vi.mock('$lib/stores/notification', () => mocks);
vi.mock('@tauri-apps/api/core', () => mocks);
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  loadAddon() {} open() {} onData() {} focus() {} dispose() {} write() {}
} }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  mocks.close.mockResolvedValue(undefined);
  mocks.openAgentLogin.mockResolvedValue({ close: mocks.close, write: mocks.write });
});
afterEach(() => {
  document.querySelector<HTMLButtonElement>('dialog button:last-child')?.click();
  vi.useRealTimers();
});

it('keeps browser login prompts hidden and cancels the selected login', async () => {
  await startProviderLogin({ command: 'agy', name: 'Antigravity', accountId: 'work' });
  expect(mocks.openAgentLogin).toHaveBeenCalledWith('agy', 'work', expect.anything());
  expect(document.querySelector('dialog div')?.hasAttribute('hidden')).toBe(true);
  document.querySelector<HTMLButtonElement>('dialog button:last-child')!.click();
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.refreshAccounts).toHaveBeenCalledOnce();
  expect(document.querySelector('dialog')).toBeNull();
});

it('stops first-run chat when login is detected without sending input', async () => {
  mocks.invoke.mockResolvedValue([{ command: 'gemini', signedIn: true }]);
  await startProviderLogin({ command: 'gemini', name: 'Gemini' });
  expect(document.querySelector('dialog div')?.hasAttribute('hidden')).toBe(false);
  await vi.advanceTimersByTimeAsync(4000);
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.refreshUsage).toHaveBeenCalledWith(true);
});

it('shows failure prompts and releases the login process', async () => {
  await startProviderLogin({ command: 'claude', name: 'Claude' });
  mocks.openAgentLogin.mock.calls[0][2].onExit(1);
  expect(document.querySelector('dialog')?.textContent).toContain('could not finish');
  expect(mocks.close).toHaveBeenCalledOnce();
});
