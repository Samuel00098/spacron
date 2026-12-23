import { describe, expect, it } from 'vitest';
import { AGENT_REQUEST_MS, pagesToLoad } from './browserSleep';

const page = (id: string, usedAt: number, busy = false) => ({ id, usedAt, busy });
const now = 10 * AGENT_REQUEST_MS;

describe('pagesToLoad', () => {
  it('keeps the page on screen and the most recent others', () => {
    const pages = [page('a', 1), page('b', 2), page('c', 3), page('d', 4), page('shown', 5, true)];
    expect([...pagesToLoad(pages, now)].sort()).toEqual(['b', 'c', 'd', 'shown']);
  });

  it('never loads a page that was not opened in this run', () => {
    expect([...pagesToLoad([page('old', 0), page('shown', 1, true)], now)]).toEqual(['shown']);
  });

  it('never puts a page to sleep under an agent, however many there are', () => {
    const working = Array.from({ length: 6 }, (_, i) => page(`agent-${i}`, 1, true));
    const asked = Array.from({ length: 5 }, (_, i) => page(`asked-${i}`, now - 1000));
    expect(pagesToLoad([...working, ...asked], now).size).toBe(11);
  });
});
