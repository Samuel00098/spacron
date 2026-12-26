// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import { browserProfiles, createBrowserProfile, isProfilePartition, sharedPartition, storagePartition } from '$lib/stores/browserProfiles';
import { createPreviewBrowserTab, previewTabs, restorePreviewTabsState } from '$lib/stores/preview';
import { browsingHistory, clearProfileHistory, recordHistoryVisit } from '$lib/stores/previewHistory';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';
import { BrowserProfiles } from './BrowserProfiles';

vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/platform/bridge', async importOriginal => ({
  ...await importOriginal<typeof import('$lib/platform/bridge')>(),
  isElectronRuntime: () => true,
}));

beforeEach(() => {
  vi.stubGlobal('localStorage', { setItem: vi.fn(), getItem: vi.fn() });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('creates a named session, opens a copy and applies the project default only to future tabs', () => {
  const url = 'https://example.com/';
  useWorkspaceStore.setState({
    projects: new Map([['a', { id: 'a', name: 'A', root_path: '/a', state: { open_files: [], active_file: null, last_modified: '' } }]]),
    activeProjectId: 'a',
  });
  const original = createPreviewBrowserTab(url);
  const close = vi.fn();
  const ui = render(<BrowserProfiles active={sharedPartition} root="/a" url={url} close={close} />);
  fireEvent.change(ui.getByLabelText('New profile name'), { target: { value: ' Work ' } });
  fireEvent.click(ui.getByText('Create'));
  const work = get(browserProfiles).items[0];
  expect(work.name).toBe('Work');
  expect(isProfilePartition(work.partition)).toBe(true);
  expect(() => createBrowserProfile('work')).toThrow(/already/);
  fireEvent.click(ui.getByRole('button', { name: 'Browser profile' }));
  fireEvent.click(ui.getByRole('option', { name: 'Work' }));
  fireEvent.click(ui.getByText('Open page in new tab'));
  expect(close).toHaveBeenCalled();
  expect(get(previewTabs).at(-1)).toMatchObject({ url, partition: work.partition });
  expect(get(previewTabs).find(t => t.id === original)?.partition).toBeUndefined();
  fireEvent.click(ui.getByRole('button', { name: /Default for new tabs/ }));
  fireEvent.click(ui.getByRole('option', { name: 'Work' }));
  createPreviewBrowserTab(url);
  expect(get(previewTabs).at(-1)?.partition).toBe(work.partition);
  createPreviewBrowserTab(url, sharedPartition);
  expect(get(previewTabs).at(-1)?.partition).toBe(sharedPartition);
  useWorkspaceStore.setState({ activeProjectId: null });
  createPreviewBrowserTab(url);
  expect(get(previewTabs).at(-1)?.partition).toBeUndefined();
  const tabs = get(previewTabs);
  restorePreviewTabsState(tabs);
  expect(get(previewTabs).map(t => t.partition)).toEqual(tabs.map(t => t.partition));
  ui.unmount();
});

it('keeps routing tags out of storage partitions and isolates history at identical URLs', () => {
  expect(storagePartition('spacron-bot-agent')).toBe(sharedPartition);
  expect(storagePartition('persist:other')).toBe(sharedPartition);
  const p = createBrowserProfile('Personal');
  expect(storagePartition(p)).toBe(p);
  recordHistoryVisit('https://example.com', 'Default');
  recordHistoryVisit('https://example.com', 'Personal', p);
  clearProfileHistory(p);
  expect(get(browsingHistory).map(entry => entry.title)).toEqual(['Default']);
});
