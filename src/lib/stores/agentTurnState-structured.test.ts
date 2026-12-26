import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  agentTurnStates,
  noteAgentPrompted,
  noteStructuredQuestionSkipped,
  syncStructuredTurn,
  type StructuredTurnSnapshot,
} from './agentTurnState';

const chat = (status: string, extra: Partial<StructuredTurnSnapshot> = {}): StructuredTurnSnapshot => ({
  status,
  approvals: [],
  stoppedTurn: null,
  items: [{ kind: 'user', text: 'Fix the build' }],
  ...extra,
});
const phase = () => get(agentTurnStates)[1]?.phase;

describe('structured chat turn state', () => {
  beforeEach(() => agentTurnStates.set({}));

  it('clears a working flag left by the terminal when the chat is first read', () => {
    noteAgentPrompted(1, 'sign in');
    syncStructuredTurn(1, chat('ready'), null);
    expect(phase()).toBe('idle');
  });

  it('follows a turn from working through an approval to finished', () => {
    syncStructuredTurn(1, chat('working'), null);
    expect(phase()).toBe('working');
    expect(get(agentTurnStates)[1].task).toBe('Fix the build');
    syncStructuredTurn(1, chat('working', { approvals: [{}] }), chat('working'));
    expect(phase()).toBe('blocked');
    syncStructuredTurn(1, chat('ready'), chat('working'));
    expect(phase()).toBe('finished');
    // A later model or settings change is not a new turn.
    syncStructuredTurn(1, chat('ready'), chat('ready'));
    expect(phase()).toBe('finished');
  });

  it('keeps turn start timestamp stable across working and blocked transitions', () => {
    let clock = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      syncStructuredTurn(1, chat('working'), null);
      expect(get(agentTurnStates)[1]).toMatchObject({ phase: 'working', since: 10_000 });
      clock = 25_000;
      syncStructuredTurn(1, chat('working', { approvals: [{}] }), chat('working'));
      expect(get(agentTurnStates)[1]).toMatchObject({ phase: 'blocked', since: 10_000 });
      clock = 40_000;
      syncStructuredTurn(1, chat('working', { approvals: [] }), chat('working', { approvals: [{}] }));
      expect(get(agentTurnStates)[1]).toMatchObject({ phase: 'working', since: 10_000 });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('waits on the user when the turn ended on a question, until it is skipped', () => {
    syncStructuredTurn(1, chat('ready'), chat('working'), 'needs_input');
    expect(phase()).toBe('blocked');
    syncStructuredTurn(1, chat('ready'), chat('ready'));
    expect(phase()).toBe('blocked');
    noteStructuredQuestionSkipped(1);
    expect(phase()).toBe('idle');
    syncStructuredTurn(1, chat('ready'), chat('working'), 'failed');
    expect(phase()).toBe('failed');
  });

  it('tells an error and an interrupt apart from a finish', () => {
    syncStructuredTurn(1, chat('ready', { stoppedTurn: { reason: 'error' } }), chat('working'));
    expect(phase()).toBe('failed');
    syncStructuredTurn(1, chat('ready', { stoppedTurn: { reason: 'interrupted' } }), chat('working'));
    expect(phase()).toBe('idle');
  });
});
