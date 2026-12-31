// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import { writable } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => ({
  continueInChat: vi.fn(async () => true),
  continueInTerminal: vi.fn(async () => true),
  setTerminalChatView: vi.fn(),
  setActiveSession: vi.fn(),
  structuredChat: null as string | null,
  chatViewOn: false,
}));

vi.mock('$lib/stores/workspace', () => ({
  projects: writable(new Map([
    ['proj-1', { id: 'proj-1', name: 'spacron', root_path: 'C:/repo/spacron' }],
  ])),
}));

vi.mock('$lib/stores/terminal', () => ({
  allProjectSessions: writable([
    { id: 10, projectId: 'proj-1', cwd: 'C:/repo/spacron', agentPreset: 'codex', isRunning: true, isExecuting: false, title: 'Codex' },
  ]),
  getAgentDisplayName: (preset?: string | null) => (preset === 'codex' ? 'Codex' : preset ?? null),
  setActiveSession: mocks.setActiveSession,
}));

vi.mock('$lib/stores/chatViewSettings', () => ({
  chatShowWorkspace: writable(true),
}));

vi.mock('$lib/services/terminal-chat', () => ({
  canShowTerminalChat: () => true,
  setTerminalChatView: mocks.setTerminalChatView,
  useTerminalChatView: () => mocks.chatViewOn,
}));

vi.mock('$lib/services/structured-chat/switch', () => ({
  canContinueInChat: () => true,
  continueInChat: mocks.continueInChat,
  continueInTerminal: mocks.continueInTerminal,
}));

vi.mock('$lib/services/structured-chat/panes', () => ({
  useStructuredChatPane: () => mocks.structuredChat,
}));

vi.mock('$lib/services/structured-chat/session-store', () => ({
  useStructuredSessionRecord: () => ({ id: 'rec-1', title: 'Repository overview', cwd: 'C:/repo/spacron' }),
}));

vi.mock('$lib/components/shared/AgentQuickAdd', () => ({
  default: () => <button type="button" data-testid="quick-add">+</button>,
}));

vi.mock('$lib/components/workspace/ChatMergeButton', () => ({
  default: () => <button type="button" data-testid="merge-btn">Merge</button>,
}));

vi.mock('$lib/components/workspace/ChatWorkspaceRow', () => ({
  default: ({ cwd }: { cwd: string }) => <div data-testid="workspace-row">{cwd}</div>,
}));

vi.mock('$lib/components/workspace/ThreadPlace', () => ({
  default: ({ name }: { name: string }) => <span data-testid="thread-place">{name}</span>,
}));

vi.mock('$lib/components/workspace/ThreadTitle', () => ({
  default: ({ title }: { title: string }) => <span data-testid="thread-title">{title}</span>,
}));

import { AgentRoomFooter, AgentRoomHeader } from './AgentRoomChrome';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.structuredChat = null;
  mocks.chatViewOn = false;
});

describe('AgentRoomChrome', () => {
  const session = {
    id: 10,
    projectId: 'proj-1',
    cwd: 'C:/repo/spacron',
    agentPreset: 'codex',
    isRunning: true,
    isExecuting: false,
    title: 'Codex',
  } as never;

  it('renders the unified terminal header and workspace footer in terminal view', () => {
    render(
      <>
        <AgentRoomHeader
          session={session}
          fallbackTitle="Codex"
          launcherItems={[]}
          isExpanded={false}
          isForcedFullscreen={false}
          onToggleExpand={vi.fn()}
          onClose={vi.fn()}
        />
        <AgentRoomFooter sessionId={10} />
      </>,
    );

    expect(screen.getByTestId('thread-place').textContent).toBe('spacron');
    expect(screen.getByTestId('thread-title').textContent).toBe('Repository overview');
    expect(screen.getByText('Terminal')).toBeTruthy();
    expect(screen.getByText('Chat')).toBeTruthy();
    expect(screen.getByTestId('workspace-row').textContent).toBe('C:/repo/spacron');
    expect(screen.queryByText('Main repo')).toBeNull();
    expect(screen.queryByText(/Agent 1/i)).toBeNull();

    fireEvent.click(screen.getByText('Chat'));
    expect(mocks.continueInChat).toHaveBeenCalledWith(10);
  });

  it('renders the clean chat header without terminal pill or duplicate footer in chat view', () => {
    mocks.structuredChat = 'codex';
    render(
      <>
        <AgentRoomHeader
          session={session}
          fallbackTitle="Codex"
          launcherItems={[]}
          isExpanded={false}
          isForcedFullscreen={false}
          onToggleExpand={vi.fn()}
          onClose={vi.fn()}
        />
        <AgentRoomFooter sessionId={10} />
      </>,
    );

    expect(screen.getByTestId('thread-title').textContent).toBe('Repository overview');
    expect(screen.queryByText('Terminal')).toBeNull();
    expect(screen.queryByTestId('workspace-row')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }));
    expect(mocks.continueInTerminal).toHaveBeenCalledWith(10);
  });
});
