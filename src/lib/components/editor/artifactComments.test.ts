import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  addArtifactComment,
  artifactCommentsStore,
  clearArtifactComments,
  formatArtifactCommentsPrompt,
  getArtifactComments,
  removeArtifactComment,
  trimArtifactQuote,
} from './artifactComments';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
  artifactCommentsStore.set({});
});

describe('artifactComments', () => {
  it('adds, lists, removes, and clears comments per normalized file path', () => {
    const file = 'C:\\Users\\demo\\docs\\plan.md';
    const first = addArtifactComment(file, 'Old heading text', 'Make this punchier');
    const second = addArtifactComment('C:/Users/demo/docs/plan.md', '', 'Add a summary section');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    const list = getArtifactComments(get(artifactCommentsStore), file);
    expect(list).toHaveLength(2);
    expect(list[0].quote).toBe('Old heading text');

    removeArtifactComment(file, first!.id);
    expect(getArtifactComments(get(artifactCommentsStore), file)).toHaveLength(1);

    clearArtifactComments(file);
    expect(getArtifactComments(get(artifactCommentsStore), file)).toHaveLength(0);
  });

  it('formats a clean numbered review prompt for the agent', () => {
    const prompt = formatArtifactCommentsPrompt('C:\\repo\\spec.md', [
      { id: '1', quote: 'API returns 200', text: 'Should return 201 on create', createdAt: 1 },
      { id: '2', quote: '', text: 'Add error handling table', createdAt: 2 },
    ]);
    expect(prompt).toContain('Please address these 2 review comments on `C:/repo/spec.md`:');
    expect(prompt).toContain('1. On: "API returns 200"\n   Comment: Should return 201 on create');
    expect(prompt).toContain('2. Add error handling table');
  });

  it('collapses whitespace and truncates long quotes', () => {
    const long = `  hello\n\nworld   ${'a'.repeat(300)}  `;
    const trimmed = trimArtifactQuote(long);
    expect(trimmed.startsWith('hello world ')).toBe(true);
    expect(trimmed.endsWith('…')).toBe(true);
    expect(trimmed.length).toBeLessThanOrEqual(260);
  });
});
