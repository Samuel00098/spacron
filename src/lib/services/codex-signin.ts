import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { refreshAccounts } from '$lib/stores/agentAccounts';
import { showToast } from '$lib/stores/notification';
import { refreshUsage } from '$lib/stores/usage';

let starting = false;
let stopListening: (() => void) | undefined;

// The backend runs one login at a time using the selected Codex home.
// Keep listening if Settings closes while the user is in the browser.
export async function signInCodex() {
  if (starting) return;
  starting = true;
  stopListening?.();
  try {
    stopListening = await listen<{ success: boolean; error?: string }>('chatgpt-login-finished', ({ payload }) => {
      stopListening?.();
      stopListening = undefined;
      if (!payload.success) {
        showToast(payload.error || 'Codex sign-in failed. Please try again.', 'error');
        return;
      }
      showToast('Signed in to Codex', 'success');
      void refreshAccounts();
      void refreshUsage(true);
    });
    const { authUrl } = await invoke<{ authUrl: string }>('chatgpt_login_start', { deviceCode: false });
    if (new URL(authUrl).protocol !== 'https:') throw new Error('Invalid sign-in link');
    await invoke('preview_open_in_browser', { url: authUrl });
    showToast('Finish signing in to Codex in your browser.', 'info');
  } catch {
    stopListening?.();
    stopListening = undefined;
    await invoke('chatgpt_login_cancel').catch(() => {});
    showToast('Could not open Codex sign-in. Check your Codex installation and default browser, then try again.', 'error');
  } finally {
    starting = false;
  }
}
