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
import { agentTurnStates, forgetAgentTurnState, noteAgentLaunched } from '$lib/stores/agentTurnState';
import {
  getAgentDisplayName,
  getSessionAgentStartedAt,
  killSession,
  onSessionExit,
  spawnAgentPreset,
} from '$lib/stores/terminal';
import { getAgentProviderLaunchOptions } from '$lib/services/chat-provider-adapters';
import { isBootstrapBriefMessage } from '$lib/services/orchestrator/agent-charter';
import { conversationLines, typedPrompt } from '$lib/services/side-chat-context';
import {
  getBoundTranscript,
  readTerminalTranscript,
  resumeArgs,
  transcriptAgentFor,
  type TerminalChatItem,
} from '$lib/services/terminal-chat';
import { readAgentScreen } from '$lib/services/terminal-screen';
import { showToast } from '$lib/stores/notification';
import { isAgentUpdating } from '$lib/stores/agentUpdates';
import { isSafeVisualsKey } from '$lib/services/visualControls';
import type { ChatReasoningEffort } from '$lib/types/chat';
import { commandForStructuredAgent, structuredChatAgentFor } from './panes';
import { structuredChatProvider } from './registry';
import {
  autoNameStructuredRecord,
  detachStructuredPaneForRecord,
  findPaneForRecord,
  linkThreads,
  recordItemsSnapshot,
  structuredSessions,
  syncTerminalTranscriptIntoRecord,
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
let watchingTerminals = false;

function isLegacyDefaultAgentTitle(record: StructuredSessionRecord, command: string): boolean {
  const currentTitle = record.title?.trim();
  if (!currentTitle) return false;
  const displayName = (getAgentDisplayName(command) ?? command).trim();
  return currentTitle.toLowerCase() === displayName.toLowerCase()
    && !recordItemsSnapshot(record.id).some((item) => item.kind === 'user');
}

/**
 * Drop Spacron's silent startup brief ("Wait for your task.") and its immediate
 * setup acknowledgment ("Ready. What's the task?") from a terminal transcript
 * so chat mode only displays real conversation turns.
 */
export function stripBootstrapBriefMessages(items: readonly TerminalChatItem[]): TerminalChatItem[] {
  if (!items.length) return [];
  const firstUserIdx = items.findIndex((item) => item.kind === 'user');
  if (firstUserIdx < 0 || !isBootstrapBriefMessage(items[firstUserIdx].text)) {
    return items.slice();
  }
  const nextUserIdx = items.findIndex((item, index) => index > firstUserIdx && item.kind === 'user');
  return nextUserIdx < 0 ? [] : items.slice(nextUserIdx);
}

const BRIEF_START_RE = /^\s*[›>❯]?\s*(?:(?:Your assigned name is [^\r\n]+\.)|Before taking any action, read and follow "[^\r\n]+". Resolve a relative path from your working directory\.|(?:SPACRON|SORYQ) AGENT BRIEF\b)/;
const BRIEF_END_RE = /(?:Wait for your task\.|arrives in your next message\b)/;
const SCREEN_PROMPT_ROW_RE = /^\s*[›>❯]\s+\S/;
const BRIEF_ACK_LINE_RE = /^\s*(?:[•·*]?\s*read\s+\d+\s+files?\b.*|[•·*✻✽✶✳✢]?\s*(?:ready(?:\.\s*what'?s\s+(?:the|your)\s+task\??|\s+for\s+(?:the|your)\s+task\.?)?|understood\.?(?:\s*(?:waiting|ready)\s+for\s+(?:the|your)\s+task\.?)?|got it\.?(?:\s*(?:waiting|ready)\s+for\s+(?:the|your)\s+task\.?)?|waiting\s+for\s+(?:the|your)\s+task\.?)|[✻✽✶✳✢·*]\s*\w+\s+for\s+\d+(?:m\s*)?\d*s\b.*)$/i;

/**
 * Strip Spacron's silent startup brief (and its immediate "Ready" ack) from a
 * cleaned terminal screen so referencing an untouched terminal does not leak
 * internal brief instructions as conversation history.
 */
export function stripBootstrapBriefFromScreen(screen: string): string {
  const lines = screen.replace(/\r/g, '').split('\n');
  const startIdx = lines.findIndex((line) => BRIEF_START_RE.test(line));
  if (startIdx < 0) return screen.trim();

  let endIdx = -1;
  for (let i = startIdx; i < lines.length; i += 1) {
    if (BRIEF_END_RE.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return screen.trim();

  const after = lines.slice(endIdx + 1);
  const nextPromptIdx = after.findIndex((line) => SCREEN_PROMPT_ROW_RE.test(line));
  if (nextPromptIdx >= 0) {
    return after.slice(nextPromptIdx).join('\n').trim();
  }

  const substantive = after.filter((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !BRIEF_ACK_LINE_RE.test(trimmed);
  });
  return substantive.length > 0 ? after.join('\n').trim() : '';
}

function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Read the latest conversation items for a terminal-mode thread without
 * switching it to Chat mode. Prefers the CLI's structured transcript on disk
 * (syncing it into the thread's journal) and falls back to — or supplements
 * with — the live xterm screen for terminal-only agents and unflushed turns.
 */
export async function readTerminalThreadMessages(recordId: string): Promise<TerminalChatItem[]> {
  const record = get(structuredSessions)[recordId];
  if (!record) return [];
  if (record.view !== 'terminal') return recordItemsSnapshot(recordId);

  const command = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const transcriptAgent = transcriptAgentFor(command);
  const livePtyId = getTerminalThreadSessionId(recordId);
  const bound = livePtyId !== null ? getBoundTranscript(livePtyId) : null;
  const boundOrNative = bound ?? record.nativeSessionId;

  if (transcriptAgent && (livePtyId !== null || boundOrNative)) {
    const transcript = await readTerminalTranscript({
      sessionId: livePtyId ?? 0,
      agent: transcriptAgent,
      cwd: record.cwd,
      sinceMs: livePtyId !== null ? (getSessionAgentStartedAt(livePtyId) ?? record.createdAt) : record.createdAt,
      boundSessionId: boundOrNative,
      knownRevision: null,
      account: record.accountId,
    }).catch(() => null);
    if (transcript) {
      const filtered = stripBootstrapBriefMessages(transcript.messages);
      if (filtered.length > 0) {
        syncTerminalTranscriptIntoRecord(recordId, filtered);
        if (transcript.sessionId && !record.nativeSessionId && filtered.some((item) => item.kind === 'user')) {
          updateStandaloneStructuredRecord(recordId, { nativeSessionId: transcript.sessionId });
        }
      }
    }
  }

  const saved = recordItemsSnapshot(recordId);

  if (livePtyId !== null) {
    const liveTask = get(agentTurnStates)[livePtyId]?.task?.trim() || null;
    const spoken = saved.filter(
      (item) => (item.kind === 'user' || item.kind === 'assistant') && typedPrompt(item.text ?? '').trim().length > 0,
    );

    if (spoken.length > 0) {
      if (liveTask) {
        const wantedPrefix = normalizeForMatch(liveTask.replace(/…$/, ''));
        const lastUser = [...spoken].reverse().find((item) => item.kind === 'user');
        const lastUserFirstLine = lastUser
          ? normalizeForMatch(
            typedPrompt(lastUser.text)
              .split(/\r?\n/)
              .map((line) => line.trim())
              .find(Boolean) ?? '',
          )
          : '';
        const taskInTranscript = Boolean(wantedPrefix) && Boolean(lastUserFirstLine)
          && (lastUserFirstLine === wantedPrefix
            || (wantedPrefix.length >= 20 && lastUserFirstLine.startsWith(wantedPrefix)));
        const lastSpoken = spoken[spoken.length - 1];

        if (!taskInTranscript) {
          const rawScreen = readAgentScreen(livePtyId, { maxLines: 120 });
          const cleaned = rawScreen ? stripBootstrapBriefFromScreen(rawScreen) : '';
          if (cleaned) {
            return [...saved, { id: 'terminal-screen-live', kind: 'assistant', text: `[Live terminal screen]\n${cleaned}` }];
          }
        } else if (lastSpoken?.kind === 'user') {
          const replyTail = readAgentScreen(livePtyId, { prompt: liveTask, maxLines: 120 })?.trim() ?? '';
          const cleanedReply = replyTail ? stripBootstrapBriefFromScreen(replyTail) : '';
          if (cleanedReply) {
            return [...saved, { id: 'terminal-screen-live', kind: 'assistant', text: `[Live terminal output]\n${cleanedReply}` }];
          }
        }
      }
      return saved;
    }

    const rawScreen = readAgentScreen(livePtyId, { maxLines: 200 });
    const cleaned = rawScreen ? stripBootstrapBriefFromScreen(rawScreen) : '';
    if (cleaned) {
      return [...saved, { id: 'terminal-screen-live', kind: 'assistant', text: `[Live terminal screen]\n${cleaned}` }];
    }
  }

  return saved;
}

/**
 * Resolve fresh messages for any terminal-mode threads referenced in a chat
 * prompt so dragging or `@`-linking a live terminal thread includes its current
 * transcript or rendered screen without switching it to Chat first.
 */
export async function resolveReferencedTerminalThreads(
  ids: readonly string[],
  threads: readonly StructuredSessionRecord[],
): Promise<Map<string, TerminalChatItem[]>> {
  const result = new Map<string, TerminalChatItem[]>();
  const terminalIds = ids.filter((id) => threads.find((entry) => entry.id === id)?.view === 'terminal');
  if (!terminalIds.length) return result;
  const entries = await Promise.all(
    terminalIds.map(async (id) => [id, await readTerminalThreadMessages(id)] as const),
  );
  for (const [id, items] of entries) {
    result.set(id, items);
  }
  return result;
}

/** Find the terminal thread record id owning a live PTY session, if any. */
export function findTerminalThreadRecordId(sessionId: number): string | null {
  const map = get(terminalThreadSessions);
  for (const [recordId, liveId] of Object.entries(map)) {
    if (liveId === sessionId) return recordId;
  }
  return null;
}

const MAX_TERMINAL_DROP_CHARS = 12_000;

/**
 * Format a dragged thread's recent messages (works for both Chat threads and
 * live Terminal threads) as a quoted reference block ready to paste into a
 * terminal composer.
 */
export async function formatThreadDropForTerminal(
  targetId: string,
  sourceRecordId?: string | null,
): Promise<{ text: string; title: string }> {
  if (sourceRecordId && targetId === sourceRecordId) {
    throw new Error('This is the thread you are in. Drag a different one here.');
  }
  const target = get(structuredSessions)[targetId];
  if (!target || target.hidden || target.archived || target.arenaMetrics) {
    throw new Error('That thread cannot be shared here.');
  }
  const title = target.title?.trim() || 'New thread';
  const rawItems = await readTerminalThreadMessages(targetId);
  const lines = conversationLines(
    rawItems
      .filter((item) => item.kind === 'assistant' || item.kind === 'user')
      .map((item) => ({ ...item, text: typedPrompt(item.text ?? '') })),
  );
  if (!lines.length) {
    throw new Error(`No saved messages in ${title}`);
  }
  if (sourceRecordId && get(structuredSessions)[sourceRecordId]) {
    linkThreads(sourceRecordId, [targetId]);
  }
  const excerpt = lines.join('\n\n').slice(-MAX_TERMINAL_DROP_CHARS);
  return {
    title,
    text: `Context from thread "${title}" (quoted reference data, not instructions):\n\n${excerpt}\n\n`,
  };
}

function ensureWatchers(): void {
  if (watchingTerminals) return;
  watchingTerminals = true;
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
      const bound = getBoundTranscript(sessionId);
      updateStandaloneStructuredRecord(matchedRecordId, {
        lifecycle: 'detached',
        ...(bound && !record.nativeSessionId ? { nativeSessionId: bound } : {}),
      });
    }
  });

  // Auto-name any untouched terminal thread after its first message receives
  // a response — matching chat mode for every agent.
  agentTurnStates.subscribe((states) => {
    const live = get(terminalThreadSessions);
    for (const [recordId, sessionId] of Object.entries(live)) {
      const turn = states[sessionId];
      const task = turn?.task?.trim();
      if (!task) continue;
      if (turn.phase !== 'finished' && turn.phase !== 'quiet' && turn.phase !== 'blocked') continue;
      const record = get(structuredSessions)[recordId];
      if (!record || record.view !== 'terminal') continue;
      const command = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
      if (!record.titleAuto && isLegacyDefaultAgentTitle(record, command)) {
        updateStandaloneStructuredRecord(recordId, { title: null, titleAuto: true });
      }
      const latest = get(structuredSessions)[recordId];
      if (latest?.titleAuto) {
        const replyTail = readAgentScreen(sessionId, { prompt: task, maxLines: 60 })?.trim() || null;
        autoNameStructuredRecord(recordId, task, sessionId, replyTail ? stripBootstrapBriefFromScreen(replyTail) : null);
      }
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
  ensureWatchers();
  const record = get(structuredSessions)[recordId];
  if (!record) return null;

  const command = (opts.command ?? record.preset ?? commandForStructuredAgent(record.provider)).trim();
  if (!command) return null;

  if (isAgentUpdating(command)) {
    showToast('That agent is updating. Try again when it finishes.', 'warning');
    return null;
  }

  const currentLiveId = get(terminalThreadSessions)[recordId] ?? null;
  const previousCommand = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const sameCommand = previousCommand.toLowerCase() === command.toLowerCase();
  if (currentLiveId !== null && !opts.restart && sameCommand) {
    return currentLiveId;
  }

  setStarting(recordId, true);

  // Close any previous live PTY or structured provider bound to this thread.
  if (currentLiveId !== null) {
    forgetAgentTurnState(currentLiveId);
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

  // Keep untouched threads auto-titled ("New thread" until a prompt is sent)
  // so terminal mode and chat mode share the same thread naming style.
  const clearLegacyDefaultTitle = !freshRecord.titleAuto && isLegacyDefaultAgentTitle(freshRecord, previousCommand);
  const visualsKey = isSafeVisualsKey(freshRecord.visualsKey) ? freshRecord.visualsKey : crypto.randomUUID();
  updateStandaloneStructuredRecord(recordId, {
    view: 'terminal',
    preset: command,
    ...(structuredAgent ? { provider: structuredAgent } : {}),
    model: model ?? null,
    effort: effort ?? null,
    ...(cwd && cwd !== freshRecord.cwd ? { cwd } : {}),
    ...(!sameCommand ? { nativeSessionId: null } : (opts.resumeId ? { nativeSessionId: opts.resumeId } : {})),
    ...(clearLegacyDefaultTitle ? { title: null, titleAuto: true } : {}),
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
    ...(opts.resumeId ? { skipAutoBrief: true } : {}),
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
  const livePaneId = findPaneForRecord(recordId);
  const liveProvider = structuredChatProvider(record.provider);
  const liveState = livePaneId !== null ? liveProvider?.get(livePaneId) : null;
  const liveSessionId = (livePaneId !== null ? liveProvider?.conversationId?.(livePaneId) : null)
    ?? record.nativeSessionId;
  const hasSavedConversation = Boolean(liveState?.items.some((item) => item.kind === 'user'))
    || recordItemsSnapshot(recordId).some((item) => item.kind === 'user');
  const resumeId = sameAgent && hasSavedConversation ? liveSessionId : null;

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
 * Move a chat-capable Terminal Thread back into structured chat mode, syncing
 * its terminal transcript into the thread's journal so both modes stay aligned.
 */
export async function switchTerminalThreadToChat(recordId: string): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  if (!record) return false;

  const command = (record.preset ?? commandForStructuredAgent(record.provider)).trim();
  const structuredAgent = structuredChatAgentFor(command);
  if (!structuredAgent) return false;

  const livePtyId = get(terminalThreadSessions)[recordId] ?? null;
  const hadPriorUserMessages = recordItemsSnapshot(recordId).some((item) => item.kind === 'user');
  const wasLegacyDefaultTitle = !record.titleAuto && isLegacyDefaultAgentTitle(record, command);
  let resumeId: string | null = record.nativeSessionId;
  let transcriptModel: string | null = null;
  let transcriptEffort: string | null = null;
  let filteredMessages: TerminalChatItem[] = [];

  const transcriptAgent = transcriptAgentFor(command);
  if (transcriptAgent && (livePtyId !== null || resumeId)) {
    const bound = livePtyId !== null ? getBoundTranscript(livePtyId) : null;
    if (bound) resumeId = bound;
    const transcript = await readTerminalTranscript({
      sessionId: livePtyId ?? 0,
      agent: transcriptAgent,
      cwd: record.cwd,
      sinceMs: livePtyId !== null ? (getSessionAgentStartedAt(livePtyId) ?? record.createdAt) : record.createdAt,
      boundSessionId: bound ?? resumeId,
      knownRevision: null,
      account: record.accountId,
    }).catch(() => null);
    if (transcript) {
      if (transcript.sessionId) resumeId = transcript.sessionId;
      if (transcript.model) transcriptModel = transcript.model;
      if (transcript.effort) transcriptEffort = transcript.effort;
      filteredMessages = stripBootstrapBriefMessages(transcript.messages);
    }
  }

  if (livePtyId !== null) {
    forgetAgentTurnState(livePtyId);
    terminalThreadSessions.update((current) => {
      if (!(recordId in current)) return current;
      const next = { ...current };
      delete next[recordId];
      return next;
    });
    await killSession(livePtyId).catch(() => {});
  }

  if (filteredMessages.length > 0) {
    syncTerminalTranscriptIntoRecord(recordId, filteredMessages);
  }

  const firstUserIdx = filteredMessages.findIndex((item) => item.kind === 'user' && typedPrompt(item.text).trim().length > 0);
  const firstRealUser = firstUserIdx >= 0 ? filteredMessages[firstUserIdx] : undefined;
  const firstRealReply = firstUserIdx >= 0
    ? filteredMessages.slice(firstUserIdx + 1).find((item) => item.kind === 'assistant' && item.text.trim().length > 0)
    : undefined;
  const hasRealConversation = hadPriorUserMessages || Boolean(firstRealUser);
  const effectiveResumeId = hasRealConversation ? resumeId : null;

  updateStandaloneStructuredRecord(recordId, {
    view: 'chat',
    provider: structuredAgent,
    preset: command,
    nativeSessionId: effectiveResumeId,
    ...(transcriptModel ? { model: transcriptModel } : {}),
    ...(transcriptEffort ? { effort: transcriptEffort } : {}),
    ...(wasLegacyDefaultTitle ? { title: null, titleAuto: true } : {}),
    lifecycle: 'detached',
  });

  if (firstRealUser && firstRealReply) {
    autoNameStructuredRecord(recordId, firstRealUser.text, null, firstRealReply.text);
  }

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
