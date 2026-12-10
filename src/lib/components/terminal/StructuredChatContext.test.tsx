// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import StructuredChatContext from './StructuredChatContext';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('loads the current worktree on demand and opens its selected diff read-only', async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'workspace_git_worktree_diff_stat') {
      return {
        branch: 'chat/login',
        base_commit: 'abc123',
        total_additions: 1,
        total_deletions: 1,
        files: [{ path: 'src/login.ts', additions: 1, deletions: 1, status: 'modified' }],
      };
    }
    return {
      staged: '',
      unstaged: 'diff --git a/src/login.ts b/src/login.ts\n--- a/src/login.ts\n+++ b/src/login.ts\n@@ -1 +1 @@\n-old login\n+new login\n',
      untracked: false,
    };
  });
  const repoPath = 'C:/projects/app/.spacron/trees/login';
  render(<StructuredChatContext projectId="app" projectName="App" repoPath={repoPath}
    busy={false} draftSources={[]} onOpenSource={vi.fn()} />);

  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Chat context' }));
  expect(await screen.findByText('chat/login')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('workspace_git_worktree_diff_stat', { projectId: 'app', worktreePath: repoPath });
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(screen.getByRole('dialog', { name: 'Working tree changes' })).toBeTruthy();
  expect(await screen.findByText('new login')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('workspace_git_diff_split', {
    projectId: 'app', repoPath, filePath: 'src/login.ts', baseRef: 'abc123',
  });
  expect(screen.queryByRole('button', { name: /stage/i })).toBeNull();
});

it('opens and adds sources even when the chat has no Git project', () => {
  const onAttach = vi.fn();
  const onOpenSource = vi.fn();
  render(<StructuredChatContext projectId={null} projectName={null} repoPath={null} busy={false}
    draftSources={[{ path: '/tmp/chart.png', name: 'Screenshot.png' }]}
    sources={['/tmp/chart.png', '/work/a.md', '/work/b.md', '/work/c.md']}
    onAttach={onAttach} onOpenSource={onOpenSource} />);

  fireEvent.click(screen.getByRole('button', { name: /Chat context/ }));
  fireEvent.click(screen.getByRole('button', { name: /Screenshot.png/ }));
  expect(onOpenSource).toHaveBeenCalledWith('/tmp/chart.png');
  expect(screen.queryByText('c.md')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View all 4 sources' }));
  fireEvent.click(screen.getByRole('button', { name: 'c.md' }));
  expect(onOpenSource).toHaveBeenCalledWith('/work/c.md');
  fireEvent.click(screen.getByRole('button', { name: /add files/i }));
  expect(onAttach).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
});
