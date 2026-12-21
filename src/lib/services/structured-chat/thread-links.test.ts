import { describe, expect, it } from 'vitest';
import { canReference, linked, threadPrompt } from './thread-links';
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
    expect(canReference(a, { ...b, projectId: 'other' })).toBe(false);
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
  it('does not silently send unavailable references', () => {
    expect(() => threadPrompt('spacron-thread://b', [], () => [])).toThrow();
    expect(() => threadPrompt('spacron-thread://b', [b], () => [])).toThrow();
  });
});
