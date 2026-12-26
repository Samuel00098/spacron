// @vitest-environment jsdom
import { fireEvent, render, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import BotsSidebar from './BotsSidebar';

vi.mock('$lib/react/useStore', () => ({ useStore: (value: unknown) => value }));
vi.mock('$lib/stores/remoteWorkspace', () => ({ activeRemoteId: null, remoteTarget: null }));
vi.mock('./BotsPanel', () => ({ BotAvatar: () => null, BotIcon: () => null, NEW_BOT: 'new' }));
vi.mock('$lib/services/bots/groups', () => ({
  botGroups: [{ id: 'g', name: 'Team' }], refreshGroups: async () => {}, openGroup: vi.fn(),
}));
vi.mock('$lib/services/bots/bots', () => ({
  bots: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }], hiddenBotIds: [],
  visibleBots: (list: unknown) => list, botsOpen: true, selectedBotId: null, selectedGroupId: null,
  botHostState: {}, latestRun: () => null, openBots: vi.fn(), setBotHidden: vi.fn(), unhideAllBots: vi.fn(),
}));

it('keeps groups separate and restores pinned bots without duplicating rows', () => {
  const data = new Map<string, string>([['spacron_bots_collapsed', 'false']]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value) });
  try {
    const first = render(<BotsSidebar />);
    expect(within(first.getByRole('group', { name: 'Groups' })).getByText('Team')).toBeTruthy();
    fireEvent.click(first.getByLabelText('Pin Alpha'));
    first.unmount();
    const second = render(<BotsSidebar />);
    expect(second.getAllByText('Alpha')).toHaveLength(1);
    expect(second.getByText('Alpha').closest('.bots-shortcuts')).toBeTruthy();
    expect(second.getByText('Beta').closest('.bots-shortcuts')).toBeNull();
    fireEvent.click(second.getByLabelText('Unpin Alpha'));
    expect(second.queryByText('Pinned')).toBeNull();
    second.unmount();
  } finally { vi.unstubAllGlobals(); }
});
