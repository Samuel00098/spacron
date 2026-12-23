import { describe, expect, it } from 'vitest';
import { canReference, linked, samePlace, threadIds, threadPrompt, threadToken } from './thread-links';
import type { StructuredSessionRecord } from './session-store';

const a = { id: 'a', projectId: 'project' } as StructuredSessionRecord;
const b = { ...a, id: 'b', linkedThreads: ['a'] };

describe('thread references', () => {
  it('scopes links to other visible conversations and shows both directions', () => {
    expect(canReference(a, a)).toBe(false);
    expect(canReference(a, b)).toBe(true);
    const arena = { ...b, arenaMetrics: { elapsed: 0, competitorNumber: 1 } };
    expect(canReference(a, arena)).toBe(false);
    expect(canReference(arena, a)).toBe(false);
    // Any project's chat can be dropped in; the menus list this project's only.
    expect(canReference(a, { ...b, projectId: 'other' })).toBe(true);
    expect(samePlace(a, b)).toBe(true);
    expect(samePlace(a, { ...b, projectId: 'other' })).toBe(false);
    expect(samePlace(a, { ...b, projectId: null, standalone: true })).toBe(false);
    expect(canReference(a, { ...b, archived: true })).toBe(false);
    expect(linked(a, b)).toBe(true);
    expect(linked(b, a)).toBe(true);
  });
  it('shares a bounded excerpt once and excludes tool output', () => {
    const text = threadPrompt('see spacron-thread://b spacron-thread://b', [b], () => [
      { id: '1', kind: 'user', text: 'x'.repeat(9000) },
      { id: '2', kind: 'tool', text: 'excluded' },
      { id: '3', kind: 'assistant', text: 'answer' },
    ]);
    expect(text.match(/answer/g)).toHaveLength(1);
    expect(text).not.toContain('excluded');
    expect(text.length).toBeLessThan(5000);
  });
  it('shows a thread by its title and still finds it', () => {
    const row = (id: string, title: string) => ({ ...a, id, title }) as StructuredSessionRecord;
    const plan = row('ss_plan01', 'Plan [v2]\n garden');
    expect(threadToken(plan, [plan])).toBe('@[Plan v2 garden]');
    expect(threadIds('see @[Plan v2 garden] and @[nothing]', [plan])).toEqual(['ss_plan01']);
    expect(threadPrompt('see @[Plan v2 garden]', [plan], () => [{ id: '1', kind: 'assistant', text: 'answer' }])).toContain('answer');
    // Renamed after it was attached.
    expect(threadIds('@[Plan v2 garden]', [row('ss_plan01', 'Other')])).toEqual(['ss_plan01']);
    // Gone since: still reported, so sending fails instead of dropping it.
    expect(threadIds('@[Plan v2 garden]', [])).toEqual(['ss_plan01']);
    // A draft restored after a restart has no remembered label.
    expect(threadIds('@[Saved]', [row('ss_saved1', 'Saved')])).toEqual(['ss_saved1']);
    // Same titles stay apart.
    const twins = [row('ss_aaaaaa', 'Hello'), row('ss_bbbbbb', 'Hello')];
    const tokens = twins.map(twin => threadToken(twin, twins));
    expect(tokens).toEqual(['@[Hello aaaaaa]', '@[Hello bbbbbb]']);
    expect(threadIds(tokens.join(' '), twins)).toEqual(['ss_aaaaaa', 'ss_bbbbbb']);
    expect(threadToken(row('ss_none', ''), [])).toBe('@[Untitled]');
  });
  it('does not silently send unavailable references', () => {
    expect(() => threadPrompt('spacron-thread://b', [], () => [])).toThrow();
    expect(() => threadPrompt('spacron-thread://b', [b], () => [])).toThrow();
  });
});
