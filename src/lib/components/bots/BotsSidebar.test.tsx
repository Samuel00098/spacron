// @vitest-environment jsdom
import { fireEvent, render, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import BotsSidebar from './BotsSidebar';
import { hiddenBotIds } from '$lib/services/bots/bots';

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

it('opens hidden bots beside the sidebar near the bottom of the window', () => {
  const ids = hiddenBotIds as unknown as string[];
  vi.stubGlobal('localStorage', { getItem: () => 'false', setItem: vi.fn() });
  ids.push('b');
  const view = render(<div className="projects-sidebar-panel"><BotsSidebar /></div>);
  try {
    const trigger = view.getByLabelText('Hidden bots (1)');
    trigger.getBoundingClientRect = () => new DOMRect(260, window.innerHeight - 80, 40, 24);
    view.container.firstElementChild!.getBoundingClientRect = () => new DOMRect(0, 0, 360, window.innerHeight);
    fireEvent.click(trigger);
    const menu = view.getByText('Hidden bots').closest<HTMLElement>('.bots-sidebar-hidden-menu')!;
    expect(menu.style.left).toBe('366px');
    expect(menu.style.bottom).toBe('56px');
  } finally {
    view.unmount();
    ids.pop();
    vi.unstubAllGlobals();
  }
});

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
