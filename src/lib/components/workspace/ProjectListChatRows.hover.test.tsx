// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import ProjectListChatRows from './ProjectListChatRows';
import { prefetchStandaloneChat } from '$lib/services/structured-chat/standalone-structured';
import { archiveStructuredRecord, renameStructuredRecord, updateStandaloneStructuredRecord, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { chatFindRequest } from '$lib/stores/projectListChatOpen';
import { get } from '$lib/stores/storeCompat';
import { chatAutoSettleEnabled, chatAutoSettleMs, settledPageSize, DEFAULT_CHAT_AUTO_SETTLE_MS } from '$lib/stores/chatViewSettings';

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

const workspace = vi.hoisted(() => ({ unmerged: vi.fn(), merge: vi.fn() }));
vi.mock('./chatWorkspace', () => ({
  unmergedChatWorktree: workspace.unmerged,
  mergeChatWorktree: workspace.merge,
  useChatWorkspace: () => ({ inWorktree: true, branch: 'spacron/fix-login' }),
}));
vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { projects: writable(new Map([['proj-freedom', { id: 'proj-freedom', root_path: '/work/freedom' }]])) };
});
vi.mock('./MoveChatPicker', () => ({ default: () => <button type="button" role="menuitem">Freedom project</button> }));
vi.mock('$lib/stores/defaultChat', () => ({ openNextProjectChat: vi.fn(async () => {}) }));
vi.mock('$lib/stores/terminal', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const names: Record<string, string> = {
    codex: 'Codex',
    agy: 'Antigravity',
    opencode: 'OpenCode',
    copilot: 'GitHub Copilot',
    claude: 'Claude Code',
  };
  return {
    allProjectSessions: writable([]),
    getAgentDisplayName: (preset: string | null) => (preset ? (names[preset] ?? preset) : null),
  };
});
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
  dismissAwaitingAnswer: vi.fn(),
  findPaneForRecord: vi.fn(() => null),
  listStandaloneStructuredRecords: vi.fn(() => []),
  recordItemsSnapshot: vi.fn(() => []),
  renameStructuredRecord: vi.fn(),
  updateStandaloneStructuredRecord: vi.fn(),
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  busyChatsInFolder: vi.fn(() => []),
  listChatRowStatus: vi.fn(() => null),
  prefetchStandaloneChat: vi.fn(),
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

beforeEach(() => {
  cleanup();
  chatAutoSettleEnabled.set(true);
  chatAutoSettleMs.set(DEFAULT_CHAT_AUTO_SETTLE_MS);
});

/** Right-clicks a row and gives back its full list of options. */
function openMenu(row = '.chat-card-row') {
  fireEvent.contextMenu(document.querySelector(row)!);
  const menu = document.querySelector<HTMLElement>('.chat-row-menu')!;
  const items = within(menu).getAllByRole('menuitem');
  return { labels: items.map((item) => item.textContent), pick: (name: string) => fireEvent.click(within(menu).getByRole('menuitem', { name })) };
}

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

it('pages settled chats at the chosen size and searches beyond the visible pages', () => {
  const records = Array.from({ length: 55 }, (_, i) => ({
    ...makeSettledRecord(), id: 'chat-' + i, title: 'History ' + i, listChat: true,
  }));
  const rows = (searching: boolean) => <ProjectListChatRows searching={searching} records={records} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />;
  settledPageSize.set(25);
  try {
    const view = render(rows(false));
    fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
    expect(document.querySelectorAll('.chat-slim-row')).toHaveLength(25);
    fireEvent.click(view.getByText('Show more (30)'));
    expect(document.querySelectorAll('.chat-slim-row')).toHaveLength(50);
    view.rerender(rows(true));
    expect(view.getByText('History 54')).toBeTruthy();
  } finally {
    settledPageSize.set(10);
  }
});

it.each([true, false])('keeps an opened idle chat settled until restored (standalone %s)', async (standalone) => {
  const nav = await import('$lib/stores/chatNavigation');
  const record = { ...makeSettledRecord(), standalone, listChat: true, settledAt: undefined };
  chatAutoSettleMs.set(30 * 60_000);
  const openProject = vi.fn();
  const rows = (entry: StructuredSessionRecord) => <ProjectListChatRows searching={false}
    records={[entry]} labels={{}} projectIcons={{}} onOpenProject={openProject}
    hideChat={vi.fn()} worktreeByRecordId={{}} />;
  const view = render(rows(record));
  try {
    fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
    fireEvent.click(document.querySelector('.chat-slim-select')!);
    const patch = vi.mocked(updateStandaloneStructuredRecord).mock.calls.at(-1)![1];
    expect(patch.settledAt).toEqual(expect.any(Number));
    if (standalone) expect(nav.showStandaloneStructuredChat).toHaveBeenCalledWith(record.id);
    else expect(openProject).toHaveBeenCalledWith(record.projectId, record.id);
    act(() => {
      nav.standaloneChatOpen.set(standalone);
      nav.selectedStandaloneChatId.set(record.id);
      nav.projectListChat.set({ projectId: record.projectId!, recordId: record.id });
    });
    view.rerender(rows({ ...record, ...patch }));
    expect(document.querySelector('.chat-slim-select[aria-current="true"]')).not.toBeNull();
    fireEvent.click(view.getByTitle('Return to active'));
    expect(updateStandaloneStructuredRecord).toHaveBeenLastCalledWith(record.id, { settledAt: null, snoozedUntil: null });
    view.rerender(rows({ ...record, updatedAt: Date.now(), settledAt: null }));
    expect(document.querySelector('.chat-card-row')).not.toBeNull();
  } finally {
    view.unmount();
    nav.standaloneChatOpen.set(false);
    nav.selectedStandaloneChatId.set(null);
    nav.projectListChat.set(null);
  }
});

it('drags a settled thread like any other, and leaves it settled', () => {
  const record = { ...makeSettledRecord(), listChat: true };
  vi.mocked(updateStandaloneStructuredRecord).mockClear();
  render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
  const button = document.querySelector<HTMLElement>('.chat-slim-row .chat-slim-select')!;
  const setData = vi.fn();
  fireEvent.dragStart(button, { dataTransfer: { setData } });
  expect(button.draggable).toBe(true);
  expect(setData).toHaveBeenCalledWith('text/plain', 'spacron-thread://rec-settled-1');
  expect(updateStandaloneStructuredRecord).not.toHaveBeenCalled();
});

it('opens a search result at its matching text, and a match on the name as usual', () => {
  const record = { ...makeSettledRecord(), listChat: true };
  const onOpenProject = vi.fn();
  const rows = (snippet: string | null) => <ProjectListChatRows searching searchText="login" snippets={{ [record.id]: snippet }} records={[record]}
    labels={{}} projectIcons={{}} onOpenProject={onOpenProject} hideChat={vi.fn()} worktreeByRecordId={{}} />;
  const view = render(rows('…fix the login page…'));
  expect(view.getByText('…fix the login page…')).toBeTruthy();
  fireEvent.click(document.querySelector('.chat-card-select')!);
  expect(onOpenProject).toHaveBeenCalledWith('proj-freedom', record.id);
  expect(get(chatFindRequest)).toEqual({ recordId: record.id, query: 'login' });
  view.rerender(rows(null));
  fireEvent.click(document.querySelector('.chat-card-select')!);
  expect(get(chatFindRequest)).toBeNull();
});

it('archives a No Project thread from its row', () => {
  const record = { ...makeSettledRecord(), standalone: true, projectId: null, settledAt: undefined };
  const view = render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  openMenu().pick('Archive');
  expect(archiveStructuredRecord).toHaveBeenCalledWith(record.id, true);
  view.unmount();
});

it('offers project actions and paints the current agent last', () => {
  const record = { ...makeSettledRecord(), listChat: true, settledAt: undefined, previousAgentCommands: ['claude', 'opencode'] };
  const hideChat = vi.fn();
  const view = render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={hideChat} worktreeByRecordId={{}} />);
  // Only the everyday ones sit on the row; the rest wait behind a right-click.
  expect(Array.from(view.container.querySelectorAll('.chat-card-row button[title]'), (el) => el.getAttribute('title')))
    .toEqual(expect.arrayContaining(['Pin chat', 'Snooze chat', 'Mark settled']));
  for (const title of ['Rename chat', 'Archive chat', 'Hide chat', 'Move to a project']) expect(view.queryByTitle(title)).toBeNull();
  expect(Array.from(view.container.querySelectorAll('.chat-card-agent-layer'), el => el.getAttribute('data-agent')))
    .toEqual(['opencode', 'claude', 'codex']);
  const menu = openMenu();
  expect(menu.labels).toEqual(['Rename', 'Pin', 'Snooze…', 'Mark settled', 'Move to a project', 'Hide', 'Archive', 'Delete…']);
  menu.pick('Hide');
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
        worktreeByRecordId={{}}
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
    expect(card?.textContent).toContain('gpt-5.4');
    expect(card?.textContent).not.toContain('Codex');
    expect(card?.textContent).toContain('Worktree');
    expect(card?.textContent).toContain('spacron/fix-login');
    expect(card?.textContent).toContain('Auto');
    expect(card?.textContent).toContain('Updated');

    fireEvent.mouseLeave(slimRow!);
    expect(document.querySelector('.chat-slim-hover-card')).toBeNull();
  });
});

it('gives a settled chat the same full list on right-click', () => {
  const record = { ...makeSettledRecord(), model: 'a-very-long-model-name-that-used-to-be-cut-off' };
  render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
  fireEvent.mouseEnter(document.querySelector('.chat-slim-row')!);
  expect(Array.from(document.querySelectorAll('.chat-slim-hover-row'), (el) => el.textContent)).toContain(record.model);
  const { labels } = openMenu('.chat-slim-row');
  expect(document.querySelector('.chat-slim-hover-card')).toBeNull();
  expect(labels).toEqual(expect.arrayContaining(['Rename', 'Return to active', 'Archive', 'Delete…']));
});

describe('renaming a chat', () => {
  const field = () => document.querySelector<HTMLInputElement>('.thread-title-input');
  const open = (settledAt?: number) => {
    vi.mocked(renameStructuredRecord).mockClear();
    const view = render(<ProjectListChatRows searching={false} records={[{ ...makeSettledRecord(), listChat: true, settledAt }]}
      labels={{}} projectIcons={{}} onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
    if (settledAt) fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
    return view;
  };

  it('saves the new title once on Enter', () => {
    open();
    openMenu().pick('Rename');
    // The card stays as it was; only its title turns into a box.
    expect(field()!.closest('.chat-card-row')?.querySelector('.chat-card-machine')).not.toBeNull();
    fireEvent.change(field()!, { target: { value: ' Sidebar ' } });
    fireEvent.keyDown(field()!, { key: 'Enter' });
    expect(vi.mocked(renameStructuredRecord).mock.calls).toEqual([['rec-settled-1', 'Sidebar']]);
    expect(field()).toBeNull();
  });

  it('opens on a double click, and Escape or an empty title keeps the old one', () => {
    open(1);
    fireEvent.doubleClick(document.querySelector('.chat-slim-select')!);
    fireEvent.change(field()!, { target: { value: 'Nope' } });
    fireEvent.keyDown(field()!, { key: 'Escape' });
    fireEvent.keyDown(document.querySelector('.chat-slim-select')!, { key: 'F2' });
    fireEvent.change(field()!, { target: { value: '  ' } });
    fireEvent.blur(field()!);
    expect(field()).toBeNull();
    expect(renameStructuredRecord).not.toHaveBeenCalled();
  });
});

describe('settling a chat', () => {
  const tree = { projectId: 'proj-freedom', cwd: '/work/freedom/wt', branch: 'fix', target: 'main' };
  const settled = () => vi.mocked(updateStandaloneStructuredRecord).mock.calls.filter(([, patch]) => patch.settledAt);
  const clickSettle = () => {
    const view = render(<ProjectListChatRows searching={false} records={[{ ...makeSettledRecord(), listChat: true, settledAt: undefined }]}
      labels={{}} projectIcons={{}} onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
    fireEvent.click(view.getByTitle('Mark settled'));
    return view;
  };
  beforeEach(() => { vi.mocked(updateStandaloneStructuredRecord).mockClear(); workspace.merge.mockReset(); });

  it('settles at once when there is nothing to merge', async () => {
    workspace.unmerged.mockResolvedValue(null);
    clickSettle();
    await waitFor(() => expect(settled()).toHaveLength(1));
    expect(workspace.merge).not.toHaveBeenCalled();
  });

  it('asks first, then merges and settles', async () => {
    workspace.unmerged.mockResolvedValue(tree);
    workspace.merge.mockResolvedValue(true);
    const button = await clickSettle().findByText('Merge and settle');
    expect(settled()).toHaveLength(0);
    fireEvent.click(button);
    await waitFor(() => expect(settled()).toHaveLength(1));
    expect(workspace.merge).toHaveBeenCalledWith(tree);
  });

  it('can settle without merging', async () => {
    workspace.unmerged.mockResolvedValue(tree);
    fireEvent.click(await clickSettle().findByText('Just settle'));
    expect(settled()).toHaveLength(1);
    expect(workspace.merge).not.toHaveBeenCalled();
  });

  it('keeps the chat active when the merge fails', async () => {
    workspace.unmerged.mockResolvedValue(tree);
    workspace.merge.mockResolvedValue(false);
    const view = clickSettle();
    fireEvent.click(await view.findByText('Merge and settle'));
    await waitFor(() => expect(view.queryByText('Merge and settle')).toBeNull());
    expect(settled()).toHaveLength(0);
  });
});

describe('hovering an active chat', () => {
  const card = () => document.querySelector('.chat-slim-hover-card');
  const show = () => {
    const view = render(<ProjectListChatRows searching={false} records={[{ ...makeSettledRecord(), listChat: true, settledAt: undefined }]}
      labels={{}} projectIcons={{}} onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
    const row = document.querySelector('.chat-card-row')!;
    fireEvent.mouseEnter(row);
    return { view, row };
  };

  it('shows the same details card and hides it on leave', () => {
    const { row } = show();
    expect(card()?.textContent).toContain('gpt-5.4');
    expect(card()?.textContent).not.toContain('Codex');
    expect(card()?.textContent).toContain('spacron/fix-login');
    fireEvent.mouseLeave(row);
    expect(card()).toBeNull();
  });

  it('stays closed while the list scrolls, then opens for the row the mouse is on', () => {
    vi.useFakeTimers();
    try {
      const { row } = show();
      const list = document.querySelector('.chat-active-list')!;
      fireEvent.scroll(list);
      expect(list.hasAttribute('data-scrolling')).toBe(true);
      expect(card()).toBeNull();
      fireEvent.mouseLeave(row);
      fireEvent.mouseEnter(row);
      expect(card()).toBeNull();
      act(() => { vi.advanceTimersByTime(200); });
      expect(list.hasAttribute('data-scrolling')).toBe(false);
      expect(card()).not.toBeNull();

      fireEvent.scroll(list);
      fireEvent.mouseLeave(row);
      act(() => { vi.advanceTimersByTime(200); });
      expect(card()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gets out of the way of the snooze menu', () => {
    const { view, row } = show();
    fireEvent.click(view.getByTitle('Snooze chat'));
    fireEvent.mouseEnter(row);
    expect(card()).toBeNull();
  });

  it('does not stay behind after settling', async () => {
    workspace.unmerged.mockResolvedValue(null);
    vi.mocked(updateStandaloneStructuredRecord).mockClear();
    const { view, row } = show();
    fireEvent.click(view.getByTitle('Mark settled'));
    fireEvent.mouseEnter(row);
    await waitFor(() => expect(updateStandaloneStructuredRecord).toHaveBeenCalled());
    await waitFor(() => expect(card()).toBeNull());
  });
});

describe('what the right-click menu opens', () => {
  const show = (patch: Partial<StructuredSessionRecord> = {}) => render(
    <ProjectListChatRows searching={false} records={[{ ...makeSettledRecord(), settledAt: undefined, ...patch }]}
      labels={{}} projectIcons={{}} onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);

  it('marks a pinned thread with the pin icon, and only a pinned one', () => {
    expect(show({ pinned: true }).getByRole('img', { name: 'Pinned' }).classList.contains('pin-icon-mark')).toBe(true);
    cleanup();
    expect(show().queryByRole('img', { name: 'Pinned' })).toBeNull();
  });

  it('offers a pinned thread the same menu and buttons', () => {
    const view = show({ pinned: true });
    for (const title of ['Unpin chat', 'Snooze chat', 'Mark settled']) expect(view.getByTitle(title)).toBeTruthy();
    expect(openMenu().labels).toEqual(['Rename', 'Unpin', 'Snooze…', 'Mark settled', 'Move to a project', 'Hide', 'Archive', 'Delete…']);
  });

  it('lists the projects beside the menu, which stays open', () => {
    const view = show();
    openMenu().pick('Move to a project');
    const project = view.getByText('Freedom project');
    expect(project.closest('.chat-row-submenu')).toBeTruthy();
    expect(document.querySelector('.chat-card-row')!.contains(project)).toBe(false);
    fireEvent.keyDown(project, { key: 'Escape' });
    expect(view.queryByText('Freedom project')).toBeNull();
    expect(document.querySelector('.chat-row-menu')).toBeTruthy();
  });

  it('asks before deleting, in a dialog of its own', async () => {
    const { removeStandaloneStructuredChat } = await import('$lib/services/structured-chat/standalone-structured');
    vi.mocked(removeStandaloneStructuredChat).mockReset().mockResolvedValue(undefined as never);
    const view = show();
    openMenu().pick('Delete…');
    expect(document.querySelector('.chat-card-row')!.contains(view.getByRole('alertdialog'))).toBe(false);
    fireEvent.click(view.getByText('Cancel'));
    expect(view.queryByRole('alertdialog')).toBeNull();
    expect(removeStandaloneStructuredChat).not.toHaveBeenCalled();
    openMenu().pick('Delete…');
    fireEvent.click(view.getByText('Delete'));
    expect(removeStandaloneStructuredChat).toHaveBeenCalledWith('rec-settled-1');
  });

  it('starts a new No Project chat only when the deleted one was the last', async () => {
    const { removeStandaloneStructuredChat } = await import('$lib/services/structured-chat/standalone-structured');
    const { listStandaloneStructuredRecords } = await import('$lib/services/structured-chat/session-store');
    const nav = await import('$lib/stores/chatNavigation');
    vi.mocked(removeStandaloneStructuredChat).mockReset().mockResolvedValue(true);
    vi.mocked(nav.startStandaloneStructuredChat).mockClear();
    vi.mocked(nav.showStandaloneStructuredChat).mockClear();
    nav.selectedStandaloneChatId.set('rec-settled-1');
    nav.standaloneChatOpen.set(true);
    const remove = () => {
      const view = show({ standalone: true, listChat: false });
      openMenu().pick('Delete…');
      fireEvent.click(view.getByText('Delete'));
    };
    vi.mocked(listStandaloneStructuredRecords).mockReturnValueOnce([{ id: 'other' } as StructuredSessionRecord]);
    remove();
    await waitFor(() => expect(nav.showStandaloneStructuredChat).toHaveBeenCalledWith('other'));
    expect(nav.startStandaloneStructuredChat).not.toHaveBeenCalled();
    cleanup();
    remove();
    await waitFor(() => expect(nav.startStandaloneStructuredChat).toHaveBeenCalledTimes(1));
    nav.selectedStandaloneChatId.set(null);
    nav.standaloneChatOpen.set(false);
  });

  it('shows the logo of the agent for a model whose maker is unknown', () => {
    show({ provider: 'opencode' as never, preset: 'opencode', model: 'opencode/big-pickle' });
    fireEvent.mouseEnter(document.querySelector('.chat-card-row')!);
    const logo = (el: Element | null | undefined) => el?.querySelector('svg')?.innerHTML;
    const row = [...document.querySelectorAll('.chat-slim-hover-row')].find((el) => el.textContent === 'opencode/big-pickle');
    expect(logo(row)).toBeTruthy();
    expect(logo(row)).toBe(logo(document.querySelector('[data-agent="opencode"]')));
  });

  it('shows the Antigravity agent icon rather than the Gemini icon for Antigravity running a Gemini model', () => {
    show({ provider: 'antigravity', preset: 'agy', model: 'gemini-4-neon', effort: 'medium' });
    fireEvent.mouseEnter(document.querySelector('.chat-card-row')!);
    const row = [...document.querySelectorAll('.chat-slim-hover-row')].find((el) => el.textContent === 'gemini-4-neon · medium');
    const cardAgentImg = document.querySelector<HTMLImageElement>('[data-agent="agy"] img');
    const hoverImg = row?.querySelector<HTMLImageElement>('img');
    expect(hoverImg?.src).toBeTruthy();
    expect(hoverImg?.src).toBe(cardAgentImg?.src);
    expect(row?.querySelector('svg')).toBeNull();
  });

  it('shows Handed off from previous agent in the hover card for both active and settled threads', () => {
    const activeView = show({
      provider: 'antigravity',
      preset: 'agy',
      model: 'gemini-4-neon',
      previousAgentCommands: ['copilot'],
    });
    fireEvent.mouseEnter(document.querySelector('.chat-card-row')!);
    expect(document.querySelector('.chat-slim-hover-card')?.textContent).toContain('Handed off from GitHub Copilot');
    activeView.unmount();

    const settledView = render(
      <ProjectListChatRows
        searching={false}
        records={[{
          ...makeSettledRecord(),
          provider: 'antigravity',
          preset: 'agy',
          model: 'gemini-4-neon',
          previousAgentCommands: ['opencode'],
        }]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    fireEvent.click(document.querySelector('.earlier-chats-toggle')!);
    fireEvent.mouseEnter(document.querySelector('.chat-slim-row')!);
    expect(document.querySelector('.chat-slim-hover-card')?.textContent).toContain('Handed off from OpenCode');
    settledView.unmount();
  });

  it('auto-settles idle threads according to the configured chat auto-settle setting', () => {
    const now = Date.now();
    const idleRecord: StructuredSessionRecord = {
      ...makeSettledRecord(),
      settledAt: undefined,
      updatedAt: now - 45 * 60_000,
    };
    chatAutoSettleEnabled.set(true);
    chatAutoSettleMs.set(30 * 60_000);
    const view = render(
      <ProjectListChatRows
        searching={false}
        records={[idleRecord]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    expect(document.querySelector('.chat-card-row')).toBeNull();
    expect(document.querySelector('.earlier-chats-toggle')).not.toBeNull();

    chatAutoSettleEnabled.set(false);
    view.rerender(
      <ProjectListChatRows
        searching={false}
        records={[idleRecord]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    expect(document.querySelector('.chat-card-row')).not.toBeNull();
    view.unmount();
  });
});

describe('terminal threads in sidebar', () => {
  it('allows deleting a terminal thread even while it shows working', async () => {
    const { listChatRowStatus } = await import('$lib/services/structured-chat/standalone-structured');
    vi.mocked(listChatRowStatus).mockReturnValueOnce({ kind: 'working' });
    const record: StructuredSessionRecord = {
      ...makeSettledRecord(),
      id: 'rec-term-1',
      title: 'Freebuff',
      preset: 'freebuff',
      view: 'terminal',
      standalone: true,
      projectId: null,
      settledAt: undefined,
    };
    const view = render(
      <ProjectListChatRows
        searching={false}
        records={[record]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    openMenu().pick('Delete…');
    const confirmDelete = view.getByText('Delete') as HTMLButtonElement;
    expect(confirmDelete.disabled).toBe(false);
    view.unmount();
  });

  it('does not mark an idle or exited terminal thread as working from isExecuting', async () => {
    const { allProjectSessions } = await import('$lib/stores/terminal');
    const { terminalThreadSessions } = await import('$lib/services/structured-chat/terminal-threads');
    const { listChatRowStatus } = await import('$lib/services/structured-chat/standalone-structured');
    vi.mocked(listChatRowStatus).mockClear();
    allProjectSessions.set([
      { id: 42, projectId: 'standalone:rec-term-idle', title: 'Freebuff', isRunning: true, isExecuting: true, threadHosted: true } as never,
    ]);
    terminalThreadSessions.set({ 'rec-term-idle': 42 });
    const record: StructuredSessionRecord = {
      ...makeSettledRecord(),
      id: 'rec-term-idle',
      title: 'Freebuff',
      preset: 'freebuff',
      view: 'terminal',
      lifecycle: 'working',
      standalone: true,
      projectId: null,
      settledAt: undefined,
    };
    const view = render(
      <ProjectListChatRows
        searching={false}
        records={[record]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    expect(listChatRowStatus).toHaveBeenCalledWith(expect.objectContaining({
      lifecycle: 'ready',
      bound: true,
      phase: null,
    }));
    terminalThreadSessions.set({});
    allProjectSessions.set([]);
    view.unmount();
  });
});

it('keeps two working threads in a stable order even when updatedAt or turn timestamps move', async () => {
  const { findPaneForRecord } = await import('$lib/services/structured-chat/session-store');
  const { listChatRowStatus } = await import('$lib/services/structured-chat/standalone-structured');
  const { agentTurnStates } = await import('$lib/stores/agentTurnState');

  vi.mocked(findPaneForRecord).mockImplementation((id) => (id === 'work-a' ? -101 : id === 'work-b' ? -102 : null));
  vi.mocked(listChatRowStatus).mockImplementation(() => ({ kind: 'working' }));
  agentTurnStates.set({
    [-101]: { phase: 'working', since: 2000 },
    [-102]: { phase: 'working', since: 1000 },
  });

  const now = Date.now();
  const threadA: StructuredSessionRecord = {
    ...makeSettledRecord(),
    id: 'work-a',
    title: 'Thread Alpha',
    settledAt: undefined,
    createdAt: now - 5000,
    updatedAt: now - 1000,
  };
  const threadB: StructuredSessionRecord = {
    ...makeSettledRecord(),
    id: 'work-b',
    title: 'Thread Beta',
    settledAt: undefined,
    createdAt: now - 4000,
    updatedAt: now - 2000,
  };

  try {
    const view = render(
      <ProjectListChatRows
        searching={false}
        records={[threadA, threadB]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    const titles = () => Array.from(view.container.querySelectorAll('.chat-card-title'), (el) => el.textContent);
    expect(titles()).toEqual(['Thread Alpha', 'Thread Beta']);

    // Simulate Thread Beta streaming newer updatedAt and even its turn timestamp bumping while both remain working.
    agentTurnStates.set({
      [-101]: { phase: 'working', since: 2000 },
      [-102]: { phase: 'working', since: 9000 },
    });
    view.rerender(
      <ProjectListChatRows
        searching={false}
        records={[{ ...threadB, updatedAt: now + 5000 }, threadA]}
        labels={{}}
        projectIcons={{}}
        onOpenProject={vi.fn()}
        hideChat={vi.fn()}
        worktreeByRecordId={{}}
      />,
    );
    expect(titles()).toEqual(['Thread Alpha', 'Thread Beta']);
    view.unmount();
  } finally {
    vi.mocked(findPaneForRecord).mockImplementation(() => null);
    vi.mocked(listChatRowStatus).mockImplementation(() => null);
    agentTurnStates.set({});
  }
});

it('shows the computer a chat runs on under its title', () => {
  window.__spacronBridge = { computerName: 'STUDIO-PC' } as never;
  const record = { ...makeSettledRecord(), settledAt: undefined, updatedAt: Date.now(), listChat: true, machine: { id: 'vps', name: 'My VPS' } };
  const view = render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  expect(view.container.querySelector('.chat-card-machine')?.textContent).toBe('My VPS');
  view.rerender(<ProjectListChatRows searching={false} records={[{ ...record, machine: null }]} labels={{}} projectIcons={{}}
    onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
  expect(view.container.querySelector('.chat-card-machine')?.textContent).toBe('STUDIO-PC');
  delete window.__spacronBridge;
});

it('reads a chat ahead when the pointer rests on its row or presses it, not when it passes over', () => {
  vi.useFakeTimers();
  const read = vi.mocked(prefetchStandaloneChat);
  read.mockClear();
  try {
    const record = { ...makeSettledRecord(), settledAt: undefined, updatedAt: Date.now(), listChat: true };
    render(<ProjectListChatRows searching={false} records={[record]} labels={{}} projectIcons={{}}
      onOpenProject={vi.fn()} hideChat={vi.fn()} worktreeByRecordId={{}} />);
    const row = document.querySelector('.chat-card-row')!;
    fireEvent.mouseEnter(row);
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.mouseLeave(row);
    act(() => { vi.advanceTimersByTime(500); });
    expect(read).not.toHaveBeenCalled();
    fireEvent.mouseEnter(row);
    act(() => { vi.advanceTimersByTime(200); });
    expect(read).toHaveBeenCalledExactlyOnceWith(record.id);
    // jsdom has no PointerEvent, so the button only comes through on a mouse event.
    fireEvent(row, new MouseEvent('pointerdown', { button: 0, bubbles: true }));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
