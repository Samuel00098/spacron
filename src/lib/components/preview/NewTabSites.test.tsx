// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  BOT_HISTORY, browsingHistory, clearBrowsingHistory, recordHistoryFavicon, recordHistoryVisit, visitedSites,
} from '$lib/stores/previewHistory';
import NewTabSites from './NewTabSites';

beforeEach(() => browsingHistory.set([]));
afterEach(cleanup);

const names = () => visitedSites(get(browsingHistory)).map((site) => site.name);

it('groups pages by site, most visited first and then most recent', () => {
  for (const url of [
    'https://www.github.com/a', 'https://old.example/', 'https://github.com/b', 'https://new.example/x',
    'about:blank', 'file:///C:/notes.html', 'http://127.0.0.1:4000/local-file/report.html',
  ]) recordHistoryVisit(url, '');
  expect(names()[0]).toBe('github.com');
  expect(names()).toHaveLength(3);
  browsingHistory.update((all) => all.map((entry, i) => ({ ...entry, ts: 100 - i })));
  expect(names()).toEqual(['github.com', 'new.example', 'old.example']);
  expect(visitedSites(get(browsingHistory))[0]).toMatchObject({ url: 'https://github.com/', visits: 2 });
  expect(visitedSites(get(browsingHistory), 1)).toHaveLength(1);
});

it('keeps an icon with its own site and profile, and clears it with the history', () => {
  recordHistoryVisit('https://a.example/', 'A');
  recordHistoryVisit('https://a.example/', 'A', BOT_HISTORY);
  recordHistoryFavicon('https://a.example/page', 'https://a.example/i.png');
  recordHistoryFavicon('https://b.example/', 'https://b.example/i.png');
  recordHistoryFavicon('https://a.example/', 'javascript:alert(1)', BOT_HISTORY);
  recordHistoryFavicon('https://a.example/', 'data:image/png;base64,' + 'A'.repeat(9000), BOT_HISTORY);
  expect(get(browsingHistory).map((entry) => entry.favicon)).toEqual([undefined, 'https://a.example/i.png']);
  recordHistoryVisit('https://a.example/', 'A');
  expect(visitedSites(get(browsingHistory))[0].favicon).toBe('https://a.example/i.png');
  clearBrowsingHistory();
  expect(get(browsingHistory)).toEqual([]);
});

it('opens a site when its tile is clicked and falls back to a letter without an icon', () => {
  const onOpen = vi.fn();
  const site = { url: 'https://a.example/', name: 'a.example', label: 'A.example', visits: 1, favicon: 'https://a.example/i.png' };
  const view = render(<NewTabSites sites={[site]} theme="dark" onOpen={onOpen} />);
  const img = view.container.querySelector('img')!;
  fireEvent.error(img);
  expect(img.hidden).toBe(true);
  expect(view.container.querySelector('.new-tab-sites-icon')?.textContent).toBe('A');
  fireEvent.click(view.getByRole('button', { name: 'A.example' }));
  expect(onOpen).toHaveBeenCalledWith('https://a.example/');
  view.rerender(<NewTabSites sites={[{ ...site, favicon: undefined }]} theme="dark" onOpen={onOpen} />);
  expect(view.container.querySelector('img')?.getAttribute('src')).toBe('https://a.example/favicon.ico');
  view.rerender(<NewTabSites sites={[]} theme="dark" onOpen={onOpen} />);
  expect(view.container.innerHTML).toBe('');
});

it('names sites the way their titles spell them', () => {
  recordHistoryVisit('https://www.youtube.com/', 'Home - YouTube');
  recordHistoryVisit('https://gameslay.net/', 'Home');
  recordHistoryVisit('https://x.com/', 'Explore / X');
  recordHistoryVisit('http://localhost:3000/', 'App');
  expect(visitedSites(get(browsingHistory)).map((site) => site.label).sort())
    .toEqual(['Gameslay', 'X', 'YouTube', 'localhost:3000']);
});

it('keeps extra sites behind Show more', () => {
  const sites = Array.from({ length: 9 }, (_, i) => ({ url: `https://s${i}.example/`, name: `s${i}.example`, label: `S${i}`, visits: 1 }));
  const view = render(<NewTabSites sites={sites} theme="light" onOpen={vi.fn()} />);
  expect(view.queryByText('S6')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Show more' }));
  expect(view.getByText('S8')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Show less' }));
  expect(view.queryByText('S6')).toBeNull();
});
