// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import ProjectListChatRows from './ProjectListChatRows';
import { archiveStructuredRecord, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';

vi.mock('$lib/stores/chatNavigation', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    closeProjectListChat: vi.fn(),
    projectListChat: writable(null),
    selectedStandaloneChatId: writable(null),
    showStandaloneStructuredChat: vi.fn(),
    standaloneChatOpen: writable(false),
    startStandaloneStructuredChat: vi.fn(),
  };
});

vi.mock('./MoveChatPicker', () => ({ default: () => null }));
vi.mock('$lib/stores/defaultChat', () => ({ openNextProjectChat: vi.fn(async () => {}) }));
vi.mock('$lib/stores/terminal', () => ({ getAgentDisplayName: (preset: string | null) => (preset === 'codex' ? 'Codex' : preset) }));
vi.mock('$lib/services/structured-chat/panes', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    commandForStructuredAgent: (provider: string) => provider,
    clearStructuredChatUnread: vi.fn(),
    structuredChatUnread: writable({}),
  };
});
vi.mock('$lib/services/structured-chat/session-store', () => ({
  archiveStructuredRecord: vi.fn(),
  findPaneForRecord: vi.fn(() => null),
  listStandaloneStructuredRecords: vi.fn(() => []),
  updateStandaloneStructuredRecord: vi.fn(),
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  listChatRowStatus: vi.fn(() => null),
  removeStandaloneStructuredChat: vi.fn(),
}));
vi.mock('$lib/services/structured-chat/usage-continue', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { usageContinueAt: writable({}) };
});
vi.mock('$lib/stores/agentTurnState', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { agentTurnStates: writable({}) };
});
vi.mock('$lib/services/bots/bots', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { arenaOpen: writable(false), botsOpen: writable(false) };
});

function makeSettledRecord(): StructuredSessionRecord {
  const now = Date.now();
  return {
    id: 'rec-settled-1',
    provider: 'codex',
    handoffFrom: null,
    handoffTo: [],
    nativeSessionId: null,
    preset: 'codex',
    accountId: null,
    cwd: '/work/freedom',
    projectId: 'proj-freedom',
    origin: 'chat',
    view: 'chat',
    lifecycle: 'ready',
    model: 'gpt-5.4',
    effort: null,
    access: 'auto',
    turnId: null,
    lastSeq: 2,
    title: 'Qwen 4 PC Compatibility',
    titlePending: false,
    createdAt: now - 3 * 24 * 60 * 60 * 1000,
    updatedAt: now - 2 * 24 * 60 * 60 * 1000,
    settledAt: now - 2 * 24 * 60 * 60 * 1000,
    open: false,
    standalone: false,
    hidden: false,
    pinned: false,
  } as StructuredSessionRecord;
}

it('archives a No Project thread from its row', () => {
  const record = { ...makeSettledRecord(), standalone: true, projectId: null, settledAt: undefined };
  const view = render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  fireEvent.click(view.getByTitle('Archive chat'));
  expect(archiveStructuredRecord).toHaveBeenCalledWith(record.id, true);
  view.unmount();
});

it('offers project actions and paints the current agent last', () => {
  const record = { ...makeSettledRecord(), listChat: true, settledAt: undefined, previousAgentCommands: ['claude', 'opencode'] };
  const hideChat = vi.fn();
  const view = render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={hideChat} worktreeByRecordId={{}} />);
  expect(view.getByTitle('Move to a project')).toBeTruthy();
  expect(view.getByTitle('Archive chat')).toBeTruthy();
  expect(Array.from(view.container.querySelectorAll('.chat-card-agent-layer'), el => el.getAttribute('data-agent')))
    .toEqual(['opencode', 'claude', 'codex']);
  fireEvent.click(view.getByTitle('Hide chat'));
  expect(hideChat).toHaveBeenCalledWith(record.id);
  view.unmount();
});

describe('ProjectListChatRows settled hover preview card', () => {
  it('shows a side preview card with chat metadata on hover and hides on mouse leave', () => {
    const record = makeSettledRecord();
    render(
      <ProjectListChatRows
        searching={false}
        records={[record]}
        labels={{ [record.id]: 'Freedom' }}
        projectIcons={{ 'proj-freedom': null }}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{ [record.id]: 'master' }}
      />,
    );

    const settledToggle = document.querySelector<HTMLButtonElement>('.earlier-chats-toggle');
    expect(settledToggle).not.toBeNull();
    fireEvent.click(settledToggle!);

    const slimRow = document.querySelector<HTMLElement>('.chat-slim-row');
    expect(slimRow).not.toBeNull();
    expect(document.querySelector('.chat-slim-hover-card')).toBeNull();

    fireEvent.mouseEnter(slimRow!);
    const card = document.querySelector<HTMLElement>('.chat-slim-hover-card');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Qwen 4 PC Compatibility');
    expect(card?.textContent).toContain('Freedom');
    expect(card?.textContent).toContain('Codex · gpt-5.4');
    expect(card?.textContent).toContain('master');
    expect(card?.textContent).toContain('Auto');
    expect(card?.textContent).toContain('Updated');

    fireEvent.mouseLeave(slimRow!);
    expect(document.querySelector('.chat-slim-hover-card')).toBeNull();
  });
});
