/** The main window's side of `dash-host.ts`. */
import { getElectronBridge } from '$lib/platform/bridge';
import { showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { showToast } from '$lib/stores/notification';
import { useLayoutStore } from '$lib/stores/zustand/layout';
import { setDashHost } from './dash-host';

function bringSpacronForward(): void {
  const win = getElectronBridge()?.window;
  void (async () => {
    await win?.unminimize();
    await win?.show();
    await win?.setFocus();
  })().catch((error) => console.error('[pill] could not show Spacron:', error));
}

export function initDashHost(): void {
  setDashHost({
    openChat(recordId) {
      showStandaloneStructuredChat(recordId);
      bringSpacronForward();
    },
    openSettings(tab) {
      useLayoutStore.getState().openSettings(tab);
      bringSpacronForward();
    },
    showError: (message) => showToast(message, 'error', 10_000),
  });
}
