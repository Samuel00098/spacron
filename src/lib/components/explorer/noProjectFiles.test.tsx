// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  return { invoke: vi.fn() };
});
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<object>(), invoke: h.invoke }));

import FileExplorer from './FileExplorer';
import SearchPanel from './SearchPanel';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';

const searches = () => h.invoke.mock.calls.filter(([command]) => command === 'search_in_project');

beforeEach(() => {
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (command: string) => (command === 'search_in_project'
    ? { files: [], total_matches: 0, truncated: false }
    : []));
  const project = { id: 'last', name: 'Last', root_path: 'C:/last', state: { open_files: [], active_file: null, last_modified: '' } };
  useWorkspaceStore.setState({ activeProjectId: 'last', openProjectIds: ['last'], projects: new Map([['last', project]]) } as never);
});
afterEach(cleanup);

it('shows no files for a new no-project chat instead of the last project', () => {
  render(<FileExplorer noProject />);
  expect(screen.getByText('This chat has no files yet')).toBeTruthy();
  expect(JSON.stringify(h.invoke.mock.calls)).not.toContain('C:/last');
});

it('searches the chat folder, or nothing, but never the last project', async () => {
  const type = () => fireEvent.change(screen.getByPlaceholderText('Search files'), { target: { value: 'todo' } });
  const view = render(<SearchPanel idle={<div />} resolveScope={async () => null} />);
  type();
  await waitFor(() => expect(screen.getByText('No results found')).toBeTruthy());
  expect(searches()).toHaveLength(0);
  view.unmount();

  render(<SearchPanel idle={<div />} resolveScope={async () => 'chat-one'} />);
  type();
  await waitFor(() => expect(searches()).toHaveLength(1));
  expect(searches()[0][1]).toMatchObject({ projectId: 'chat-one', query: 'todo' });
});
