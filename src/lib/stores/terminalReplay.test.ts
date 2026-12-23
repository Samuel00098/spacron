import { expect, it, vi } from 'vitest';

const pty = vi.hoisted(() => ({
  emit: (_text: string) => {},
  resize: vi.fn(async (_cols: number, _rows: number) => {}),
}));
vi.mock('$lib/services/read-aloud', () => ({ speakText: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('$lib/services/pty-bridge', () => ({
  openPty: vi.fn(async (_cols: number, _rows: number, opts: { onData: (bytes: Uint8Array) => void }) => {
    pty.emit = (text) => opts.onData(new TextEncoder().encode(text));
    return { id: 1, write: vi.fn(async () => {}), resize: pty.resize, close: vi.fn(async () => {}) };
  }),
  attachPty: vi.fn(),
  getAvailableShells: vi.fn(async () => []),
}));

import './workspace';
import { createTerminalSession, getSessionReplay, getTerminalGeometry, resizeSession } from './terminal';

it('replays each stretch of output at the grid it was drawn for', async () => {
  await createTerminalSession('C:/work', undefined, '__no-project__');
  const spawned = getTerminalGeometry(1);
  pty.emit('first');
  resizeSession(1, 45, 82);
  pty.emit('second');
  // No output between these: only the final size matters.
  resizeSession(1, 44, 82);
  resizeSession(1, 30, 60);
  pty.emit('third');

  expect(getSessionReplay(1)).toEqual([
    { text: 'first', ...spawned },
    { text: 'second', cols: 82, rows: 45 },
    { text: 'third', cols: 60, rows: 30 },
  ]);

  // Output that has fallen out of the 250k window takes its sizes with it.
  pty.emit('x'.repeat(250000));
  const kept = getSessionReplay(1);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ cols: 60, rows: 30 });
});

it('does not send the PTY a size it already has', () => {
  resizeSession(1, 40, 80);
  pty.resize.mockClear();
  resizeSession(1, 40, 80);
  expect(pty.resize).not.toHaveBeenCalled();
});
