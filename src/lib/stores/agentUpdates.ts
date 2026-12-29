import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, FOCUS_CHECK_GAP_MS } from './updateSchedule';
import { writable, get } from '$lib/stores/storeCompat';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/tauri';
import { usageState } from '$lib/stores/usage';
import { agentAutoUpdateOnIdle } from '$lib/stores/settings';
import { showToast } from '$lib/stores/notification';
import { explainError } from '$lib/utils/explainError';
import { agentExecutable } from '$lib/services/orchestrator/agent-rules-file';
import type { InboxEntry } from '$lib/services/orchestrator/inbox';

/**
 * Schedules desktop CLI and managed runtime checks, waits for idle sessions,
 * and tracks manual installs and inbox notices.
 *
 * Rust (`commands/agent_updates.rs`) decides everything that touches the
 * machine — which install a command resolves to, which version is newer, and
 * the vendor or npm installer. This store schedules checks, remembers what
 * is in flight so the UI can grey an agent out, and keeps the notices.
 *
 * The notices are app-wide, not per project: an agent CLI is installed once
 * for the whole machine, so reading "Codex has an update" in one project must
 * not leave it unread in the next. That is why they keep their own read/cleared
 * lists here instead of the per-project lists in `inbox.ts`.
 */

export interface AgentUpdateInfo {
  command: string;
  package: string;
  installed: string;
  latest: string | null;
  updateAvailable: boolean;
}

interface Failure {
  id: string;
  command: string;
  name: string;
  message: string;
  ts: number;
}

interface NoticeState {
  read: string[];
  cleared: string[];
  /** When each "update available" notice first appeared, so its row time is stable. */
  firstSeen: Record<string, number>;
  failures: Failure[];
}

export interface AutoUpdateRecord {
  command: string;
  name: string;
  from: string;
  to: string;
  at: number;
}

export interface AgentUpdatesState {
  /** Installs with a supported updater; a missing command means "not ours to update". */
  byCommand: Record<string, AgentUpdateInfo>;
  /** Commands whose update is running right now. */
  updating: string[];
  waiting?: string[];
  checking: boolean;
  lastCheckedAt: number;
  checkFailed?: boolean;
  lastAutoUpdated?: AutoUpdateRecord | null;
}

const NOTICE_KEY = 'spacron.agentUpdateNotices';
const MAX_TRACKED = 200;
/** Opening the spawn picker or Settings → Agents re-checks when older than this. */
const STALE_AFTER_MS = FOCUS_CHECK_GAP_MS;

export const UPDATE_ID_PREFIX = 'agent-update:';

function loadNotices(): NoticeState {
  const empty: NoticeState = { read: [], cleared: [], firstSeen: {}, failures: [] };
  try {
    const raw = localStorage.getItem(NOTICE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<NoticeState>;
    return {
      read: Array.isArray(parsed.read) ? parsed.read : [],
      cleared: Array.isArray(parsed.cleared) ? parsed.cleared : [],
      firstSeen: parsed.firstSeen && typeof parsed.firstSeen === 'object' ? parsed.firstSeen : {},
      failures: Array.isArray(parsed.failures) ? parsed.failures : [],
    };
  } catch {
    return empty;
  }
}

export const agentUpdates = writable<AgentUpdatesState>({
  byCommand: {},
  updating: [],
  checking: false,
  lastCheckedAt: 0,
});

export const agentUpdateNotices = writable<NoticeState>(loadNotices());
agentUpdateNotices.subscribe((value) => {
  try {
    localStorage.setItem(NOTICE_KEY, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: the notices just won't survive a restart.
  }
});

function cap(list: string[]): string[] {
  return list.length > MAX_TRACKED ? list.slice(-MAX_TRACKED) : list;
}

function availableId(info: AgentUpdateInfo): string {
  return `${UPDATE_ID_PREFIX}${info.command}:${info.latest}`;
}

/** Whether an update is available for `command` (and not already running). */
export function updateFor(state: AgentUpdatesState, command: string): AgentUpdateInfo | null {
  const info = state.byCommand[command];
  return info?.updateAvailable ? info : null;
}

function updateCommand(preset: string | null | undefined): string {
  const exe = agentExecutable(preset);
  return get(usageState).detected.find(d => d.installed && d.launchAlias === exe)?.command ?? exe;
}

export function isAgentUpdating(command: string | null | undefined): boolean {
  const exe = updateCommand(command);
  const { updating } = get(agentUpdates);
  return !!exe && (updating.includes(exe) || (exe === 'agy' && updating.includes('antigravity-runtime')));
}

function agentName(command: string): string {
  if (command === 'antigravity-runtime') return 'Antigravity runtime';
  return get(usageState).detected.find((d) => d.command === command)?.name || command;
}

/**
 * A lookup that failed (offline, registry hiccup) comes back with no `latest`.
 * Keep the last answer for that agent while its installed version is the same.
 */
export function keepKnownReleases(
  results: AgentUpdateInfo[],
  previous: Record<string, AgentUpdateInfo>,
): AgentUpdateInfo[] {
  return results.map((info) => {
    const known = previous[info.command];
    return !info.latest && known?.latest && known.installed === info.installed ? known : info;
  });
}

let inFlight: Promise<void> | null = null;

/**
 * Ask Rust which installed agents have a newer release. `force` skips the
 * staleness gate; concurrent calls share one check.
 */
export function checkAgentUpdates(force = false): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  if (inFlight) return inFlight;
  const state = get(agentUpdates);
  if (!force && state.lastCheckedAt && Date.now() - state.lastCheckedAt < STALE_AFTER_MS) {
    return Promise.resolve();
  }
  const commands = get(usageState)
    .detected.filter((d) => d.installed)
    .map((d) => d.command);
  // A managed ACP runtime can exist without any CLI on PATH.

  agentUpdates.update((s) => ({ ...s, checking: true }));
  inFlight = invoke<AgentUpdateInfo[]>('agent_updates_check', { commands })
    .then((checked) => {
      const results = keepKnownReleases(checked, get(agentUpdates).byCommand);
      const byCommand: Record<string, AgentUpdateInfo> = {};
      for (const info of results) byCommand[info.command] = info;
      agentUpdates.update((s) => ({ ...s, byCommand, checking: false, checkFailed: false, lastCheckedAt: Date.now() }));

      const now = Date.now();
      const fresh = results.filter((i) => i.updateAvailable && !get(agentUpdateNotices).firstSeen[availableId(i)]);
      if (fresh.length) {
        agentUpdateNotices.update((n) => {
          const firstSeen = { ...n.firstSeen };
          for (const info of fresh) firstSeen[availableId(info)] = now;
          return { ...n, firstSeen };
        });
        const names = fresh.map((i) => agentName(i.command));
        showToast(
          names.length === 1
            ? `${names[0]} has an update (${fresh[0].latest}). It's in your inbox.`
            : `${names.length} agents have updates. They're in your inbox.`,
          'info',
          6000,
        );
      }
    })
    .catch((e) => {
      console.warn('[agent-updates] check failed', e);
      agentUpdates.update((s) => ({ ...s, checking: false, checkFailed: true }));
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Re-check if the last answer is old; for surfaces that list agents. */
export function refreshAgentUpdatesIfStale(): void {
  void checkAgentUpdates(false);
}

let timer: ReturnType<typeof setInterval> | null = null;
let idleSweepTimer: ReturnType<typeof setInterval> | null = null;
let autoSweepRunning = false;
/**
 * Versions whose automatic idle install failed, keyed by command -> latest.
 * Prevents background loops from retrying the same broken release every tick
 * while still allowing a newer release or a manual click to retry immediately.
 */
const autoUpdateFailedVersion = new Map<string, string>();

const IDLE_SWEEP_INTERVAL_MS = 60 * 1000;

export function __resetIdleAutoUpdateForTests(): void {
  autoUpdateFailedVersion.clear();
  autoSweepRunning = false;
}

async function refreshModelsAfterUpgrade(command: string): Promise<void> {
  try {
    const { refreshUpdatedAgentModels } = await import('$lib/services/live-agent-models');
    await refreshUpdatedAgentModels(command);
  } catch {
    // Non-fatal: the next model picker open will still refresh on demand.
  }
}

/**
 * Install any available agent CLI updates whose sessions are completely idle.
 * Runs sequentially (shared package manager prefix) and silently skips busy
 * agents or versions that already failed automatic installation.
 */
export async function runIdleAutoUpdateSweep(): Promise<string[]> {
  if (!isTauriRuntime() || !get(agentAutoUpdateOnIdle) || autoSweepRunning) return [];
  const snapshot = get(agentUpdates);
  if (snapshot.updating.length > 0) return [];

  const candidates = Object.values(snapshot.byCommand).filter((info) => {
    if (!info.updateAvailable || !info.latest) return false;
    if (snapshot.updating.includes(info.command) || snapshot.waiting?.includes(info.command)) return false;
    if (autoUpdateFailedVersion.get(info.command) === info.latest) return false;
    return true;
  });
  if (!candidates.length) return [];

  autoSweepRunning = true;
  const installed: string[] = [];
  try {
    for (const info of candidates) {
      if (!get(agentAutoUpdateOnIdle)) break;
      const current = get(agentUpdates);
      if (current.updating.length > 0) break;
      const latestInfo = updateFor(current, info.command);
      if (!latestInfo || !latestInfo.latest) continue;
      if (autoUpdateFailedVersion.get(info.command) === latestInfo.latest) continue;
      const busy = await runningSessionsOf(info.command);
      if (busy > 0) continue;
      const ok = await installAgentUpdate(info.command, { automatic: true });
      if (ok) installed.push(info.command);
    }
  } finally {
    autoSweepRunning = false;
  }
  return installed;
}

async function syncRuntime() {
  try {
    const runtime = await import('$lib/services/antigravity-runtime');
    const status = await runtime.getAntigravityRuntimeStatus();
    if (status) runtime.syncAntigravityLauncher(status);
  } catch (error) {
    console.warn('[agent-updates] could not refresh the Antigravity launcher', error);
  }
}

/** Start the background schedule once per app run. Returns a stop function. */
export function startAgentUpdateChecks(): () => void {
  if (timer || !isTauriRuntime()) return () => undefined;
  let stopped = false;
  let previous = '';
  let unsubscribe: (() => void) | undefined;
  let unsubscribeAutoUpdate: (() => void) | undefined;
  let pending = false;
  let checking = false;
  async function maintain(force = false) {
    if (stopped) return;
    if (checking) {
      pending ||= force;
      return;
    }
    const state = get(agentUpdates);
    if (!force && !state.checkFailed && state.lastCheckedAt && Date.now() - state.lastCheckedAt < STALE_AFTER_MS) {
      if (get(agentAutoUpdateOnIdle)) void runIdleAutoUpdateSweep();
      return;
    }
    checking = true;
    try {
      // A scan in progress may have started before detection found a new agent.
      if (inFlight) await inFlight;
      if (stopped) return;
      await checkAgentUpdates(true);
      const checked = get(agentUpdates);
      if (checked.checkFailed) return;
      if (checked.byCommand['antigravity-runtime'] || checked.byCommand.agy) {
        await syncRuntime();
      }
      if (!stopped && get(agentAutoUpdateOnIdle)) {
        await runIdleAutoUpdateSweep();
      }
    } catch (error) {
      console.warn('[agent-updates] maintenance failed', error);
    } finally {
      checking = false;
      if (pending && !stopped) {
        pending = false;
        void maintain(true);
      }
    }
  }
  const resume = () => void maintain();
  const reconnect = () => void maintain(true);
  const first = setTimeout(() => {
    unsubscribe = usageState.subscribe(({ detected }) => {
      const key = JSON.stringify(detected.filter(d => d.installed).map(d => d.command).sort());
      if (previous === key) return;
      previous = key;
      void maintain(true);
    });
    unsubscribeAutoUpdate = agentAutoUpdateOnIdle.subscribe((enabled) => {
      if (enabled && !stopped) void runIdleAutoUpdateSweep();
    });
    window.addEventListener('focus', resume);
    window.addEventListener('online', reconnect);
  }, FIRST_CHECK_DELAY_MS);
  timer = setInterval(() => void maintain(true), CHECK_INTERVAL_MS);
  idleSweepTimer = setInterval(() => {
    if (!stopped && get(agentAutoUpdateOnIdle)) void runIdleAutoUpdateSweep();
  }, IDLE_SWEEP_INTERVAL_MS);
  return () => {
    stopped = true;
    clearTimeout(first);
    unsubscribe?.();
    unsubscribeAutoUpdate?.();
    window.removeEventListener('focus', resume);
    window.removeEventListener('online', reconnect);
    if (timer) clearInterval(timer);
    timer = null;
    if (idleSweepTimer) clearInterval(idleSweepTimer);
    idleSweepTimer = null;
  };
}

/**
 * Running terminals of this agent. On Windows they hold its files open. The
 * terminal store is imported lazily: it reaches `deepseek-harness.ts` through
 * `mcpBridge`, and `deepseek-harness.ts` imports this store, so a static import
 * would close a cycle.
 */
async function runningSessionsOf(command: string): Promise<number> {
  if (command === 'antigravity-runtime') command = 'agy';
  const [{ sessions }, { structuredChatPanes, structuredChatPreset, commandForStructuredAgent }, { getStructuredChat },
    { agentTurnStates }, { botHostState, bots, LOCAL_HOST, runsFor }, { structuredSessions, findPaneForRecord }] = await Promise.all([
    import('$lib/stores/terminal'), import('$lib/services/structured-chat/panes'),
    import('$lib/services/structured-chat/registry'), import('$lib/stores/agentTurnState'),
    import('$lib/services/bots/bots'), import('$lib/services/structured-chat/session-store'),
  ]);
  const panes = { ...get(structuredChatPanes) };
  // Standalone and project list chats can use virtual panes without a PTY.
  for (const record of Object.values(get(structuredSessions))) {
    const id = findPaneForRecord(record.id);
    if (id !== null) panes[id] ??= record.provider;
  }
  const turns = get(agentTurnStates);
  let count = get(sessions).filter(s => s.isRunning && updateCommand(s.agentPreset) === command).length;
  for (const [key, agent] of Object.entries(panes)) {
    const id = Number(key);
    const executable = updateCommand(commandForStructuredAgent(agent));
    if (executable !== command && updateCommand(structuredChatPreset(id)) !== command) continue;
    const state = getStructuredChat(agent, id);
    if (state?.status === 'working' || state?.status === 'starting' || state?.approvals.length ||
        turns[id]?.phase === 'working' || turns[id]?.phase === 'blocked') count++;
  }
  const hosts = get(botHostState);
  for (const bot of get(bots)) {
    if (bot.boxId === LOCAL_HOST && updateCommand(bot.agent) === command &&
        runsFor(hosts, bot).some(run => run.status === 'running')) count++;
  }
  return count;
}

/**
 * Install the update behind `command` in a hidden process. The agent is greyed
 * out everywhere while it runs; the result lands as a toast, and a failure
 * also as an inbox notice.
 *
 * When `options.automatic` is true (idle CLI auto-update), busy agents are
 * silently skipped for a later sweep instead of queuing a waiting toast, and a
 * failed version is remembered so background checks don't retry it in a loop.
 */
export async function installAgentUpdate(
  command: string,
  options?: { automatic?: boolean },
): Promise<boolean> {
  const automatic = Boolean(options?.automatic);
  const state = get(agentUpdates);
  const targetInfo = updateFor(state, command);
  if (state.updating.includes(command) || state.waiting?.includes(command) || !targetInfo) return false;
  if (!automatic) autoUpdateFailedVersion.delete(command);
  const name = agentName(command);
  const running = await runningSessionsOf(command);
  const current = get(agentUpdates);
  if (current.updating.includes(command) || current.waiting?.includes(command) || !updateFor(current, command)) return false;
  if (running || current.updating.length) {
    if (automatic) return false;
    agentUpdates.update(s => ({ ...s, waiting: [...(s.waiting ?? []), command] }));
    showToast(
      running
        ? `${name} is busy. The update runs once its open terminals close and its chats finish.`
        : `${name} is next. Another update is still installing.`,
      'info',
      6000,
    );
    const retry = async () => {
      if (get(agentUpdates).updating.length || await runningSessionsOf(command)) {
        setTimeout(retry, 2000);
        return;
      }
      agentUpdates.update(s => ({ ...s, waiting: s.waiting?.filter(c => c !== command) }));
      await installAgentUpdate(command);
    };
    setTimeout(retry, 2000);
    return false;
  }

  agentUpdates.update((s) => ({ ...s, updating: [...s.updating, command] }));
  let succeeded = false;
  try {
    const result = await invoke<{ package: string; from: string; to: string; warning?: string }>(
      'agent_update_install',
      { command },
    );
    if (command === 'antigravity-runtime' || command === 'agy') {
      await syncRuntime();
    }
    const changed = result.from !== result.to;
    autoUpdateFailedVersion.delete(command);
    succeeded = true;
    if (changed) {
      void refreshModelsAfterUpgrade(command);
      if (automatic) {
        agentUpdates.update((s) => ({
          ...s,
          lastAutoUpdated: { command, name, from: result.from, to: result.to, at: Date.now() },
        }));
      }
    }
    if (result.warning) {
      // The CLI moved but a companion (Codex's daemon) did not: say so, and
      // keep the toast up until it is read, since sessions still run the old one.
      const [summary, hint, ...raw] = result.warning.split('\n');
      showToast(summary, 'warning', 0, true, undefined, { hint, details: raw.join('\n') || undefined });
    } else if (changed) {
      showToast(
        automatic ? `${name} auto-updated to ${result.to}.` : `${name} updated to ${result.to}.`,
        'success',
        5000,
        true,
      );
    } else if (!automatic) {
      showToast(`${name} is already up to date (${result.to}).`, 'success', 5000, true);
    }
    agentUpdateNotices.update((n) => ({
      ...n,
      failures: n.failures.filter((f) => f.command !== command),
    }));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (automatic && targetInfo.latest) {
      autoUpdateFailedVersion.set(command, targetInfo.latest);
    }
    showToast(`${name} could not be updated. Details are in your inbox.`, 'error', 7000, true);
    agentUpdateNotices.update((n) => ({
      ...n,
      failures: [
        ...n.failures.filter((f) => f.command !== command),
        { id: `${UPDATE_ID_PREFIX}failed:${command}:${Date.now()}`, command, name, message, ts: Date.now() },
      ].slice(-20),
    }));
  } finally {
    agentUpdates.update((s) => ({ ...s, updating: s.updating.filter((c) => c !== command) }));
    await checkAgentUpdates(true);
  }
  return succeeded;
}

// ─── Inbox ───────────────────────────────────────────────────────────────────

export function isAgentUpdateEntry(id: string): boolean {
  return id.startsWith(UPDATE_ID_PREFIX);
}

/** The command an update entry is about, so the row can offer "Update now". */
export function commandOfUpdateEntry(id: string): string | null {
  if (!isAgentUpdateEntry(id)) return null;
  const rest = id.slice(UPDATE_ID_PREFIX.length);
  const parts = rest.startsWith('failed:') ? rest.slice('failed:'.length).split(':') : rest.split(':');
  return parts[0] || null;
}

/**
 * Inbox rows for the update notices. An "available" row lives exactly as long
 * as the update does: installing it, or a newer check finding nothing, removes
 * it. A failure row stays until it is cleared or a later attempt succeeds.
 */
export function agentUpdateInboxEntries(state: AgentUpdatesState, notices: NoticeState): InboxEntry[] {
  const read = new Set(notices.read);
  const cleared = new Set(notices.cleared);
  const entries: InboxEntry[] = [];
  for (const info of Object.values(state.byCommand)) {
    if (!info.updateAvailable) continue;
    const id = availableId(info);
    if (cleared.has(id)) continue;
    const updating = state.updating.includes(info.command);
    entries.push({
      id,
      kind: 'update',
      ts: notices.firstSeen[id] ?? state.lastCheckedAt,
      read: read.has(id),
      agentName: agentName(info.command),
      title: updating ? `Updating to ${info.latest}…` : `Update available: ${info.latest}`,
      body: `${info.package} ${info.installed} → ${info.latest}. Installs in the background; the agent is unavailable until it finishes.`,
      status: 'update',
      actionable: false,
      detail: {},
    });
  }
  for (const failure of notices.failures) {
    if (cleared.has(failure.id)) continue;
    const explained = explainError(failure.message, { subject: failure.name, action: 'update' });
    entries.push({
      id: failure.id,
      kind: 'update',
      ts: failure.ts,
      read: read.has(failure.id),
      agentName: failure.name,
      title: 'Update failed',
      body: explained.summary,
      status: 'failed',
      actionable: true,
      detail: { reason: failure.message, nextStep: explained.nextStep, technical: explained.details },
    });
  }
  return entries;
}

export function markAgentUpdateNoticesRead(ids: string[]): void {
  const mine = ids.filter(isAgentUpdateEntry);
  if (!mine.length) return;
  agentUpdateNotices.update((n) => ({ ...n, read: cap([...new Set([...n.read, ...mine])]) }));
}

export function clearAgentUpdateNotices(ids: string[]): void {
  const mine = ids.filter(isAgentUpdateEntry);
  if (!mine.length) return;
  agentUpdateNotices.update((n) => ({
    ...n,
    read: cap([...new Set([...n.read, ...mine])]),
    cleared: cap([...new Set([...n.cleared, ...mine])]),
    failures: n.failures.filter((f) => !mine.includes(f.id)),
  }));
}
