// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import StandaloneChatFiles from './StandaloneChatFiles';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
afterEach(cleanup);

it('registers a saved workspace before browsing and opens nested files by path', async () => {
  const root = 'C:/Spacron Chats/Research';
  const reports = `${root}/reports`;
  const report = `${reports}/summary.md`;
  const prepare = vi.fn(async () => {});
  const onOpenFile = vi.fn();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    expect(command).toBe('fs_read_dir');
    expect(prepare).toHaveBeenCalled();
    return args?.path === root
      ? [{ name: 'reports', path: reports, is_dir: true }]
      : [{ name: 'summary.md', path: report, is_dir: false }];
  });
  render(<StandaloneChatFiles root={root} prepare={prepare} hidden={false} onOpenFile={onOpenFile} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'reports' }));
  fireEvent.click(await screen.findByRole('button', { name: 'summary.md' }));
  expect(onOpenFile).toHaveBeenCalledWith(report);
  fireEvent.click(screen.getByRole('button', { name: /parent folder/i }));
  expect(await screen.findByRole('button', { name: 'reports' })).toBeTruthy();
});
