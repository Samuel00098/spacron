import { beforeEach, describe, expect, it } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  agentTurnStates,
  noteAgentPrompted,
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

  it('tells an error and an interrupt apart from a finish', () => {
    syncStructuredTurn(1, chat('ready', { stoppedTurn: { reason: 'error' } }), chat('working'));
    expect(phase()).toBe('failed');
    syncStructuredTurn(1, chat('ready', { stoppedTurn: { reason: 'interrupted' } }), chat('working'));
    expect(phase()).toBe('idle');
  });
});
