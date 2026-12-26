// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
    clear: () => saved.clear(),
  });
  return {
    backendInvoke: vi.fn(async (cmd: string, args?: { path?: string }) => {
      if (cmd === 'fs_read_dir' && args?.path === '/r') {
        return [{ name: 'main-only.ts', path: '/r/main-only.ts', is_dir: false, size: 10, modified: '0' }];
      }
      if (cmd === 'fs_read_dir' && args?.path === '/r/.spacron/worktrees/remote-main') {
        return [{ name: 'remote-wt.ts', path: '/r/.spacron/worktrees/remote-main/remote-wt.ts', is_dir: false, size: 12, modified: '0' }];
      }
      return [];
    }),
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: mocks.backendInvoke }));
vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { activeProject: writable({ id: 'p', name: 'P', root_path: '/r' }) };
});

import FileExplorer from './FileExplorer';
import { projectRootNodes } from '$lib/stores/explorer';
import { clearViewedWorktree, setViewedWorktree, viewedWorktreeByProject } from '$lib/stores/worktreeView';

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  viewedWorktreeByProject.set({});
  projectRootNodes.set(new Map());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<FileExplorer />));
  await act(async () => { await Promise.resolve(); });
});

afterEach(async () => {
  viewedWorktreeByProject.set({});
  projectRootNodes.set(new Map());
  await act(async () => root.unmount());
  host.remove();
});

it('replaces the displayed files with the selected worktree files and restores main files on Main click', async () => {
  expect(host.textContent).toContain('main-only.ts');
  expect(host.textContent).not.toContain('remote-wt.ts');

  await act(async () => {
    setViewedWorktree('p', { path: '/r/.spacron/worktrees/remote-main', branch: 'thread/remote-main' });
  });
  await act(async () => { await Promise.resolve(); });

  expect(host.textContent).toContain('remote-wt.ts');
  expect(host.textContent).not.toContain('main-only.ts');
  expect(host.querySelector('.explorer-worktree-branch')!.textContent).toBe('thread/remote-main');

  await act(async () => {
    clearViewedWorktree('p');
  });
  await act(async () => { await Promise.resolve(); });

  expect(host.textContent).toContain('main-only.ts');
  expect(host.textContent).not.toContain('remote-wt.ts');
});
