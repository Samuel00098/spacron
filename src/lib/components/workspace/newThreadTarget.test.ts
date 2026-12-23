import { describe, expect, it } from 'vitest';
import { newThreadTarget } from './newThreadTarget';
import { NO_PROJECT_SCOPE, type ScopePopoverProject } from './ProjectsScopePopover';

const project = (id: string): ScopePopoverProject => ({
  workspaceId: `ws-${id}`, projectId: id, name: id, path: `/work/${id}`, icon: null, isActive: false, isPinned: false, chatCount: 0,
});
const a = project('a');
const b = project('b');
const base = { shiftKey: false, selectedScopes: [] as string[], scopedProject: null, projects: [a, b], activeProjectId: 'b' };

describe('where the New thread button starts a thread', () => {
  it('asks while several projects are listed', () => {
    expect(newThreadTarget(base)).toBeNull();
    expect(newThreadTarget({ ...base, selectedScopes: ['a', 'b'] })).toBeNull();
  });

  it('starts in the one place the sidebar is narrowed to', () => {
    expect(newThreadTarget({ ...base, selectedScopes: ['a'], scopedProject: a })).toBe(a);
    expect(newThreadTarget({ ...base, selectedScopes: [NO_PROJECT_SCOPE] })).toBe(NO_PROJECT_SCOPE);
  });

  it('asks when the narrowed project is gone', () => {
    expect(newThreadTarget({ ...base, selectedScopes: ['gone'] })).toBeNull();
  });

  it('starts in the open project on Shift+click, and asks when none is open', () => {
    expect(newThreadTarget({ ...base, shiftKey: true, selectedScopes: ['a'], scopedProject: a })).toBe(b);
    expect(newThreadTarget({ ...base, shiftKey: true, activeProjectId: null })).toBeNull();
  });
});
