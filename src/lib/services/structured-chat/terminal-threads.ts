/**
 * Terminal-backed threads hosted inside the unified thread UI.
 *
 * A thread (`StructuredSessionRecord`) with `view === 'terminal'` runs a real
 * CLI agent inside a `threadHosted` PTY session rather than a structured-chat
 * protocol process. This lets terminal-only agents (Aider, Cline, Factory
 * Droid, custom non-ACP CLIs, …) — as well as chat-capable agents when the
 * user prefers their native TUI — live as first-class threads alongside
 * structured chats, sharing the sidebar list, worktrees, merge actions, and
 * right-drawer tools.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { useStore } from '$lib/react/useStore';
import { forgetAgentTurnState, noteAgentLaunched } from '$lib/stores/agentTurnState';
import {
  getAgentDisplayName,
  getSessionAgentStartedAt,
  killSession,
  onSessionExit,
  spawnAgentPreset,
} from '$lib/stores/terminal';
import { getAgentProviderLaunchOptions } from '$lib/services/chat-provider-adapters';
import {
  getBoundTranscript,
  readTerminalTranscript,
  resumeArgs,
  transcriptAgentFor,
} from '$lib/services/terminal-chat';
import { showToast } from '$lib/stores/notification';
import { isAgentUpdating } from '$lib/stores/agentUpdates';
import { isSafeVisualsKey } from '$lib/services/visualControls';
import type { ChatReasoningEffort } from '$lib/types/chat';
import { commandForStructuredAgent, structuredChatAgentFor } from './panes';
import {
  detachStructuredPaneForRecord,
  hasStandaloneConversation,
  structuredSessions,
  updateStandaloneStructuredRecord,
  type StructuredSessionRecord,
} from './session-store';
import {
  ensureStandaloneRecordStarted,
  ensureStandaloneWorkspaceCwd,
  hydrateStandaloneVirtualPane,
} from './standalone-structured';

/** Map of thread record id -> currently live PTY session id. */
export const terminalThreadSessions = writable<Record<string, number>>({});

/** Map of thread record id -> true while its PTY is spawning. */
export const terminalThreadStarting = writable<Record<string, boolean>>({});

const pendingLaunches = new Map<string, Promise<number | null>>();
let watchingExits = false;

function ensureExitWatcher(): void {
  if (watchingExits) return;
  watchingExits = true;
  onSessionExit(({ sessionId }) => {
    const map = get(terminalThreadSessions);
    let matchedRecordId: string | null = null;
    for (const [recordId, liveId] of Object.entries(map)) {
      if (liveId === sessionId) {
        matchedRecordId = recordId;
        break;
      }
    }
    if (!matchedRecordId) return;
    forgetAgentTurnState(sessionId);
    terminalThreadSessions.update((current) => {
      if (current[matchedRecordId!] !== sessionId) return current;
      const next = { ...current };
      delete next[matchedRecordId!];
      return next;
    });
    const record = get(structuredSessions)[matchedRecordId];
    if (record && record.view === 'terminal') {
      updateStandaloneStructuredRecord(matchedRecordId, { lifecycle: 'detached' });
    }
  });
}

export function isTerminalThread(record: Pick<StructuredSessionRecord, 'view'> | null | undefined): boolean {
  return record?.view === 'terminal';
}

export function getTerminalThreadSessionId(recordId: string): number | null {
  return get(terminalThreadSessions)[recordId] ?? null;
}

export function useTerminalThreadSessionId(recordId: string | null | undefined): number | null {
  const map = useStore(terminalThreadSessions);
  return recordId ? map[recordId] ?? null : null;
}

export function useTerminalThreadStarting(recordId: string | null | undefined): boolean {
  const map = useStore(terminalThreadStarting);
  return recordId ? Boolean(map[recordId]) : false;
}

/** Whether a terminal thread's agent also supports structured chat. */
export function canSwitchTerminalThreadToChat(record: Pick<StructuredSessionRecord, 'preset'> | null | undefined): boolean {
  const command = record?.preset?.trim();
  if (!command) return false;
  return Boolean(structuredChatAgentFor(command));
}

function setStarting(recordId: string, starting: boolean): void {
  terminalThreadStarting.update((current) => {
    if (Boolean(current[recordId]) === starting) return current;
    const next = { ...current };
    if (starting) next[recordId] = true;
    else delete next[recordId];
    return next;
  });
}

function resumeFlagsForCommand(command: string, resumeId: string | null | undefined): string {
  if (!resumeId) return '';
  const agent = transcriptAgentFor(command);
  return agent ? resumeArgs(agent, resumeId) : '';
}

export interface LaunchTerminalThreadOptions {
  command?: string;
  model?: string | null;
  effort?: string | null;
  cwd?: string;
  resumeId?: string | null;
  restart?: boolean;
}

/**
 * Launch (or relaunch) a CLI agent inside a thread-hosted PTY for `recordId`.
 */
export async function launchTerminalThread(
  recordId: string,
  opts: LaunchTerminalThreadOptions = {},
): Promise<number | null> {
  const existingLaunch = pendingLaunches.get(recordId);
  if (existingLaunch) return existingLaunch;

  const task = launchTerminalThreadInternal(recordId, opts).catch((error: unknown) => {
    // A throw here used to vanish (the Relaunch button ignores the result), so
    // the button looked dead. Say what went wrong and leave the thread failed.
    console.error('Terminal thread launch failed:', error);
    updateStandaloneStructuredRecord(recordId, { lifecycle: 'failed' });
    showToast(`Couldn't relaunch the terminal: ${error instanceof Error ? error.message : String(error)}`, 'error', 10000);
    return null;
  }).finally(() => {
    pendingLaunches.delete(recordId);
    setStarting(recordId, false);
  });
  pendingLaunches.set(recordId, task);
  return task;
}

async function launchTerminalThreadInternal(
  recordId: string,
  opts: LaunchTerminalThreadOptions,
): Promise<number | null> {
  ensureExitWatcher();
  const record = get(structuredSessions)[recordId];
  if (!record) return null;

  const command = (opts.command ?? record.preset ?? commandForStructuredAgent(record.provider)).trim();
  if (!command) return null;

  if (isAgentUpdating(command)) {
    showToast('That agent is updating. Try again when it finishes.', 'warning');
    return null;
  }

  const currentLiveId = get(terminalThreadSessions)[recordId] ?? null;
  const sameCommand = (record.preset ?? '').trim().toLowerCase() === command.toLowerCase();
  if (currentLiveId !== null && !opts.restart && sameCommand) {
    return currentLiveId;
  }

  setStarting(recordId, true);

  // Close any previous live PTY or structured provider bound to this thread.
  if (currentLiveId !== null) {
    terminalThreadSessions.update((current) => {
      const next = { ...current };
      delete next[recordId];
      return next;
    });
    await killSession(currentLiveId).catch(() => {});
  }
  await detachStructuredPaneForRecord(recordId);

  let cwd = opts.cwd ?? record.cwd;
  if (record.standalone && (!cwd || cwd === '.')) {
    cwd = await ensureStandaloneWorkspaceCwd(recordId, getAgentDisplayName(command) ?? command);
  }
  const freshRecord = get(structuredSessions)[recordId] ?? record;
  const owningProjectId = freshRecord.projectId
    ?? (freshRecord.standaloneWorkspaceId ? `standalone:${freshRecord.standaloneWorkspaceId}` : `standalone:${recordId}`);

  const model = opts.model !== undefined ? opts.model : freshRecord.model;
  const effort = opts.effort !== undefined ? opts.effort : freshRecord.effort;
  const structuredAgent = structuredChatAgentFor(command);
  const displayName = getAgentDisplayName(command) ?? command;

  // Name untouched threads after the CLI so the sidebar row reads cleanly.
  const keepTitle = Boolean(freshRecord.title?.trim()) && !freshRecord.titleAuto;
  const visualsKey = isSafeVisualsKey(freshRecord.visualsKey) ? freshRecord.visualsKey : crypto.randomUUID();
  updateStandaloneStructuredRecord(recordId, {
    view: 'terminal',
    preset: command,
    ...(structuredAgent ? { provider: structuredAgent } : {}),
    model: model ?? null,
    effort: effort ?? null,
    ...(cwd && cwd !== freshRecord.cwd ? { cwd } : {}),
    ...(!keepTitle ? { title: displayName, titleAuto: false } : {}),
    ...(freshRecord.visualsKey !== visualsKey ? { visualsKey } : {}),
    settledAt: null,
    snoozedUntil: null,
    lastCompletedAt: null,
    lifecycle: 'starting',
  });

  const launch = getAgentProviderLaunchOptions(command, {
    model: model ?? null,
    reasoningEffort: (effort as ChatReasoningEffort | null) ?? 'default',
  });
  const resumeFlag = resumeFlagsForCommand(command, opts.resumeId);
  const runtimeArgs = [launch.runtimeArgs, resumeFlag].filter(Boolean).join(' ') || undefined;

  const sessionId = await spawnAgentPreset(command, cwd, {
    activate: false,
    projectId: owningProjectId,
    runtimeArgs,
    accountId: freshRecord.accountId,
    threadHosted: true,
    visualsKey,
  });

  if (sessionId === null) {
    updateStandaloneStructuredRecord(recordId, { lifecycle: 'failed' });
    showToast(`Couldn't start ${displayName} in terminal.`, 'error');
    return null;
  }

  noteAgentLaunched(sessionId);
  terminalThreadSessions.update((current) => ({ ...current, [recordId]: sessionId }));
  updateStandaloneStructuredRecord(recordId, { lifecycle: 'ready' });
  return sessionId;
}

/**
 * Convert a structured chat thread (or fresh draft) into a Terminal Thread.
 * When staying on the same chat-capable agent with an existing native session,
 * resumes that conversation in the CLI so context carries over.
 */
export async function switchThreadToTerminal(
  recordId: string,
  opts: { command?: string; model?: string | null; effort?: string | null; cwd?: string } = {},
): Promise<number | null> {
  const record = get(structuredSessions)[recordId];
  if (!record) return null;

  const targetCommand = (opts.command ?? record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const currentCommand = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const sameAgent = targetCommand.toLowerCase() === currentCommand.toLowerCase();
  const resumeId = sameAgent && hasStandaloneConversation(record) ? record.nativeSessionId : null;

  return launchTerminalThread(recordId, {
    command: targetCommand,
    model: opts.model !== undefined ? opts.model : (sameAgent ? record.model : null),
    effort: opts.effort !== undefined ? opts.effort : (sameAgent ? record.effort : null),
    cwd: opts.cwd,
    resumeId,
    restart: true,
  });
}

/**
 * Move a chat-capable Terminal Thread back into structured chat mode.
 */
export async function switchTerminalThreadToChat(recordId: string): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  if (!record) return false;

  const command = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const structuredAgent = structuredChatAgentFor(command);
  if (!structuredAgent) return false;

  const livePtyId = get(terminalThreadSessions)[recordId] ?? null;
  let resumeId: string | null = record.nativeSessionId;

  if (livePtyId !== null) {
    const transcriptAgent = transcriptAgentFor(command);
    if (transcriptAgent) {
      const bound = getBoundTranscript(livePtyId);
      if (bound) {
        resumeId = bound;
      } else {
        const transcript = await readTerminalTranscript({
          sessionId: livePtyId,
          agent: transcriptAgent,
          cwd: record.cwd,
          sinceMs: getSessionAgentStartedAt(livePtyId) ?? record.createdAt,
          boundSessionId: null,
          knownRevision: null,
        }).catch(() => null);
        if (transcript?.sessionId) resumeId = transcript.sessionId;
      }
    }
    terminalThreadSessions.update((current) => {
      if (!(recordId in current)) return current;
      const next = { ...current };
      delete next[recordId];
      return next;
    });
    await killSession(livePtyId).catch(() => {});
  }

  updateStandaloneStructuredRecord(recordId, {
    view: 'chat',
    provider: structuredAgent,
    preset: command,
    nativeSessionId: resumeId,
    lifecycle: 'detached',
  });

  await hydrateStandaloneVirtualPane(recordId);
  void ensureStandaloneRecordStarted(recordId).catch(() => {});
  return true;
}

/** Stop a running Terminal Thread's PTY without deleting the thread record. */
export async function stopTerminalThread(recordId: string): Promise<void> {
  const livePtyId = get(terminalThreadSessions)[recordId] ?? null;
  if (livePtyId === null) return;
  forgetAgentTurnState(livePtyId);
  terminalThreadSessions.update((current) => {
    if (!(recordId in current)) return current;
    const next = { ...current };
    delete next[recordId];
    return next;
  });
  await killSession(livePtyId).catch(() => {});
  const record = get(structuredSessions)[recordId];
  if (record && record.view === 'terminal') {
    updateStandaloneStructuredRecord(recordId, { lifecycle: 'detached' });
  }
}

export function __resetTerminalThreadsForTests(): void {
  terminalThreadSessions.set({});
  terminalThreadStarting.set({});
  pendingLaunches.clear();
}
