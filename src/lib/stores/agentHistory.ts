/**
 * The agent session list, loaded ahead of time so the History tab opens with
 * its data already there. Kept in memory only: it holds prompts and account
 * names, which belong to the CLIs' own files.
 */
import { writable } from '$lib/stores/storeCompat';
import { loadAgentHistory, type HistoryRow } from '$lib/services/agent-history';

/** null until the first scan has finished. */
export const historyRows = writable<HistoryRow[] | null>(null);

/** Long enough after launch to stay out of the way of restoring the project. */
const FIRST_SCAN_MS = 3_000;
/** The open tab rescans more often; this only keeps a closed one reasonably current. */
const RESCAN_MS = 5 * 60_000;

let scanning: Promise<void> | null = null;
let preloading = false;

/** Scan the transcripts again. Callers asking during a scan share it. */
export function refreshHistory(): Promise<void> {
  scanning ??= loadAgentHistory()
    .then((rows) => historyRows.set(rows))
    .finally(() => { scanning = null; });
  return scanning;
}

export function startHistoryPreload(): void {
  if (preloading) return;
  preloading = true;
  const scan = () => {
    if (document.hidden) return;
    // The tab reports a failure when it is the one asking.
    void refreshHistory().catch((error) => console.warn('[history] Preload failed', error));
  };
  window.setTimeout(scan, FIRST_SCAN_MS);
  window.setInterval(scan, RESCAN_MS);
}
