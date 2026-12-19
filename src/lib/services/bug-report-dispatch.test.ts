import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalChatItem } from './terminal-chat';

const mocks = vi.hoisted(() => {
  const provider = { get: vi.fn() };
  return {
    send: vi.fn(),
    recordForPane: vi.fn(),
    recordItemsSnapshot: vi.fn((): TerminalChatItem[] => []),
    provider,
    structuredChatProvider: vi.fn(() => provider),
    structuredChatAgentFor: vi.fn(() => 'codex' as const),
  };
});

vi.mock('./shared-agent-send', () => ({ sendToSharedAgentChat: mocks.send }));
vi.mock('./structured-chat/session-store', () => ({
  recordForPane: mocks.recordForPane,
  recordItemsSnapshot: mocks.recordItemsSnapshot,
}));
vi.mock('./structured-chat/registry', () => ({ structuredChatProvider: mocks.structuredChatProvider }));
vi.mock('./structured-chat/panes', () => ({ structuredChatAgentFor: mocks.structuredChatAgentFor }));

import {
  __resetBugReportDispatchForTests,
  dispatchBugReport,
  findReportUserItem,
  type BugReportTarget,
} from './bug-report-dispatch';

const report = 'Bug report from Record Bug\nRoute: http://localhost:3000/checkout\nExpected result: Order summary';
const target: BugReportTarget = {
  command: 'codex',
  providerName: 'Codex',
  projectId: 'proj-1',
  projectName: 'Shop',
  checkout: '/repo/shop-wt',
};

function withUserItem(text = report, extra = ''): TerminalChatItem[] {
  return [
    { id: 'u1', kind: 'user', text: `${text}${extra}` },
    { id: 'a1', kind: 'assistant', text: 'Working on it' },
  ];
}

describe('findReportUserItem', () => {
  it('matches the report turn even when project instructions are appended', () => {
    const items = withUserItem(report, '\n\nProject Instructions & Guidelines:\nUse tabs.');
    expect(findReportUserItem(items, report)).toMatchObject({
      item: { id: 'u1' },
      userTurnIndex: 0,
    });
  });

  it('ignores unrelated user and assistant turns', () => {
    const items: TerminalChatItem[] = [
      { id: 'u1', kind: 'user', text: report },
      { id: 'a1', kind: 'assistant', text: 'Done' },
      { id: 'u2', kind: 'user', text: 'Now fix the footer' },
      { id: 'a2', kind: 'assistant', text: report },
    ];
    expect(findReportUserItem(items, report)).toMatchObject({ item: { id: 'u1' }, userTurnIndex: 0 });
    expect(findReportUserItem(items, 'Different report')).toBeNull();
  });
});

describe('dispatchBugReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetBugReportDispatchForTests();
    mocks.recordForPane.mockReturnValue({
      id: 'rec-1',
      provider: 'codex',
      projectId: 'proj-1',
      cwd: '/repo/shop-wt',
      turnId: 'turn-7',
    });
    mocks.provider.get.mockReturnValue({ status: 'working', items: withUserItem() });
    mocks.send.mockResolvedValue(-52);
  });

  it('sends only the report text through shared chat and preserves pane/turn/project/checkout correlation', async () => {
    const dispatch = await dispatchBugReport('bug:1:tab-1', target, report);

    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({
      command: 'codex',
      projectId: 'proj-1',
      cwd: '/repo/shop-wt',
      text: report,
    });
    expect(dispatch).toMatchObject({
      key: 'bug:1:tab-1',
      paneId: -52,
      recordId: 'rec-1',
      projectId: 'proj-1',
      projectName: 'Shop',
      provider: 'codex',
      providerName: 'Codex',
      checkout: '/repo/shop-wt',
      turnId: 'turn-7',
      userItemId: 'u1',
      userTurnIndex: 0,
    });
  });

  it('prevents double sends for the same recording key', async () => {
    const [first, second] = await Promise.all([
      dispatchBugReport('bug:1:tab-1', target, report),
      dispatchBugReport('bug:1:tab-1', target, report),
    ]);
    const third = await dispatchBugReport('bug:1:tab-1', target, report);

    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(third).toBe(first);
  });

  it('allows an explicit retry after a failed send', async () => {
    mocks.send.mockRejectedValueOnce(new Error('agent failed'));
    await expect(dispatchBugReport('bug:1:tab-1', target, report)).rejects.toThrow('agent failed');
    await expect(dispatchBugReport('bug:1:tab-1', target, report)).resolves.toMatchObject({ paneId: -52 });
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('falls back to the chat record items when live state has not populated yet', async () => {
    mocks.provider.get.mockReturnValue(null);
    mocks.recordItemsSnapshot.mockReturnValue(withUserItem());
    const dispatch = await dispatchBugReport('bug:1:tab-1', target, report);
    expect(mocks.recordItemsSnapshot).toHaveBeenCalledWith('rec-1');
    expect(dispatch.userItemId).toBe('u1');
  });

  it('rejects empty keys or reports without calling the sender', async () => {
    await expect(dispatchBugReport('', target, report)).rejects.toThrow(/no recording/);
    await expect(dispatchBugReport('bug:1:tab-1', target, '   ')).rejects.toThrow(/empty/);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
