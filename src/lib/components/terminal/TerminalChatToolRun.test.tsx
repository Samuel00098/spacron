// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import ChatMedia from './ChatMedia';
import { ToolRun } from './TerminalChatToolRun';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (_command: string, { path }: { path: string }) => {
    if (path.includes('missing')) throw new Error('not found');
    return `data:${path}`;
  }),
  convertFileSrc: (path: string) => `asset:${path}`,
}));

afterEach(cleanup);

it('shows only the activity summary until a compact tool run is opened', () => {
  render(<ToolRun live compact context={null} items={[{
    id: 'read',
    kind: 'tool',
    text: '',
    toolName: 'read',
    toolStatus: 'running',
    toolInput: JSON.stringify({ path: 'project-brief.md' }),
    toolOutput: 'Long tool output',
  }]} />);

  const summary = screen.getByRole('button', { name: 'Reading 1 file' });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByText('Long tool output')).toBeNull();

  fireEvent.click(summary);
  const [, tool] = screen.getAllByRole('button');
  fireEvent.click(tool);
  expect(screen.getByText('Long tool output')).toBeTruthy();
});

it('keeps the newest line of a live run at one height between tools', () => {
  const edit = (toolStatus: 'running' | 'done') => ({
    id: 'edit',
    kind: 'tool' as const,
    text: '',
    toolName: 'Edit',
    toolStatus,
    toolInput: 'a.ts',
    toolData: { file_path: 'C:/x/a.ts', old_string: 'before', new_string: 'after' },
  });
  const { container, rerender } = render(<ToolRun live context={null} items={[edit('running')]} />);
  const lines = () => container.querySelectorAll('.tcr-run-current .tcr-line:not(.open)').length;
  expect(lines()).toBe(1);

  rerender(<ToolRun live context={null} items={[edit('done')]} />);
  expect(lines()).toBe(1);

  rerender(<ToolRun live={false} context={null} items={[edit('done')]} />);
  expect(lines()).toBe(0);
});

const view = (n: number) => ({ id: `v${n}`, kind: 'tool' as const, text: '', toolName: 'Read', toolStatus: 'done' as const, toolInput: `C:/x/${n}.png` });

it('shows the pictures a run viewed beside its words, and opens all of them', async () => {
  vi.mocked(invoke).mockClear();
  const onOpenImage = vi.fn();
  render(<ToolRun live={false} context={{ cwd: 'C:/x', parentSessionId: null, diffs: true, onOpenFile: vi.fn(), onOpenImage, renderNested: () => null }}
    items={[1, 2, 3, 4, 5].map(view)} />);
  expect(screen.getByRole('button', { name: 'Viewed 5 images' })).toBeTruthy();
  const second = await screen.findByRole('button', { name: 'Open 2.png' });
  // The rest load only when asked for.
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('button', { name: 'Open 2 more' })).toBeTruthy();
  fireEvent.click(second);
  await vi.waitFor(() => expect(onOpenImage).toHaveBeenCalledWith([1, 2, 3, 4, 5].map((n) => `data:C:/x/${n}.png`), 1));
});

it('keeps several pictures small and folds the rest behind a count', async () => {
  const onOpenImage = vi.fn();
  const names = ['a', 'b', 'missing', 'c', 'd', 'e', 'f', 'g'];
  render(<ChatMedia root="C:/x" onOpenImage={onOpenImage} media={names.map((name) => ({ path: `C:/x/${name}.png`, kind: 'image' as const }))} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show 2 more' }));
  expect(screen.getAllByRole('button', { name: /^Open / })).toHaveLength(7);
  fireEvent.click(screen.getByRole('button', { name: 'Open c.png' }));
  expect(onOpenImage).toHaveBeenCalledWith(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => `data:C:/x/${name}.png`), 2);
});

it('looks in the second folder when the first does not have the picture', async () => {
  render(<ChatMedia root="C:/missing" alsoIn="C:/home" onOpenImage={vi.fn()} media={[{ path: 'a.png', kind: 'image' }]} />);
  expect((await screen.findByAltText('a.png')).getAttribute('src')).toContain('home');
});
