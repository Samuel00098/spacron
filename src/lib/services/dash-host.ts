/**
 * What Dash asks of Spacron's main window. Dash itself must not need that
 * window's layout or chats, so that it can run in a page of its own
 * (docs/dash-process-plan.md). The main window fills this in at start
 * (`dash-host-main.ts`), and the hidden Dash engine fills it in with IPC
 * forwarding (`dash-host-engine.ts`).
 */
import type { SettingsTab } from '$lib/types/layout';
import type { StructuredHandoverBundle } from '$lib/services/structured-chat/session-store';

export interface DashTranscriptionEntry {
  text: string;
  raw?: string;
  target: 'task';
  targetLabel: string;
}

export interface DashHost {
  openChat(recordId: string, bundle?: StructuredHandoverBundle): void;
  openSettings(tab: SettingsTab): void;
  /** A problem the pill cannot show itself. */
  showError(message: string): void;
  /** Optional voice-history sink so the main window stays the single writer. */
  recordTranscription?(entry: DashTranscriptionEntry): void;
}

let host: DashHost | null = null;

export function setDashHost(next: DashHost): void {
  host = next;
}

export const dashHost: DashHost = {
  openChat: (recordId, bundle) => host?.openChat(recordId, bundle),
  openSettings: (tab) => host?.openSettings(tab),
  showError: (message) => (host ? host.showError(message) : console.error('[dash]', message)),
  recordTranscription: (entry) => host?.recordTranscription?.(entry),
};

export function hasDashTranscriptionSink(): boolean {
  return typeof host?.recordTranscription === 'function';
}
