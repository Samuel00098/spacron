/** The hidden Dash engine's side of `dash-host.ts` (forwards to main via Electron IPC). */
import { getElectronBridge } from '$lib/platform/bridge';
import type { LiveVoiceHistorySink } from './live-voice-session';
import { setDashHost } from './dash-host';

function sendHostRequest(
  kind: 'openChat' | 'openSettings' | 'showError' | 'voiceHistory',
  payload: Record<string, unknown>,
): void {
  const dash = getElectronBridge()?.dash;
  if (!dash) return;
  void dash.hostRequest({ kind, payload }).catch((error) => {
    console.error(`[dash] could not forward ${kind} to main window:`, error);
  });
}

export function initDashEngineHost(): void {
  setDashHost({
    openChat(recordId, bundle) {
      sendHostRequest('openChat', { recordId, ...(bundle ? { bundle } : {}) });
    },
    openSettings(tab) {
      sendHostRequest('openSettings', { tab });
    },
    showError(message) {
      sendHostRequest('showError', { message });
    },
    recordTranscription(entry) {
      sendHostRequest('voiceHistory', { op: 'transcription', entry });
    },
  });
}

/** Forwards live voice call history to the main window so voiceHistory keeps one writer. */
export const dashVoiceHistorySink: LiveVoiceHistorySink = {
  start(meta) {
    const dashId = `dash_conv_${crypto.randomUUID()}`;
    sendHostRequest('voiceHistory', { op: 'conv-start', dashId, meta });
    return dashId;
  },
  append(dashId, role, text) {
    sendHostRequest('voiceHistory', { op: 'conv-turn', dashId, role, text });
  },
  end(dashId) {
    if (!dashId) return;
    sendHostRequest('voiceHistory', { op: 'conv-end', dashId });
  },
};
