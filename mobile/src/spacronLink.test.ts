import { describe, expect, it } from 'vitest';
import { parseSpacronLink, resolveSpacronTarget } from './spacronLink';

const sources = {
  rows: [
    { id: 'thr-1', title: 'Fix login redirect' },
    { id: 'thr-2', title: 'Mobile sync polish' },
    { id: 'bot-scout', title: 'Scout', bot: true },
  ],
  hiddenBots: [{ id: 'bot-hidden', title: 'Archivist', bot: true }],
  projects: [
    { id: 'proj-1', name: 'Spacron', path: 'C:/work/spacron' },
    { id: 'proj-2', name: 'Marketing Site', path: 'C:/work/site' },
  ],
  arenaRuns: [{ id: 'arena-42' }],
};

describe('spacronLink', () => {
  it('parses all supported spacron schemes and ignores unrelated URLs', () => {
    expect(parseSpacronLink('spacron-thread://thr-1')).toEqual({ kind: 'thread', target: 'thr-1' });
    expect(parseSpacronLink('spacron-bot://bot-scout/')).toEqual({ kind: 'bot', target: 'bot-scout' });
    expect(parseSpacronLink('spacron-project://Marketing%20Site')).toEqual({ kind: 'project', target: 'Marketing Site' });
    expect(parseSpacronLink('spacron-arena://')).toEqual({ kind: 'arena', target: '' });
    expect(parseSpacronLink('https://example.com')).toBeNull();
    expect(parseSpacronLink('src/index.ts')).toBeNull();
  });

  it('resolves threads by id, title, or falls back to freshly created id', () => {
    expect(resolveSpacronTarget('spacron-thread://thr-1', sources)).toEqual({
      kind: 'thread',
      id: 'thr-1',
      row: sources.rows[0],
    });
    expect(resolveSpacronTarget('spacron-thread://mobile sync', sources)).toEqual({
      kind: 'thread',
      id: 'thr-2',
      row: sources.rows[1],
    });
    expect(resolveSpacronTarget('spacron-thread://brand-new-id', sources)).toEqual({
      kind: 'thread',
      id: 'brand-new-id',
      row: null,
    });
  });

  it('resolves visible and hidden bots by id or name', () => {
    expect(resolveSpacronTarget('spacron-bot://bot-scout', sources)).toEqual({
      kind: 'bot',
      id: 'bot-scout',
      row: sources.rows[2],
    });
    expect(resolveSpacronTarget('spacron-bot://archivist', sources)).toEqual({
      kind: 'bot',
      id: 'bot-hidden',
      row: sources.hiddenBots[0],
    });
  });

  it('resolves projects by id, name, or path', () => {
    expect(resolveSpacronTarget('spacron-project://proj-1', sources)).toEqual({
      kind: 'project',
      project: sources.projects[0],
    });
    expect(resolveSpacronTarget('spacron-project://C:/work/site', sources)).toEqual({
      kind: 'project',
      project: sources.projects[1],
    });
    expect(resolveSpacronTarget('spacron-project://unknown', sources)).toBeNull();
  });

  it('resolves arena runs and empty arena links', () => {
    expect(resolveSpacronTarget('spacron-arena://arena-42', sources)).toEqual({
      kind: 'arena',
      runId: 'arena-42',
    });
    expect(resolveSpacronTarget('spacron-arena://new-duel-99', sources)).toEqual({
      kind: 'arena',
      runId: 'new-duel-99',
    });
    expect(resolveSpacronTarget('spacron-arena://', sources)).toEqual({
      kind: 'arena',
      runId: null,
    });
  });
});
