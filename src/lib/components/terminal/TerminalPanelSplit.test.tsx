// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mounts = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  return { ids: [] as number[], unmounts: 0 };
});

vi.mock('./TerminalPane.tsx', () => ({
  default: function FakePane({ sessionId }: { sessionId: number }) {
    useEffect(() => {
      mounts.ids.push(sessionId);
      return () => { mounts.unmounts += 1; };
    }, []);
    return <div data-testid="pane">{sessionId}</div>;
  },
}));
vi.mock('$lib/services/read-aloud', () => ({ speakText: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('$lib/services/pty-bridge', () => {
  let nextId = 1;
  return {
    openPty: vi.fn(async () => ({ id: nextId++, write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) })),
    attachPty: vi.fn(),
    getAvailableShells: vi.fn(async () => []),
  };
});

import '$lib/stores/workspace';
import { get } from '$lib/stores/storeCompat';
import { activeSessionId, closeNoProjectTerminals, createTerminalSession, noProjectTerminalId, projectTerminalStates, sessions, setActiveTerminalProject } from '$lib/stores/terminal';
import TerminalPanel from './TerminalPanel.tsx';
import { terminalSplits } from './terminalSplits';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

beforeEach(() => { mounts.ids = []; mounts.unmounts = 0; });
afterEach(() => { cleanup(); sessions.set([]); terminalSplits.set([]); });

const grid = () => document.querySelector('.terminal-split-grid') as HTMLElement;
const shown = () => screen.getAllByTestId('pane').filter((pane) => !pane.closest('[style*="display: none"]')).length;

async function open() {
  setActiveTerminalProject('__no-project__');
  render(<TerminalPanel tabbed />);
  await createTerminalSession('C:/work', undefined, '__no-project__');
  await waitFor(() => expect(shown()).toBe(1));
}

it.each([
  ['Split below', 'gridTemplateRows', 'gridTemplateColumns'],
  ['Split right', 'gridTemplateColumns', 'gridTemplateRows'],
] as const)('%s lays the shells out along %s without remounting', async (label, used, unused) => {
  await open();
  fireEvent.click(screen.getAllByLabelText(label)[0]);
  await waitFor(() => expect(shown()).toBe(2));
  expect(grid().style[used]).toContain('repeat(2');
  expect(grid().style[unused]).not.toContain('repeat(2');
  expect(mounts.unmounts).toBe(0);
  expect(new Set(mounts.ids).size).toBe(mounts.ids.length);
});

it('plus shows one new shell on its own and leaves the old one mounted', async () => {
  await open();
  // Earlier tests' shells stay parked with the project, so count from here.
  const before = screen.getAllByTestId('pane').length;
  fireEvent.click(screen.getAllByLabelText('New terminal')[0]);
  await waitFor(() => expect(screen.getAllByTestId('pane').length).toBeGreaterThan(before));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(screen.getAllByTestId('pane')).toHaveLength(before + 1);
  expect(shown()).toBe(1);
  expect(mounts.unmounts).toBe(0);
  expect(new Set(mounts.ids).size).toBe(mounts.ids.length);
});

it('asks before closing any running terminal, and closes only that one', async () => {
  await open();
  fireEvent.click(screen.getAllByLabelText('Split right')[0]);
  await waitFor(() => expect(shown()).toBe(2));
  const before = screen.getAllByTestId('pane').length;
  const closeFirst = () => fireEvent.click(document.querySelector('.terminal-split-rail-close')!);

  closeFirst();
  fireEvent.click(screen.getByText('Keep open'));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getAllByTestId('pane')).toHaveLength(before);

  closeFirst();
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(screen.getAllByTestId('pane')).toHaveLength(before);
  fireEvent.click(screen.getByText('Close and end'));
  await waitFor(() => expect(screen.getAllByTestId('pane')).toHaveLength(before - 1));
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('keeps no-project shells apart from the project active underneath', async () => {
  const none = '__detached__';
  const shellsOf = (id: string) => get(projectTerminalStates).get(id)?.sessions ?? [];
  setActiveTerminalProject('project-a');
  const own = await createTerminalSession('C:/a', undefined, 'project-a');
  render(<TerminalPanel tabbed detached projectId={none} resolveDetachedCwd={async () => 'C:/chat'} />);

  // Opens its own shell in the chat's folder instead of borrowing project A's.
  await waitFor(() => expect(shellsOf(none).map((s) => s.cwd)).toEqual(['C:/chat']));
  await waitFor(() => expect(shown()).toBe(1));
  expect(mounts.ids).not.toContain(own);

  // Plus, split and picking a shell never touch project A.
  fireEvent.click(screen.getAllByLabelText('New terminal')[0]);
  await waitFor(() => expect(shellsOf(none)).toHaveLength(2));
  fireEvent.click(screen.getAllByLabelText('Split right')[0]);
  await waitFor(() => expect(shown()).toBe(2));
  fireEvent.click(document.querySelector('.terminal-split-rail-main')!);
  expect(shellsOf(none).every((s) => s.cwd === 'C:/chat')).toBe(true);
  expect(shellsOf('project-a').map((s) => s.id)).toEqual([own]);
  expect(get(sessions).map((s) => s.id)).toEqual([own]);
  expect(get(activeSessionId)).toBe(own);
});

it('gives each no-project chat its own shells and ends only the closed chat\'s', async () => {
  const [one, two] = [noProjectTerminalId('one'), noProjectTerminalId('two')];
  const shellsOf = (id: string) => get(projectTerminalStates).get(id)?.sessions ?? [];
  render(
    <>
      <TerminalPanel tabbed detached projectId={one} resolveDetachedCwd={async () => 'C:/one'} />
      <TerminalPanel tabbed detached projectId={two} resolveDetachedCwd={async () => 'C:/two'} />
    </>,
  );
  await waitFor(() => expect(shellsOf(one).map((s) => s.cwd)).toEqual(['C:/one']));
  await waitFor(() => expect(shellsOf(two).map((s) => s.cwd)).toEqual(['C:/two']));
  await closeNoProjectTerminals('one');
  expect(shellsOf(one)).toHaveLength(0);
  expect(shellsOf(two)).toHaveLength(1);
});
