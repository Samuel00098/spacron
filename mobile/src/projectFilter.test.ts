import { describe, expect, it } from 'vitest';
import { filterProjects, type ProjectEntry } from './projectFilter';

const list: ProjectEntry[] = [
  { id: '1', name: 'Zed', path: 'C:/work/zed', lastOpened: 5, chatTitles: ['Fix login'] },
  { id: '2', name: 'alpha', path: 'C:/work/alpha', lastOpened: 9, pinned: true },
  { id: '3', name: 'Mid', path: 'D:/mid', lastOpened: 1 },
];

describe('filterProjects', () => {
  it('keeps the desktop order by default', () => {
    expect(filterProjects(list, '', 'desktop').map((p) => p.id)).toEqual(['1', '2', '3']);
  });
  it('matches name, path and chat titles', () => {
    expect(filterProjects(list, 'login', 'desktop').map((p) => p.id)).toEqual(['1']);
    expect(filterProjects(list, 'd:/mid', 'desktop').map((p) => p.id)).toEqual(['3']);
    expect(filterProjects(list, 'ALPHA', 'desktop').map((p) => p.id)).toEqual(['2']);
  });
  it('sorts and keeps pinned first', () => {
    expect(filterProjects(list, '', 'az').map((p) => p.id)).toEqual(['2', '3', '1']);
    expect(filterProjects(list, '', 'za').map((p) => p.id)).toEqual(['2', '1', '3']);
    expect(filterProjects(list, '', 'recent').map((p) => p.id)).toEqual(['2', '1', '3']);
  });
});
