import { app, clipboard, Menu, shell } from 'electron';
import type { BrowserWindow, ContextMenuParams, IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import type { BrowserMenuRequest, BrowserMenuResult } from '../../src/lib/platform/bridge';

type Item = MenuItemConstructorOptions;
const line: Item = { type: 'separator' };
const web = (url: string) => /^https?:\/\//i.test(url);

/** Groups with a line between them; empty groups leave no stray line. */
function grouped(...groups: Item[][]): Item[] {
  return groups.filter((group) => group.length).flatMap((group, index) => (index ? [line, ...group] : group));
}

/** `&` marks a shortcut letter in native menus, so page text must double it. */
function quoted(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return (chars.length > 32 ? chars.slice(0, 32).join('') + '…' : flat).replace(/&/g, '&&');
}

export interface PageMenuActions {
  back(): void;
  forward(): void;
  reload(): void;
  openTab(url: string): void;
  search(text: string): void;
  inspect(x: number, y: number): void;
}

export function pageMenu(wc: WebContents, params: ContextMenuParams, actions: PageMenuActions): Item[] {
  const { linkURL, srcURL, mediaType, editFlags, isEditable, x, y } = params;
  const selection = params.selectionText.trim();
  const copy = (text: string) => () => void clipboard.writeText(text);
  const inspect: Item[] = [{ label: 'Inspect', click: () => actions.inspect(x, y) }];

  const link: Item[] = linkURL ? [
    ...(web(linkURL) ? [
      { label: 'Open link in new tab', click: () => actions.openTab(linkURL) },
      { label: 'Open link in system browser', click: () => void shell.openExternal(linkURL) },
    ] : []),
    { label: 'Copy link address', click: copy(linkURL) },
  ] : [];

  const media: Item[] = [];
  if (mediaType === 'image') {
    if (web(srcURL)) media.push({ label: 'Open image in new tab', click: () => actions.openTab(srcURL) });
    if (srcURL) media.push({ label: 'Save image as…', click: () => wc.downloadURL(srcURL) });
    if (params.hasImageContents) media.push({ label: 'Copy image', click: () => wc.copyImageAt(x, y) });
    if (srcURL) media.push({ label: 'Copy image address', click: copy(srcURL) });
  } else if ((mediaType === 'video' || mediaType === 'audio') && web(srcURL)) {
    media.push(
      { label: `Open ${mediaType} in new tab`, click: () => actions.openTab(srcURL) },
      { label: `Copy ${mediaType} address`, click: copy(srcURL) },
    );
  }

  const search: Item[] = selection
    ? [{ label: `Search the web for “${quoted(selection)}”`, click: () => actions.search(selection) }] : [];

  if (isEditable) {
    const spelling: Item[] = params.misspelledWord
      ? params.dictionarySuggestions.map((word) => ({ label: quoted(word), click: () => wc.replaceMisspelling(word) })) : [];
    return grouped(spelling, [
      ...(app.isEmojiPanelSupported() ? [{ label: 'Emoji', click: () => app.showEmojiPanel() }] : []),
    ], [
      { label: 'Undo', enabled: editFlags.canUndo, click: () => wc.undo() },
      { label: 'Redo', enabled: editFlags.canRedo, click: () => wc.redo() },
    ], [
      { label: 'Cut', enabled: editFlags.canCut, click: () => wc.cut() },
      { label: 'Copy', enabled: editFlags.canCopy, click: () => wc.copy() },
      { label: 'Paste', enabled: editFlags.canPaste, click: () => wc.paste() },
      { label: 'Paste as plain text', enabled: editFlags.canPaste, click: () => wc.pasteAndMatchStyle() },
      { label: 'Delete', enabled: editFlags.canDelete, click: () => wc.delete() },
      { label: 'Select all', enabled: editFlags.canSelectAll, click: () => wc.selectAll() },
    ], search, link, inspect);
  }

  const text: Item[] = selection ? [{ label: 'Copy', click: () => wc.copy() }, ...search] : [];
  if (link.length || media.length || text.length) return grouped(link, media, text, inspect);

  return grouped([
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: actions.back },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: actions.forward },
    { label: 'Reload', click: actions.reload },
  ], [
    { label: 'Print…', click: () => wc.print() },
    { label: 'Copy page address', click: copy(wc.getURL()) },
    { label: 'Select all', click: () => wc.selectAll() },
  ], inspect);
}

/** Menus for Spacron's own browser controls. The page that asked carries out the choice. */
export function controlMenu(
  request: BrowserMenuRequest,
  clipboardText: string,
  choose: (result: BrowserMenuResult) => void,
): Item[] {
  const item = (label: string, action: BrowserMenuResult['action'], enabled = true, accelerator?: string): Item => ({
    label, enabled, click: () => choose({ action }),
    ...(accelerator ? { accelerator, registerAccelerator: false } : {}),
  });
  if (request.kind === 'tab') {
    return grouped([
      item('New tab', 'new-tab'),
    ], [
      item('Reload', 'reload'),
      item('Duplicate', 'duplicate'),
    ], [
      item('Close', 'close'),
      item('Close other tabs', 'close-others', request.hasOthers),
      item('Close tabs to the right', 'close-right', request.hasRight),
    ]);
  }
  const text = clipboardText.trim();
  return grouped(app.isEmojiPanelSupported() ? [item('Emoji', 'emoji')] : [], [
    item('Undo', 'undo', request.canUndo, 'CmdOrCtrl+Z'),
  ], [
    item('Cut', 'cut', request.hasSelection, 'CmdOrCtrl+X'),
    item('Copy', 'copy', request.hasSelection, 'CmdOrCtrl+C'),
    item('Paste', 'paste', Boolean(text), 'CmdOrCtrl+V'),
    { label: 'Paste and go', enabled: Boolean(text), click: () => choose({ action: 'paste-and-go', text }) },
    item('Delete', 'delete', request.hasSelection),
  ], [
    item('Select all', 'selectAll', request.hasText, 'CmdOrCtrl+A'),
  ], [
    item('Manage search engine…', 'search-settings'),
  ]);
}

export async function showControlMenu(
  window: BrowserWindow,
  request: BrowserMenuRequest,
): Promise<BrowserMenuResult | null> {
  const text = request.kind === 'address' ? await clipboard.readText().catch(() => '') : '';
  return new Promise((resolve) => {
    Menu.buildFromTemplate(controlMenu(request, text, resolve)).popup({
      window,
      // The close notice can arrive just before the click it belongs to.
      callback: () => setTimeout(() => resolve(null), 100),
    });
  });
}

const EDITS = ['undo', 'cut', 'copy', 'paste', 'delete', 'selectAll'] as const;

/** Native editing keeps the field's own undo history, which script edits would lose. */
export function editFocusedField(event: IpcMainInvokeEvent, command: string): void {
  if (command === 'emoji') app.showEmojiPanel();
  const edit = EDITS.find((name) => name === command);
  if (edit) event.sender[edit]();
}
