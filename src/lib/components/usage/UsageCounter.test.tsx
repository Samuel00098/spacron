// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { closeUsagePanel, installedProviders, usageState, type ProviderUsage } from '$lib/stores/usage';
import UsageCounter from './UsageCounter';

vi.mock('$lib/stores/usage', async (original) => ({
  ...await original<typeof import('$lib/stores/usage')>(),
  startUsagePolling: vi.fn(),
}));
vi.mock('$lib/components/shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));

afterEach(() => {
  cleanup();
  closeUsagePanel();
  usageState.update(s => ({ ...s, providers: [] }));
  vi.unstubAllGlobals();
});

it('keeps installed OpenCode reachable before connection across sidebar sizes', () => {
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const agent = (name: string, status: ProviderUsage['status']): ProviderUsage => ({
    name, status, command: name.toLowerCase(), provider: name.toLowerCase(),
    plan: null, account: null, windows: [], resetCreditsAvailable: null,
    resetCredits: [], error: null, note: null, fetchedAt: 0,
  });
  const { container } = render(<UsageCounter />);
  act(() => usageState.update(s => ({ ...s, providers: installedProviders([
    agent('Claude', 'signedOut'), agent('Codex', 'signedOut'),
    agent('OpenCode', 'notConnected'), agent('Missing', 'notInstalled'),
    agent('Other', 'unsupported'),
  ]) })));
  const width = vi.spyOn(container, 'getBoundingClientRect');
  width.mockReturnValue(new DOMRect(0, 0, 170, 40));
  act(resize);
  fireEvent.click(screen.getByRole('button', { name: '2 more agents' }));
  const ring = () => screen.getByRole('button', { name: /OpenCode usage: Not connected/ });
  fireEvent.click(ring());
  width.mockReturnValue(new DOMRect(0, 0, 400, 40));
  act(resize);
  expect(ring().getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByText(/^\+\d+$/)).toBeNull();
});

it.each(['ok', 'unsupported'] as const)('keeps a signed-in account visible without limits (%s)', status => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  act(() => usageState.update(s => ({ ...s, providers: [{
    name: 'Codex', command: 'codex', provider: 'codex', status,
    plan: 'free', account: null, windows: [], resetCreditsAvailable: null,
    resetCredits: [], error: null, note: 'Signed in. Usage unavailable for this account.', fetchedAt: 0,
  }] })));
  render(<UsageCounter />);
  expect(screen.getByRole('button', { name: /Codex usage: Signed in. Usage unavailable/ })).toBeTruthy();
});
