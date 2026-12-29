import { describe, expect, it } from 'vitest';
import { pickReopenableClosedChat, stepReasoningEffort } from './chat-ux';
import type { StructuredSessionRecord } from './session-store';

function makeRecord(overrides: Partial<StructuredSessionRecord>): StructuredSessionRecord {
  return {
    id: 'ss_1',
    provider: 'claude',
    nativeSessionId: 'native-1',
    preset: 'claude',
    accountId: null,
    cwd: '/work/proj',
    projectId: 'proj-1',
    origin: 'chat',
    view: 'chat',
    lifecycle: 'ready',
    model: null,
    effort: null,
    access: 'ask',
    turnId: null,
    lastSeq: 2,
    title: 'Fix auth bug',
    handoffFrom: null,
    handoffTo: [],
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

describe('chat-ux', () => {
  it('steps reasoning effort up and down and stops cleanly at boundaries', () => {
    const levels = ['low', 'medium', 'high', 'max'];
    expect(stepReasoningEffort(levels, 'medium', 1)).toBe('high');
    expect(stepReasoningEffort(levels, 'medium', -1)).toBe('low');
    expect(stepReasoningEffort(levels, 'max', 1)).toBeNull();
    expect(stepReasoningEffort(levels, 'low', -1)).toBeNull();
    expect(stepReasoningEffort(levels, null, 1)).toBe('max');
    expect(stepReasoningEffort(levels, null, -1)).toBe('low');
    expect(stepReasoningEffort(['high'], 'high', 1)).toBeNull();
  });

  it('picks the most recently archived or closed chat, preferring active project', () => {
    const olderProj = makeRecord({ id: 'ss_old', projectId: 'proj-1', archived: true, archivedAt: 500 });
    const newerOther = makeRecord({ id: 'ss_other', projectId: 'proj-2', archived: true, archivedAt: 900 });
    const activeOpen = makeRecord({ id: 'ss_open', projectId: 'proj-1', archived: false, lifecycle: 'ready', updatedAt: 1000 });
    const sideArchived = makeRecord({ id: 'ss_side', projectId: 'proj-1', side: true, archived: true, archivedAt: 1200 });

    const picked = pickReopenableClosedChat([olderProj, newerOther, activeOpen, sideArchived], 'proj-1');
    expect(picked?.id).toBe('ss_old');

    const pickedAny = pickReopenableClosedChat([olderProj, newerOther, activeOpen, sideArchived], null);
    expect(pickedAny?.id).toBe('ss_other');
  });
});
