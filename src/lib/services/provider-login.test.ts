// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startProviderLogin } from './provider-login';

const mocks = vi.hoisted(() => ({
  openAgentLogin: vi.fn(), close: vi.fn(), refreshAccounts: vi.fn(), refreshUsage: vi.fn(),
  showToast: vi.fn(), invoke: vi.fn(), write: vi.fn(), options: vi.fn(), resize: vi.fn(),
}));
vi.mock('./pty-bridge', () => mocks);
vi.mock('$lib/stores/storeCompat', () => ({ get: (value: unknown) => value }));
vi.mock('$lib/stores/theme', () => ({ activeTheme: { type: 'light' } }));
vi.mock('$lib/stores/settings', () => ({ terminalCursorStyle: 'bar', terminalFontSize: 15, resolvedFontFamily: 'monospace' }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('$lib/stores/agentAccounts', () => mocks);
vi.mock('$lib/stores/usage', () => mocks);
vi.mock('$lib/stores/notification', () => mocks);
vi.mock('@tauri-apps/api/core', () => mocks);
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 72;
  rows = 16;
  constructor(options: unknown) { mocks.options(options); }
  loadAddon() {} open() {} onData() {} focus() {} dispose() {} write() {}
} }));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.useFakeTimers();
  vi.clearAllMocks();
  HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  mocks.close.mockResolvedValue(undefined);
  mocks.resize.mockResolvedValue(undefined);
  mocks.openAgentLogin.mockResolvedValue({ close: mocks.close, write: mocks.write, resize: mocks.resize });
});
afterEach(() => {
  vi.unstubAllGlobals();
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

it('uses the light terminal settings and sizes the login session when prompts become visible', async () => {
  await startProviderLogin({ command: 'agy', name: 'Antigravity' });
  expect(mocks.options).toHaveBeenCalledWith(expect.objectContaining({
    fontSize: 15, fontFamily: 'monospace', cursorStyle: 'bar', minimumContrastRatio: 4.5,
  }));
  expect(mocks.resize).not.toHaveBeenCalled();
  const host = document.querySelector('dialog > div > div')!;
  Object.defineProperties(host, { clientWidth: { value: 640 }, clientHeight: { value: 300 } });
  document.querySelector<HTMLButtonElement>('dialog button')!.click();
  expect(mocks.resize).toHaveBeenCalledWith(72, 16);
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
