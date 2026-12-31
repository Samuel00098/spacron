// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import { activePreviewTabId, previewTabs } from '$lib/stores/preview';
import { noteAddressPress, openAddressMenu, openTabMenu } from './browserMenus';

const { showMenu, editField, openSettings } = vi.hoisted(() => ({ showMenu: vi.fn(), editField: vi.fn(), openSettings: vi.fn() }));
vi.mock('$lib/platform/bridge', () => ({
  getElectronBridge: () => ({ browser: { showMenu, editField, reload: vi.fn() } }),
  isElectronRuntime: () => true,
}));
vi.mock('$lib/stores/layout', () => ({ openSettings }));

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

async function rightClickAddress(go = vi.fn()) {
  render(<input defaultValue="example.com" onMouseDown={noteAddressPress} onContextMenu={(e) => void openAddressMenu(e, go)} />);
  const input = screen.getByRole<HTMLInputElement>('textbox');
  await act(async () => {
    fireEvent.mouseDown(input, { button: 2 });
    fireEvent.contextMenu(input);
  });
  return { input, go };
}

it('selects the address, then edits it', async () => {
  showMenu.mockResolvedValue({ action: 'copy' });
  const { input } = await rightClickAddress();
  expect(showMenu).toHaveBeenCalledWith(expect.objectContaining({ kind: 'address', hasSelection: true, hasText: true }));
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 11]);
  expect(editField).toHaveBeenCalledWith('copy');
});

it('goes to the pasted address without editing the field', async () => {
  showMenu.mockResolvedValue({ action: 'paste-and-go', text: 'example.org' });
  const { go } = await rightClickAddress();
  expect(go).toHaveBeenCalledWith('example.org');
  expect(editField).not.toHaveBeenCalled();
});

it.each([
  ['close-others', ['b'], 'b'],
  ['close-right', ['a', 'b'], 'b'],
  ['close', ['a', 'c'], 'a'],
  [null, ['a', 'b', 'c'], 'a'],
])('handles %s on the middle tab', async (action, left, active) => {
  previewTabs.set(['a', 'b', 'c'].map((id) => ({ id, title: id, url: `https://${id}.com`, history: [], historyIndex: 0 })) as never);
  activePreviewTabId.set('a');
  showMenu.mockResolvedValue(action && { action });
  render(<button onContextMenu={(e) => void openTabMenu(e, 'b')}>tab</button>);
  await act(async () => { fireEvent.contextMenu(screen.getByText('tab')); });
  expect(get(previewTabs).map((tab) => tab.id)).toEqual(left);
  expect(get(activePreviewTabId)).toBe(active);
});
