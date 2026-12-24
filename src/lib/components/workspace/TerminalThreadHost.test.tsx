// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import TerminalThreadHost from './TerminalThreadHost';
import { structuredSessions, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';

const mocks = vi.hoisted(() => ({
  dismissStandaloneChat: vi.fn(),
  closeProjectListChat: vi.fn(),
  openNextProjectChat: vi.fn(async () => {}),
  launchTerminalThread: vi.fn(async () => 99),
  stopTerminalThread: vi.fn(async () => {}),
  switchTerminalThreadToChat: vi.fn(async () => true),
}));

vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { projects: writable(new Map()) };
});
vi.mock('$lib/stores/terminal', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    allProjectSessions: writable([{ id: 7, isRunning: true, isExecuting: false }]),
    getAgentDisplayName: (preset: string | null) => (preset === 'freebuff' ? 'Freebuff' : preset),
  };
});
vi.mock('$lib/stores/chatViewSettings', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { chatShowWorkspace: writable(false) };
});
vi.mock('$lib/stores/chatNavigation', () => ({
  closeProjectListChat: mocks.closeProjectListChat,
  dismissStandaloneChat: mocks.dismissStandaloneChat,
}));
vi.mock('$lib/stores/defaultChat', () => ({
  openNextProjectChat: mocks.openNextProjectChat,
}));
vi.mock('$lib/components/terminal/TerminalPane', () => ({
  default: ({ sessionId }: { sessionId: number }) => <div data-testid="mock-terminal-pane">pty:{sessionId}</div>,
}));
vi.mock('$lib/components/workspace/ChatMergeButton', () => ({ default: () => null }));
vi.mock('$lib/components/workspace/ChatWorkspaceRow', () => ({ default: () => null }));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  busyChatsInFolder: () => [],
}));
vi.mock('$lib/services/structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const record: StructuredSessionRecord = {
    id: 'rec-freebuff',
    provider: 'codex',
    handoffFrom: null,
    handoffTo: [],
    nativeSessionId: null,
    preset: 'freebuff',
    accountId: null,
    cwd: 'C:/tmp/chat',
    projectId: null,
    origin: 'chat',
    view: 'terminal',
    lifecycle: 'ready',
    model: null,
    effort: null,
    access: 'ask',
    turnId: null,
    lastSeq: 0,
    title: 'Freebuff',
    titlePending: false,
    createdAt: 1,
    updatedAt: 1,
    open: true,
    standalone: true,
    hidden: false,
    pinned: false,
  } as StructuredSessionRecord;
  return { structuredSessions: writable({ 'rec-freebuff': record }) };
});
vi.mock('$lib/services/structured-chat/terminal-threads', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    canSwitchTerminalThreadToChat: () => false,
    launchTerminalThread: mocks.launchTerminalThread,
    stopTerminalThread: mocks.stopTerminalThread,
    switchTerminalThreadToChat: mocks.switchTerminalThreadToChat,
    terminalThreadSessions: writable({ 'rec-freebuff': 7 }),
    terminalThreadStarting: writable({}),
  };
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TerminalThreadHost header actions', () => {
  it('wires Restart and Close buttons cleanly for a visible terminal thread', () => {
    const view = render(<TerminalThreadHost activeRecordId="rec-freebuff" />);
    expect(view.getByText('Freebuff')).toBeTruthy();
    expect(view.getByText('No Project')).toBeTruthy();
    expect(view.getByTestId('mock-terminal-pane').textContent).toBe('pty:7');

    fireEvent.click(view.getByLabelText('Restart Freebuff'));
    expect(mocks.launchTerminalThread).toHaveBeenCalledWith('rec-freebuff', { restart: true });

    fireEvent.click(view.getByLabelText('Close thread'));
    expect(mocks.dismissStandaloneChat).toHaveBeenCalledTimes(1);
  });

  it('displays "New thread" instead of the agent name when a terminal thread is untitled', () => {
    structuredSessions.update((all) => ({
      ...all,
      'rec-freebuff': { ...all['rec-freebuff'], title: null, titleAuto: true },
    }));
    const view = render(<TerminalThreadHost activeRecordId="rec-freebuff" />);
    expect(view.getByText('New thread')).toBeTruthy();
    expect(view.queryByText('Freebuff')).toBeNull();
  });
});
