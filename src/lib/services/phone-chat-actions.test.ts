import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  branches: vi.fn(async () => ({ current: 'main', upstream: 'team/main', remote: ['team/main', 'origin/main'] })),
  update: vi.fn(), rename: vi.fn(() => true), archive: vi.fn(() => true), move: vi.fn(async () => true), items: vi.fn((): { kind: string }[] => []),
  rows: vi.fn(async () => [
    { path: '/app', name: 'app', branch: 'main', is_main: true, missing: false },
    { path: '/app/.spacron/trees/fix', name: 'fix', branch: 'fix-login', is_main: false, missing: false },
  ]),
  merge: vi.fn(), branch: vi.fn(async () => 'fix-login' as string | null), unmerged: vi.fn(async () => ({ branch: 'fix-login' })), busy: vi.fn((): unknown[] => []),
  create: vi.fn(async () => ({ path: '/app/.spacron/worktrees/new' })),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: m.branches }));
vi.mock('$lib/stores/storeCompat', () => ({
  get: (value: unknown) => value,
  writable: (value: unknown) => ({ subscribe: () => () => {}, set: () => {}, update: () => {}, value }),
}));
vi.mock('$lib/stores/chatViewSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/chatViewSettings')>()),
  chatShowWorkspace: true,
  chatSnoozeTimes: { morning: '09:00', evening: '18:00', weekday: 1 },
}));
vi.mock('$lib/stores/chatNavigation', () => ({ projectListChat: null, selectedStandaloneChatId: null, standaloneChatOpen: false }));
vi.mock('$lib/stores/defaultChat', () => ({ openNextProjectChat: vi.fn() }));
vi.mock('$lib/stores/projectWorktrees', () => ({ refreshProjectWorktrees: m.rows }));
vi.mock('$lib/components/workspace/chatWorkspace', () => ({
  isInWorktree: (root: string, cwd: string) => cwd.startsWith(`${root}/.spacron/`), chatWorktreeBranch: m.branch, unmergedChatWorktree: m.unmerged,
}));
vi.mock('$lib/services/orchestrator/worktree-manager', () => ({ mergeTaskWorktree: m.merge }));
vi.mock('$lib/services/project-worktrees', () => ({ worktreeForPath: (rows: { path: string }[], cwd: string) => rows.find((row) => row.path === cwd) }));
vi.mock('$lib/services/thread-worktree', () => ({ createThreadWorktree: m.create }));
vi.mock('$lib/services/structured-chat/session-store', () => ({
  archiveStructuredRecord: m.archive, dismissAwaitingAnswer: vi.fn(), listStandaloneStructuredRecords: () => [], moveEmptyStructuredRecord: m.move,
  recordItemsSnapshot: m.items, updateStandaloneStructuredRecord: m.update, renameStructuredRecord: m.rename,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({ busyChatsInFolder: m.busy, ensureStandaloneRecordStarted: vi.fn() }));

import { mergePhoneChat, phoneChatDetails, setPhoneChatWorkspace, updatePhoneChat } from './phone-chat-actions';

const project = { id: 'p1', root_path: '/app' };
const chat = (cwd = '/app/.spacron/trees/fix') => ({ id: 'c1', projectId: 'p1', listChat: true, cwd, title: 'Fix login' }) as never;

beforeEach(() => { vi.clearAllMocks(); m.items.mockReturnValue([]); m.busy.mockReturnValue([]); });

describe('phone chat actions', () => {
  it('renames a chat, but not to nothing', async () => {
    await updatePhoneChat(chat(), true, 'rename', 'Fix sign-in');
    expect(m.rename).toHaveBeenCalledWith('c1', 'Fix sign-in');
    await expect(updatePhoneChat(chat(), false, 'rename', '  ')).rejects.toThrow('Enter a name');
    expect(m.rename).toHaveBeenCalledTimes(1);
  });

  it('describes a worktree chat and offers folders only before the first message', async () => {
    const fresh = await phoneChatDetails(chat(), project, false);
    expect(fresh).toMatchObject({ project: true, worktree: 'fix', branch: 'fix-login', target: 'main', unmerged: true, show: true });
    expect('options' in fresh && fresh.options?.map((row) => [row.label, row.selected])).toEqual([['main', false], ['fix-login', true]]);
    m.items.mockReturnValue([{ kind: 'user' }]);
    expect(await phoneChatDetails(chat(), project, false)).toMatchObject({ options: [] });
  });

  it('does not report work to merge while the chat, or another in its folder, is busy', async () => {
    expect(await phoneChatDetails(chat(), project, true)).toMatchObject({ unmerged: false });
    m.busy.mockReturnValue([{}]);
    expect(await phoneChatDetails(chat(), project, false)).toMatchObject({ unmerged: false });
  });

  it('only moves an empty chat to a folder git lists for the project', async () => {
    await expect(setPhoneChatWorkspace(chat(), project, { path: 'C:/Windows' })).rejects.toThrow('no longer available');
    expect(m.move).not.toHaveBeenCalled();
    await setPhoneChatWorkspace(chat(), project, { path: '/app' });
    expect(m.move).toHaveBeenLastCalledWith('c1', '/app');
    await setPhoneChatWorkspace(chat('/app'), project, { create: true });
    expect(m.move).toHaveBeenLastCalledWith('c1', '/app/.spacron/worktrees/new');
    m.items.mockReturnValue([{ kind: 'user' }]);
    await expect(setPhoneChatWorkspace(chat(), project, { create: true })).rejects.toThrow('already started');
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it('offers the tracked remote and rejects stale choices before creating a worktree', async () => {
    expect(await phoneChatDetails(chat(), project, false)).toMatchObject({ remoteRef: 'team/main' });
    const params = { create: true, baseRef: 'team/main' };
    await setPhoneChatWorkspace(chat(), project, params);
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ baseRef: 'team/main' }));
    m.branches.mockResolvedValueOnce({ current: 'main', upstream: '', remote: [] });
    await expect(setPhoneChatWorkspace(chat(), project, params)).rejects.toThrow('unavailable');
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it('merges without deleting the worktree and passes on why a merge failed', async () => {
    m.merge.mockResolvedValueOnce({ success: true, mergedInto: 'main' });
    expect(await mergePhoneChat(chat(), project)).toEqual({ merged: true, message: 'Merged fix-login into main.' });
    expect(m.merge.mock.calls[0][2]).toBe(false);
    m.merge.mockResolvedValueOnce({ success: false, message: 'Conflict in a.ts' });
    expect(await mergePhoneChat(chat(), project)).toEqual({ merged: false, message: 'Conflict in a.ts' });
    m.busy.mockReturnValue([{}]);
    await expect(mergePhoneChat(chat(), project)).rejects.toThrow('still working');
    await expect(mergePhoneChat(chat('/app'), project)).rejects.toThrow('already works in the project folder');
  });

  it('files chats like the desktop and refuses to settle or archive a working one', async () => {
    await updatePhoneChat(chat(), false, 'settle', undefined);
    expect(m.update).toHaveBeenLastCalledWith('c1', { settledAt: expect.any(Number), snoozedUntil: null, lastCompletedAt: null });
    await updatePhoneChat(chat(), false, 'snooze', 'tomorrow');
    expect(m.update).toHaveBeenLastCalledWith('c1', { settledAt: null, snoozedUntil: expect.any(Number) });
    await updatePhoneChat(chat(), false, 'archive', undefined);
    expect(m.archive).toHaveBeenCalledWith('c1', true);
    for (const action of ['settle', 'archive']) await expect(updatePhoneChat(chat(), true, action, undefined)).rejects.toThrow('current turn');
    await expect(updatePhoneChat(chat(), false, 'snooze', 'never')).rejects.toThrow('Choose when');
    await expect(updatePhoneChat(chat(), false, 'destroy', undefined)).rejects.toThrow('Unknown');
  });
});
