/** Closing the window keeps Spacron running (electron/native/backgroundRun.ts). */
import { getElectronBridge } from '$lib/platform/bridge';

const TOLD_KEY = 'spacron_background_run_told';

/** Hides the window and keeps everything running. False when it could not, so the caller should quit. */
export async function keepRunningInBackground(): Promise<boolean> {
  const bridge = getElectronBridge();
  // Missing when a dev page is newer than the app around it.
  if (!bridge?.window.hideToBackground) return false;
  try {
    if (!(await bridge.window.hideToBackground())) return false;
  } catch (error) {
    console.error('[background] could not hide the window:', error);
    return false;
  }
  if (!localStorage.getItem(TOLD_KEY)) {
    localStorage.setItem(TOLD_KEY, '1');
    void bridge.notification.show(
      'Spacron is still running',
      'Your agents keep working. Use the Spacron icon near the clock to open it or quit.',
    );
  }
  return true;
}
