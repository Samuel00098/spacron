// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';

const stores = vi.hoisted(() => {
  function makeStore<T>(initial: T) {
    let val = initial;
    const subs = new Set<(v: T) => void>();
    return {
      subscribe(fn: (v: T) => void) {
        fn(val);
        subs.add(fn);
        return () => { subs.delete(fn); };
      },
      set(next: T) {
        val = next;
        for (const fn of subs) fn(val);
      },
    };
  }
  return {
    arenaOpen: makeStore(false),
    botsOpen: makeStore(false),
    rightSidebarVisible: makeStore(false),
    standaloneChatOpen: makeStore(false),
    chatDiffReview: makeStore<any>(null),
  };
});

vi.mock('$lib/services/bots/bots', () => ({
  arenaOpen: stores.arenaOpen,
  botsOpen: stores.botsOpen,
}));
vi.mock('$lib/stores/layout', () => ({
  closeRightSidebar: vi.fn(),
  openRightSidebar: vi.fn(),
  rightSidebarVisible: stores.rightSidebarVisible,
  toggleSidebar: vi.fn(),
}));
vi.mock('$lib/stores/workspace', () => ({ saveProjectState: vi.fn() }));
vi.mock('$lib/stores/chatNavigation', () => ({ standaloneChatOpen: stores.standaloneChatOpen }));
vi.mock('$lib/stores/chatDiffReview', () => ({ chatDiffReview: stores.chatDiffReview }));
vi.mock('$lib/utils/tauri', () => ({ isTauriRuntime: () => false, restoreWindowToRelativeSize: vi.fn() }));
vi.mock('$lib/react/useAppIcon', () => ({ useAppIcon: () => '' }));
vi.mock('$lib/components/layout/RemoteStatus', () => ({ default: () => null }));
vi.mock('$lib/components/orchestrator/InboxBell', () => ({ default: () => null }));
vi.mock('$lib/components/layout/UpdateCenter', () => ({ default: () => null }));
vi.mock('$lib/components/layout/ComputerAgent', () => ({ default: () => null }));
vi.mock('$lib/components/automations/Automations', () => ({ default: () => null }));

import TitleBar from './TitleBar';

describe('TitleBar right sidebar button', () => {
  beforeEach(() => {
    stores.arenaOpen.set(false);
    stores.botsOpen.set(false);
    stores.standaloneChatOpen.set(false);
    stores.rightSidebarVisible.set(false);
  });

  it('disables the right sidebar toggle while Agent Arena is open', () => {
    render(<TitleBar />);
    const enabledBtn = screen.getByLabelText('Show right sidebar') as HTMLButtonElement;
    expect(enabledBtn.disabled).toBe(false);

    act(() => {
      stores.arenaOpen.set(true);
    });
    const disabledBtn = screen.getByLabelText('Right sidebar unavailable here') as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    expect(disabledBtn.getAttribute('title')).toContain('Agent Arena');
  });
});
