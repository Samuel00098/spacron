import { describe, expect, it } from 'vitest';
import { chatTurns, claimLandedSends, turnElapsed, type TurnRow } from './chat-turns';

const row = (id: string, kind: TurnRow['kind'], time: number | null = null, extra: Partial<TurnRow> = {}): TurnRow => ({ id, kind, time, ...extra });

describe('chatTurns', () => {
  it('puts everything but the last reply behind the header', () => {
    const [turn] = chatTurns([
      row('u', 'user', 1000), row('a1', 'assistant', 2000), row('t', 'activity', 3000, { lastTime: 9000 }), row('n', 'other'), row('a2', 'assistant', 8000),
    ]);
    expect(turn.steps).toEqual([1, 2]);
    expect(turnElapsed(turn.startedAt, turn.endedAt)).toBe(8000);
  });

  it('folds status lines before the answer, not after it', () => {
    expect(chatTurns([row('u', 'user'), row('n1', 'notice'), row('a', 'assistant'), row('n2', 'notice')])[0].steps).toEqual([1]);
  });

  it('folds nothing without an answer, and keeps rows marked keep', () => {
    expect(chatTurns([row('u', 'user'), row('t', 'activity')])[0].steps).toEqual([]);
    expect(chatTurns([row('u', 'user'), row('v', 'assistant', null, { keep: true }), row('a', 'assistant')])[0].steps).toEqual([]);
  });

  it('separates turns and ignores rows before the first message', () => {
    const turns = chatTurns([row('x', 'activity'), row('u1', 'user'), row('a1', 'assistant'), row('u2', 'user')]);
    expect(turns.map((t) => [t.id, t.start])).toEqual([['u1', 1], ['u2', 3]]);
    expect(turnElapsed(turns[1].startedAt, turns[1].endedAt)).toBeNull();
  });
});

describe('claimLandedSends', () => {
  it('ties a landed message to its send once, in order', () => {
    const claimed = new Map<string, number>();
    const sends = [{ id: 1, key: 'hi', usersBefore: 1 }, { id: 2, key: 'hi', usersBefore: 1 }];
    claimLandedSends(claimed, sends, [sends[1]], [{ id: 'old', key: 'hi' }, { id: 'new', key: 'hi' }]);
    claimLandedSends(claimed, sends, [sends[1]], [{ id: 'old', key: 'hi' }, { id: 'new', key: 'hi' }]);
    expect([...claimed]).toEqual([['new', 1]]);
    claimLandedSends(claimed, sends, [], [{ id: 'old', key: 'hi' }, { id: 'new', key: 'hi' }, { id: 'new2', key: 'hi' }]);
    expect(claimed.get('new2')).toBe(2);
  });
});
