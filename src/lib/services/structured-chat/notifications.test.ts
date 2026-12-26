import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { StructuredEvent } from './event-journal';

const {
  announceVal,
  speakVal,
  activeSessionVal,
  systemAwayState,
  mockPlayNudge,
  mockSpeakText,
  mockShowToast,
  mockShowSystemNotification,
  mockMarkStructuredChatUnread,
  mockSetActiveSession,
} = vi.hoisted(() => {
  return {
    announceVal: { current: true },
    speakVal: { current: true },
    activeSessionVal: { current: 1 as number | null },
    systemAwayState: { value: false },
    mockPlayNudge: vi.fn(),
    mockSpeakText: vi.fn(),
    mockShowToast: vi.fn(),
    mockShowSystemNotification: vi.fn(),
    mockMarkStructuredChatUnread: vi.fn(),
    mockSetActiveSession: vi.fn(),
  };
});

vi.mock('$lib/stores/settings', () => ({
  announceAgentCompletions: {
    subscribe: (fn: (v: boolean) => void) => {
      fn(announceVal.current);
      return () => {};
    },
  },
  speakAgentCompletions: {
    subscribe: (fn: (v: boolean) => void) => {
      fn(speakVal.current);
      return () => {};
    },
  },
}));

vi.mock('$lib/stores/terminal', () => ({
  activeSessionId: {
    subscribe: (fn: (v: number | null) => void) => {
      fn(activeSessionVal.current);
      return () => {};
    },
  },
  getAgentDisplayName: (preset: string) => (preset === 'codex' ? 'Codex' : preset === 'claude' ? 'Claude' : preset),
  setActiveSession: (...args: any[]) => mockSetActiveSession(...args),
}));

vi.mock('$lib/services/reveal-agent-chat', () => ({
  revealAgentChat: (...args: any[]) => mockSetActiveSession(...args),
}));

vi.mock('$lib/services/nudge', () => ({
  playNudge: (...args: any[]) => mockPlayNudge(...args),
}));

vi.mock('$lib/services/read-aloud', () => ({
  speakText: (...args: any[]) => mockSpeakText(...args),
}));

vi.mock('$lib/stores/notification', () => ({
  showToast: (...args: any[]) => mockShowToast(...args),
}));

vi.mock('$lib/stores/zustand/notification', () => ({
  showSystemNotification: (...args: any[]) => mockShowSystemNotification(...args),
  shouldUseSystemNotification: () => systemAwayState.value,
}));

vi.mock('./panes', () => ({
  markStructuredChatUnread: (...args: any[]) => mockMarkStructuredChatUnread(...args),
  structuredChatPreset: (paneId: number) => (paneId === 1 ? 'codex' : 'claude'),
}));

vi.mock('$lib/stores/agentArena', () => ({
  arenaHistory: {
    subscribe(fn: (runs: unknown[]) => void) {
      fn([{ competitors: [{ chatId: 'rec--4' }] }]);
      return () => {};
    },
  },
}));

vi.mock('./session-store', () => ({
  recordForPane: (paneId: number) => ({
    id: `rec-${paneId}`,
    ...(paneId === 10 ? { listChat: true, projectId: 'proj-1' } : {}),
    ...(paneId === 11 ? { standalone: true } : {}),
    ...(paneId < 0 ? { arenaMetrics: { competitorNumber: -paneId } } : {}),
    preset: paneId === 1 ? 'codex' : 'claude',
    provider: paneId === 1 ? 'codex' : 'claude',
  }),
  subscribeStructuredEvents: vi.fn(),
}));

import { projectListChat, selectedStandaloneChatId, standaloneChatOpen } from '$lib/stores/projectListChatOpen';
import {
  handleStructuredNotificationEvent,
  noteStructuredChatReport,
  resetStructuredChatNotificationsForTesting,
} from './notifications';

function makeEvent(type: StructuredEvent['type'], payload: Record<string, unknown>): StructuredEvent {
  return {
    id: 'evt-1',
    sessionId: 'sess-1',
    seq: 1,
    turnId: 'turn-1',
    provider: 'codex',
    type,
    at: Date.now(),
    payload,
  };
}

describe('structured chat notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStructuredChatNotificationsForTesting();
    announceVal.current = true;
    speakVal.current = true;
    activeSessionVal.current = 1;
    systemAwayState.value = false;
    projectListChat.set(null);
    standaloneChatOpen.set(false);
    selectedStandaloneChatId.set(null);
  });

  it('uses the current Arena position when an earlier competitor was removed', () => {
    handleStructuredNotificationEvent(-4, makeEvent('turn.completed', {}));
    expect(mockSpeakText).toHaveBeenCalledWith('Agent Arena. Competitor 1 done.');
  });

  it('keeps Arena voice and notifications anonymous across turn events', () => {
    handleStructuredNotificationEvent(-2, makeEvent('turn.completed', {}));
    handleStructuredNotificationEvent(-1, makeEvent('approval.requested', { title: 'Claude approval' }));
    handleStructuredNotificationEvent(-2, makeEvent('error', { message: 'Claude error' }));
    expect(mockSpeakText.mock.calls).toEqual([
      ['Agent Arena. Competitor 2 done.'],
      ['Agent Arena. Competitor 1 needs your approval.'],
      ['Agent Arena. Competitor 2 could not finish.'],
    ]);
    expect(JSON.stringify(mockShowToast.mock.calls)).not.toMatch(/Claude|Codex/i);
  });

  describe('turn.completed', () => {
    it('plays "done" nudge and speaks text when focused on current pane', () => {
      const event = makeEvent('turn.completed', { turnId: 'turn-1' });

      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledWith('done');
      expect(mockSpeakText).toHaveBeenCalledWith('Codex finished its turn.');
      // Should NOT show toast or unread mark because pane 1 is active and not away
      expect(mockMarkStructuredChatUnread).not.toHaveBeenCalled();
      expect(mockShowToast).not.toHaveBeenCalled();
      expect(mockShowSystemNotification).not.toHaveBeenCalled();
    });

    it('says what the agent reported, once, for the turn it reported on', () => {
      systemAwayState.value = true;
      noteStructuredChatReport(1, 'needs_input', 'Which database?');
      handleStructuredNotificationEvent(1, makeEvent('turn.completed', {}));
      expect(mockPlayNudge).toHaveBeenLastCalledWith('blocked');
      expect(mockShowSystemNotification).toHaveBeenLastCalledWith('Codex needs your input: Which database?', 'warning');

      handleStructuredNotificationEvent(1, makeEvent('turn.completed', {}));
      expect(mockShowSystemNotification).toHaveBeenLastCalledWith('Codex finished its turn', 'success');
      expect(mockShowSystemNotification).toHaveBeenCalledTimes(2);
    });

    it('marks a project list chat unread when a No Project chat is covering it', () => {
      projectListChat.set({ projectId: 'proj-1', recordId: 'rec-10' });
      standaloneChatOpen.set(true);
      selectedStandaloneChatId.set('rec-11');

      handleStructuredNotificationEvent(10, makeEvent('turn.completed', { turnId: 'turn-1' }));

      expect(mockMarkStructuredChatUnread).toHaveBeenCalledWith(10);
    });

    it('marks a No Project chat unread when viewing a project chat instead', () => {
      projectListChat.set({ projectId: 'proj-1', recordId: 'rec-10' });
      standaloneChatOpen.set(false);
      selectedStandaloneChatId.set('rec-11');

      handleStructuredNotificationEvent(11, makeEvent('turn.completed', { turnId: 'turn-1' }));

      expect(mockMarkStructuredChatUnread).toHaveBeenCalledWith(11);
    });

    it('marks unread and shows in-app toast when another pane is active', () => {
      activeSessionVal.current = 2; // user is looking at pane 2
      const event = makeEvent('turn.completed', { turnId: 'turn-1' });

      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledWith('done');
      expect(mockSpeakText).toHaveBeenCalledWith('Codex finished its turn.');
      expect(mockMarkStructuredChatUnread).toHaveBeenCalledWith(1);
      expect(mockShowToast).toHaveBeenCalledWith(
        'Codex finished its turn.',
        'success',
        5000,
        false,
        expect.objectContaining({ label: 'View chat' }),
      );
      expect(mockShowSystemNotification).not.toHaveBeenCalled();
    });

    it('shows desktop OS notification when system is away', () => {
      systemAwayState.value = true;
      const event = makeEvent('turn.completed', { turnId: 'turn-1' });

      handleStructuredNotificationEvent(1, event);

      expect(mockMarkStructuredChatUnread).toHaveBeenCalledWith(1);
      expect(mockShowSystemNotification).toHaveBeenCalledWith('Codex finished its turn', 'success');
      expect(mockShowToast).not.toHaveBeenCalled();
    });

    it('respects settings when audio and speech are disabled', () => {
      announceVal.current = false;
      speakVal.current = false;
      const event = makeEvent('turn.completed', { turnId: 'turn-1' });

      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).not.toHaveBeenCalled();
      expect(mockSpeakText).not.toHaveBeenCalled();
    });
  });

  describe('approval.requested', () => {
    it('plays "blocked" nudge and alerts for permission requests', () => {
      activeSessionVal.current = 2;
      const event = makeEvent('approval.requested', { requestId: 'req-42', title: 'Execute command: git pull' });

      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledWith('blocked');
      expect(mockSpeakText).toHaveBeenCalledWith('Codex needs your approval.');
      expect(mockMarkStructuredChatUnread).toHaveBeenCalledWith(1);
      expect(mockShowToast).toHaveBeenCalledWith(
        'Codex needs your approval: Execute command: git pull',
        'warning',
        7000,
        false,
        expect.objectContaining({ label: 'Review' }),
        { hint: 'Open the chat to allow or decline it.' },
      );
    });

    it('alerts again when another chat, or a later turn, reuses a request id', () => {
      const event = makeEvent('approval.requested', { requestId: 0, title: 'Which one?' });

      handleStructuredNotificationEvent(1, event);
      handleStructuredNotificationEvent(2, event);
      handleStructuredNotificationEvent(1, makeEvent('turn.started', {}));
      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledTimes(3);
    });

    it('deduplicates repeat approval events with the same requestId', () => {
      const event = makeEvent('approval.requested', { requestId: 'req-dup', title: 'File edit' });

      handleStructuredNotificationEvent(1, event);
      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledTimes(1);
      expect(mockSpeakText).toHaveBeenCalledTimes(1);
    });
  });

  describe('turn.interrupted and error', () => {
    it('plays "failed" nudge and speaks text on failure', () => {
      const event = makeEvent('turn.interrupted', { message: 'Agent cancelled' });

      handleStructuredNotificationEvent(1, event);

      expect(mockPlayNudge).toHaveBeenCalledWith('failed');
      expect(mockSpeakText).toHaveBeenCalledWith('Codex could not finish.');
    });

    it('debounces rapid consecutive error events', () => {
      const event1 = makeEvent('turn.interrupted', { message: 'Interrupted' });
      const event2 = makeEvent('error', { message: 'Process exited' });

      handleStructuredNotificationEvent(1, event1);
      handleStructuredNotificationEvent(1, event2);

      // Only one alert should fire within 800ms
      expect(mockPlayNudge).toHaveBeenCalledTimes(1);
      expect(mockSpeakText).toHaveBeenCalledTimes(1);
    });
  });
});
