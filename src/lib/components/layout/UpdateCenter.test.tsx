// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import UpdateCenter from './UpdateCenter';

const actions = vi.hoisted(() => ({
  downloadUpdate: vi.fn(), installAgentUpdate: vi.fn(), pendingUpdate: null as null | { version: string },
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '1' }));
vi.mock('$lib/stores/zustand/updater', () => ({
  useUpdaterStore: Object.assign((select: (state: typeof actions) => unknown) => select(actions), { getState: () => actions }),
}));
vi.mock('$lib/react/useStore', () => ({ useStore: (state: unknown) => state }));
vi.mock('$lib/stores/usage', () => ({ usageState: { detected: [] } }));
vi.mock('$lib/services/changelog', () => ({ openChangelogPage: vi.fn() }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/agentUpdates', () => ({
  installAgentUpdate: actions.installAgentUpdate,
  checkAgentUpdates: vi.fn(),
  agentUpdates: { updating: [], byCommand: {
    codex: { command: 'codex', installed: '1', latest: '2', updateAvailable: true },
    runtime: { command: 'antigravity-runtime', installed: '1', latest: '2', updateAvailable: true },
    cursor: { command: 'cursor-agent', installed: '1', latest: '1', updateAvailable: false },
  } },
}));

it('opens the update list without downloading the app or installing agents', () => {
  const view = render(<UpdateCenter />);
  fireEvent.click(screen.getByLabelText('Review updates'));
  expect(screen.getByText('Update all')).toBeTruthy();
  expect(actions.installAgentUpdate).not.toHaveBeenCalled();
  actions.pendingUpdate = { version: '2' };
  view.rerender(<UpdateCenter />);
  fireEvent.click(screen.getByLabelText('Review updates'));
  expect(actions.downloadUpdate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Update Antigravity runtime'));
  expect(actions.installAgentUpdate).toHaveBeenCalledExactlyOnceWith('antigravity-runtime');
  // An agent that is already current has no row and no button.
  expect(screen.queryByText('Check and update')).toBeNull();
  expect(screen.queryByText(/cursor/i)).toBeNull();
  view.unmount();
});

it('never lists agents whose version lookup failed, nor calls them up to date', async () => {
  actions.pendingUpdate = null;
  const { agentUpdates } = await import('$lib/stores/agentUpdates');
  const state = agentUpdates as unknown as { byCommand: Record<string, unknown> };
  state.byCommand = { codex: { command: 'codex', installed: '1', latest: null, updateAvailable: false } };
  const view = render(<UpdateCenter />);
  fireEvent.pointerEnter(view.container.querySelector('.update-center')!);
  expect(await screen.findByText("Couldn't check for updates")).toBeTruthy();
  expect(screen.queryByText(/could not verify|codex|up to date/i)).toBeNull();

  const toggle = screen.getByLabelText('Auto-update agent CLIs when idle') as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(false);
  view.unmount();
});
