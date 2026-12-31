import type { MouseEvent } from 'react';
import { getElectronBridge } from '$lib/platform/bridge';
import { openSettings } from '$lib/stores/layout';
import { get } from '$lib/stores/storeCompat';
import {
  closePreviewBrowserTab,
  createPreviewBrowserTab,
  previewTabs,
  selectPreviewBrowserTab,
} from '$lib/stores/preview';

let selectOnMenu: HTMLInputElement | null = null;

/** Like Chrome, right-clicking an address you are not editing selects all of it. */
export function noteAddressPress(event: MouseEvent<HTMLInputElement>) {
  selectOnMenu = event.button === 2 && document.activeElement !== event.currentTarget ? event.currentTarget : null;
}

export async function openAddressMenu(event: MouseEvent<HTMLInputElement>, go: (address: string) => void) {
  const browser = getElectronBridge()?.browser;
  if (!browser?.showMenu || !browser.editField) return;
  event.preventDefault();
  const input = event.currentTarget;
  input.focus();
  if (selectOnMenu === input) input.select();
  selectOnMenu = null;
  const start = input.selectionStart ?? 0;
  const end = input.selectionEnd ?? 0;
  const result = await browser.showMenu({
    kind: 'address',
    hasSelection: end > start,
    hasText: input.value.length > 0,
    canUndo: document.queryCommandEnabled?.('undo') ?? false,
  });
  if (!result || !input.isConnected) return;
  if (result.action === 'search-settings') return openSettings('browser');
  if (result.action === 'paste-and-go') {
    input.blur();
    if (result.text) go(result.text);
    return;
  }
  // The menu can take focus from the field, and with it the selection.
  if (document.activeElement !== input) {
    input.focus();
    input.setSelectionRange(start, end);
  }
  await browser.editField(result.action);
}

export async function openTabMenu(event: MouseEvent, tabId: string) {
  const browser = getElectronBridge()?.browser;
  if (!browser?.showMenu) return;
  event.preventDefault();
  const before = get(previewTabs);
  const result = await browser.showMenu({
    kind: 'tab',
    hasOthers: before.length > 1,
    hasRight: before.findIndex((tab) => tab.id === tabId) < before.length - 1,
  });
  // Tabs can open or close while the menu is up.
  const tabs = get(previewTabs);
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (!result || index < 0) return;
  const closeAll = (closing: typeof tabs) => {
    selectPreviewBrowserTab(tabId);
    for (const tab of closing) closePreviewBrowserTab(tab.id);
  };
  switch (result.action) {
    case 'new-tab': createPreviewBrowserTab('/'); break;
    case 'reload': await browser.reload(tabId); break;
    case 'duplicate': createPreviewBrowserTab(tabs[index].url, tabs[index].partition); break;
    case 'close': closePreviewBrowserTab(tabId); break;
    case 'close-others': closeAll(tabs.filter((tab) => tab.id !== tabId)); break;
    case 'close-right': closeAll(tabs.slice(index + 1)); break;
  }
}
