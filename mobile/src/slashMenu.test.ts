import { describe, expect, it } from 'vitest';
import { menuGroups, menuQuery, type MenuRow } from './slashMenu';

const row = (name: string, kind: MenuRow['kind']): MenuRow => ({ name, kind, description: '', source: '', insert: name });

describe('slash menu', () => {
  it('opens only for a single leading slash word', () => {
    expect(menuQuery('/')).toBe('');
    expect(menuQuery('/rev')).toBe('rev');
    expect(menuQuery('/rev now')).toBeNull();
    expect(menuQuery('see /rev')).toBeNull();
  });
  it('lists saved prompts first and prefers names that start with the search', () => {
    const rows = [row('/code-review', 'skill'), row('$review', 'skill'), row('/review-notes', 'prompt'), row('/deploy', 'command')];
    expect(menuGroups(rows, '').map(({ title }) => title)).toEqual(['Saved prompts', 'Skills', 'Custom commands']);
    expect(menuGroups(rows, 'REV').map((group) => group.rows.map(({ name }) => name))).toEqual([['/review-notes'], ['$review', '/code-review']]);
    expect(menuGroups(rows, 'zzz')).toEqual([]);
  });
});
