import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { controlMenu, pageMenu } from './contextMenu';

const { writeText } = vi.hoisted(() => ({ writeText: vi.fn() }));
vi.mock('electron', () => ({
  app: { isEmojiPanelSupported: () => true, showEmojiPanel: vi.fn() },
  clipboard: { writeText }, Menu: {}, shell: { openExternal: vi.fn() },
}));

const labels = (items: MenuItemConstructorOptions[]) => items.map((item) => item.label ?? '-');
const click = (items: MenuItemConstructorOptions[], label: string) =>
  (items.find((item) => item.label === label)!.click as () => void)();
const actions = { back: vi.fn(), forward: vi.fn(), reload: vi.fn(), openTab: vi.fn(), search: vi.fn(), inspect: vi.fn() };
const wc = {
  navigationHistory: { canGoBack: () => true, canGoForward: () => false },
  getURL: () => 'https://example.com/',
} as unknown as WebContents;
const page = (params: Partial<ContextMenuParams>) => pageMenu(wc, {
  x: 1, y: 2, linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false,
  misspelledWord: '', dictionarySuggestions: [], hasImageContents: false, editFlags: {}, ...params,
} as ContextMenuParams, actions);

it('offers navigation on an empty part of the page', () => {
  const items = page({});
  expect(labels(items)).toEqual(['Back', 'Forward', 'Reload', '-', 'Print…', 'Copy page address', 'Select all', '-', 'Inspect']);
  expect(items[0].enabled).toBe(true);
  expect(items[1].enabled).toBe(false);
});

it('opens web links in a tab but only copies other schemes', () => {
  click(page({ linkURL: 'https://example.org/a' }), 'Open link in new tab');
  expect(actions.openTab).toHaveBeenCalledWith('https://example.org/a');
  const items = page({ linkURL: 'file:///C:/secret' });
  expect(labels(items)).toEqual(['Copy link address', '-', 'Inspect']);
});

it('searches the full selection while showing a short, escaped label', () => {
  const selectionText = 'salt & pepper ' + 'x'.repeat(60);
  const search = page({ selectionText }).find((item) => item.label?.startsWith('Search'))!;
  expect(search.label).toContain('salt && pepper');
  expect(search.label).toContain('…');
  (search.click as () => void)();
  expect(actions.search).toHaveBeenCalledWith(selectionText);
});

it('greys out address actions that cannot run', () => {
  const choose = vi.fn();
  const items = controlMenu({ kind: 'address', hasSelection: false, hasText: true, canUndo: false }, ' ', choose);
  expect(labels(items)).toEqual(['Emoji', '-', 'Undo', '-', 'Cut', 'Copy', 'Paste', 'Paste and go', 'Delete', '-',
    'Select all', '-', 'Manage search engine…']);
  expect(items.filter((item) => item.enabled === false).map((item) => item.label))
    .toEqual(['Undo', 'Cut', 'Copy', 'Paste', 'Paste and go', 'Delete']);
});

it('returns the copied address for paste and go', () => {
  const choose = vi.fn();
  click(controlMenu({ kind: 'address', hasSelection: true, hasText: true, canUndo: true }, ' example.com\n', choose), 'Paste and go');
  expect(choose).toHaveBeenCalledWith({ action: 'paste-and-go', text: 'example.com' });
});
