/**
 * Explicit, single dispatch of a local bug report through the existing shared
 * chat sender.
 *
 * The report text is the only message body; no recordings, screenshots, page
 * HTML, logs or traces are attached. The returned pane id is preserved and
 * correlated with the created chat record, project, checkout folder and the
 * user turn that carries this report (when the provider has already recorded
 * it), so a later verification step can ignore unrelated agent turns.
 */
import { recordForPane, recordItemsSnapshot } from './structured-chat/session-store';
import { structuredChatProvider } from './structured-chat/registry';
import { structuredChatAgentFor } from './structured-chat/panes';
import { sendToSharedAgentChat } from './shared-agent-send';
import type { TerminalChatItem } from './terminal-chat';

export interface BugReportTarget {
  command: string;
  providerName: string;
  projectId: string;
  projectName: string;
  /** Working folder/checkout the agent will run in. */
  checkout: string;
}

export interface BugReportDispatch {
  /** Stable key of the recording this report belongs to. */
  key: string;
  paneId: number;
  recordId: string | null;
  projectId: string | null;
  projectName: string;
  /** Structured provider agent id (e.g. `codex`, `claude`, `acp:...`). */
  provider: string | null;
  command: string;
  providerName: string;
  checkout: string;
  report: string;
  sentAt: number;
  /** Correlated turn info, when available from the live provider state. */
  turnId: string | null;
  userItemId: string | null;
  userTurnIndex: number | null;
  itemCountAtSend: number;
}

function normalizeForMatch(value: string): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Find the user item carrying `report` in a chat transcript. Matches a prefix
 * because the shared sender may append project instructions after the report.
 */
export function findReportUserItem(
  items: readonly TerminalChatItem[],
  report: string,
): { item: TerminalChatItem; userTurnIndex: number } | null {
  const needle = normalizeForMatch(report);
  if (!needle) return null;
  let userTurnIndex = -1;
  let found: { item: TerminalChatItem; userTurnIndex: number } | null = null;
  for (const item of items) {
    if (item.kind === 'user') userTurnIndex += 1;
    if (item.kind !== 'user') continue;
    const normalized = normalizeForMatch(item.text);
    if (!normalized) continue;
    if (normalized === needle || normalized.startsWith(needle)) {
      found = { item, userTurnIndex };
    }
  }
  return found;
}

const inFlight = new Map<string, Promise<BugReportDispatch>>();
const completed = new Map<string, BugReportDispatch>();

/** Test helper: forget dedupe state between cases. */
export function __resetBugReportDispatchForTests(): void {
  inFlight.clear();
  completed.clear();
}

export async function dispatchBugReport(
  key: string,
  target: BugReportTarget,
  report: string,
): Promise<BugReportDispatch> {
  if (!key) throw new Error('The bug report has no recording to link.');
  const existing = completed.get(key);
  if (existing) return existing;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const text = report.trim();
  if (!text) throw new Error('The bug report is empty.');

  const task = (async (): Promise<BugReportDispatch> => {
    const paneId = await sendToSharedAgentChat({
      command: target.command,
      projectId: target.projectId,
      cwd: target.checkout,
      text,
    });
    const record = recordForPane(paneId);
    const provider = record?.provider ?? structuredChatAgentFor(target.command) ?? null;
    const live = provider ? structuredChatProvider(provider)?.get(paneId) ?? null : null;
    const items = live?.items?.length
      ? live.items
      : record
        ? recordItemsSnapshot(record.id)
        : [];
    const matched = findReportUserItem(items, text);
    return {
      key,
      paneId,
      recordId: record?.id ?? null,
      projectId: record?.projectId ?? target.projectId,
      projectName: target.projectName,
      provider,
      command: target.command,
      providerName: target.providerName,
      checkout: record?.cwd ?? target.checkout,
      report: text,
      sentAt: Date.now(),
      turnId: record?.turnId ?? null,
      userItemId: matched?.item.id ?? null,
      userTurnIndex: matched?.userTurnIndex ?? null,
      itemCountAtSend: items.length,
    };
  })();

  inFlight.set(key, task);
  try {
    const dispatch = await task;
    completed.set(key, dispatch);
    return dispatch;
  } finally {
    inFlight.delete(key);
  }
}
