import { phoneAttachments } from './phone-attachments';
import { mergePhoneChat, phoneChatDetails, phoneChatWorktree, setPhoneChatWorkspace, updatePhoneChat } from './phone-chat-actions';
import { PHONE_MESSAGE_LIMIT, phoneCanRevise, revisePhoneChat } from './phone-chat-revise';
import { previousChatAgents } from './structured-chat/previous-chat-agents';
import { visibleSwitches } from './structured-chat/visible-switches';
import {
  cancelWorkflowRun,
  getIssueDetails,
  getPullRequestChecks,
  getPullRequestDetails,
  getPullRequestFiles,
  getWorkflowJobLog,
  getWorkflowRunJobs,
  listIssues,
  listPullRequests,
  listWorkflowRuns,
  rerunWorkflow,
  workItemsLoadError,
} from './work-items';
import { favouriteAgentCommands } from '$lib/stores/agentFavourites';
import { acpDisabledCommands, acpExplicitCommands, acpRegistryEnabled, acpCommandOverrides, discoveredAcpCommands } from '$lib/stores/acpRegistry';
import { allAnswered, type AskAnswer, type AskQuestion } from './structured-chat/ask';
import type { StructuredApproval } from './structured-chat/codex-session';
import { extractTextQuestions, stripTextAskBlock, trailingAssistantTextAsk } from './structured-chat/text-questions';
import { structuredVisualsSpot } from './structured-chat/visuals';
import { imageDataUrlsFor, savedImageRef, withoutImageMarker } from './structured-chat/attachments';
import { mediaByItem, type ChatMediaRef } from './chat-media';
/**
 * Renderer side of the phone link. The Electron main process owns the socket;
 * this answers the allowlisted requests it forwards and pushes live changes.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isElectronRuntime } from '$lib/platform/bridge';
import { get } from '$lib/stores/storeCompat';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import { allProjectSessions, getAgentDisplayName, getSessionOutputLength, getSessionOutputProduced, getSessionOutputTail, getTerminalGeometry, sessions, writeToSession } from '$lib/stores/terminal';
import { getPresetRuns, filterInstalledAgents } from '$lib/stores/runs';
import { customAgents } from '$lib/stores/customAgents';
import { quickSpawnAgent } from '$lib/services/quick-spawn';
import { isDeepSeekHarness } from '$lib/services/deepseek-harness';
import { REASONING_LABELS } from '$lib/services/orchestrator/reasoning-levels';
import { commandForStructuredAgent, structuredChatPanes, structuredChatUnread } from '$lib/services/structured-chat/panes';
import { usageContinueAt } from '$lib/services/structured-chat/usage-continue';
import { tasks, type Task } from '$lib/stores/tasks';
import { readProjectState } from '$lib/services/project-state';
import { haveAgentDetection, installedAgentCommands, usageState } from '$lib/stores/usage';
import { automationSnapshot } from '$lib/services/automations/automations';
import { isSafeVisualsKey, readControls, saveControls, visualKey, visualsKeyFromSpot } from './visualControls';
import { secureOutgoing } from '$lib/services/pasted-keys';
import { botKeyTarget, botVisualFolder, botVisualSpot, attachToBot, attachmentPreview, bots, botHostState, agentProgram, botAgents, connectorChoices, deleteBotChat, fetchBotLog, hiddenBotIds, LOCAL_HOST, refreshBotState, runsFor, saveBot, sendBotMessage, setBotAvatar, setBotHidden, stopBotRun, unhideAllBots, validAvatar, visibleBots } from '$lib/services/bots/bots';
import { botGroups, clearGroup, deleteGroup, refreshGroups, saveGroup, sendGroupMessage } from '$lib/services/bots/groups';
import { botChats, botTimeline, splitChats, startNextBotChat } from '$lib/services/bots/botChats';
import { botChatReply } from '$lib/services/bots/botVisuals';
import { botMediaProviders } from '$lib/services/media-generation';
import { freshLiveAgentProviderModels, liveAgentModelsVersion } from '$lib/services/live-agent-models';
import { addCustomAgentModel, customModelsForAgent, hasCustomModel, mergeCustomAgentModels, removeCustomAgentModel } from '$lib/services/custom-agent-models';
import { buildSecretAgentPrompt, maskSecretValue, parseSecretCommand, storeMaskedSecret } from '$lib/services/secret-redaction';
import { backgroundCompactByPane, canBackgroundCompact, cancelQueuedBackgroundCompact, formatCompactSavings, getBackgroundCompact, startBackgroundCompact } from '$lib/services/structured-chat/background-compact';
import { subscribeAllMcpSubagents } from '$lib/services/structured-chat/mcp-subagents';
import { verifyTurnCheckpoint } from '$lib/services/structured-chat/turn-checkpoints';
import { BOT_SPEECH_ENGINES, isLocalSpeechEngine } from '$lib/stores/readAloud';
import { stripFollowUp, stripFollowUpItems } from '$lib/services/follow-up-suggestions';
import { typedPrompt, waitingPaneContext } from '$lib/services/side-chat-context';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import { fileChangesFor, isCommandTool, latestTodos, shouldShowTodoDock, withContext } from '$lib/services/terminal-chat-rich';
import { DEFAULT_AVATAR } from '$lib/services/bots/avatars';
import { onAgentLogoReady } from '$lib/components/shared/useAgentBrand';
import { agentBrandKey } from '$lib/components/shared/agentBrands';
import { PROJECT_EMOJIS, PROJECT_SVG_ICONS } from '$lib/components/shared/ProjectIcons';
import { allProjectSettings, projectIconFor, setProjectIcon } from '$lib/stores/projectSettings';
import { findPaneForRecord, isChatDeleting, listStandaloneStructuredRecords, listStructuredSessions, recordForPane, recordItemsSnapshot, reopenLatestClosedChat, retargetStandaloneRecord, rewindStructuredSessionDetailed, structuredSessionHistory, structuredSessions, subscribeStructuredEvents, switchStructuredAgent, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { getStructuredAgentEntries, getTerminalAgentEntries, loadStructuredAgentModels, resolveStructuredAgentModels, STRUCTURED_AGENT_DEFS } from '$lib/services/structured-chat/agent-catalog';
import { canSwitchTerminalThreadToChat, getTerminalThreadSessionId, launchTerminalThread, switchTerminalThreadToChat, switchThreadToTerminal, terminalThreadSessions } from '$lib/services/structured-chat/terminal-threads';
import { answerStructuredSubagent, cancelStructuredSubagent, getStructuredSubagents, answerStructuredChatApproval, getStructuredChat, subscribeStructuredChat, interruptStructuredChat, sendStructuredChat } from '$lib/services/structured-chat/registry';
import { createDraftStandaloneStructuredChat, createProjectListChat, ensureStandaloneRecordStarted, removeStandaloneStructuredChat, sendStandaloneStructuredMessage, switchStandaloneStructuredAgent } from '$lib/services/structured-chat/standalone-structured';
import { judgeEvidence, requestAgentVerdict, supportsJudge } from '$lib/services/arena-judge';
import { rankCompetitor, renameArenaRun, arenaChatErrors, arenaHistory, arenaSending, arenaState, deleteArenaChats, preloadArenaHistory, startArenaRun, type ArenaAgentSelection, type ArenaCompetitor, type ArenaPlacement, type ArenaRun } from '$lib/stores/agentArena';
import { arenaHistoryId } from '$lib/services/arena-project';
import { getStructuredPaneAgentName } from '$lib/services/structured-chat/notifications';
import { openProjectByPath, projects, reorderRecentWorkspaces, reorderWorkspaceProject } from '$lib/stores/workspace';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';
import { projectConfigFor } from '$lib/stores/projectSettings';
import { applyProjectPrefs, HIDDEN_PROJECTS_KEY, loadPathSet, PINNED_PROJECTS_KEY } from '$lib/components/workspace/projectListPrefs';
import { normalizeProjectPath } from '$lib/utils/paths';
import { closeProjectListChat, projectListChat, selectedStandaloneChatId, showStandaloneStructuredChat, standaloneChatOpen, startStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { openNextProjectChat } from '$lib/stores/defaultChat';
import { activeConnection, remoteTarget } from '$lib/stores/remoteWorkspace';
import { backendInvokeRemote, lastRemoteEventSeq, onRemoteEvent } from '$lib/services/pty-bridge-remote';
import { structuredChatProvider } from '$lib/services/structured-chat/registry';
import { agentAutoUpdateOnIdle, awaySummaryEnabled, backgroundAutoCompact, chatAutoAnswerInline, customAgentModels, mcpServers } from '$lib/stores/settings';
import { agentUpdates } from '$lib/stores/agentUpdates';
import { savedPrompts } from '$lib/stores/savedPrompts';

export interface PhoneAgentStatus {
  sessionId: number;
  projectId: string | null;
  name: string;
  brand?: string;
  phase: string;
  since: number | null;
  task: string | null;
  running: boolean;
}

export function snapshotAgentStatus(): PhoneAgentStatus[] {
  const turns = get(agentTurnStates);
  return get(sessions)
    .filter((s) => !s.hidden)
    .map((s) => {
      const turn = turns[s.id];
      return {
        sessionId: s.id,
        projectId: s.projectId ?? null,
        name: s.agentName || s.paneTitle || s.title,
        brand: agentBrandKey(s.agentPreset ?? '', s.agentName || s.paneTitle || s.title) ?? undefined,
        phase: turn?.phase ?? 'idle',
        since: turn?.since ?? null,
        task: turn?.task ?? s.taskSummary ?? null,
        running: s.isRunning,
      };
    });
}

const MAX_ITEMS = 200;
const PROJECT_ICON_CHOICES = new Set<string>([...PROJECT_EMOJIS, ...PROJECT_SVG_ICONS.map(({ id }) => id)]);
const phoneChatWrites = new Set<string>();
const phoneTerminalLaunches = new Set<string>();
/** Terminals a phone opened to watch a background task; their owner may be no open project. */
const phoneTaskTerminals = new Set<number>();

export interface PhoneQueuedSummary {
  id: string;
  text: string;
}
type PhoneQueuedChatItem = { id: string; text: string; images: string[]; display: string };
type PhoneQueuedBotItem = { id: string; text: string; attachments: string[]; display: string };
const phoneChatQueues = new Map<string, PhoneQueuedChatItem[]>();
const phoneBotQueues = new Map<string, PhoneQueuedBotItem[]>();
const chatDrainTimers = new Map<string, ReturnType<typeof setTimeout>>();
const botDrainTimers = new Map<string, ReturnType<typeof setTimeout>>();
let phoneQueueSeq = 0;
let notifyChanged: (scope: string) => void = () => {};
let botRunPoller: ReturnType<typeof setInterval> | null = null;

function listPhoneChatQueue(recordId: string): PhoneQueuedSummary[] {
  return (phoneChatQueues.get(recordId) ?? []).map(({ id, display }) => ({ id, text: display }));
}

function listPhoneBotQueue(botId: string): PhoneQueuedSummary[] {
  return (phoneBotQueues.get(botId) ?? []).map(({ id, display }) => ({ id, text: display }));
}

function enqueuePhoneChat(recordId: string, item: Omit<PhoneQueuedChatItem, 'id'>): PhoneQueuedSummary[] {
  const next: PhoneQueuedChatItem = { ...item, id: `cq-${++phoneQueueSeq}` };
  phoneChatQueues.set(recordId, [...(phoneChatQueues.get(recordId) ?? []), next]);
  notifyChanged('thread');
  notifyChanged('chats');
  scheduleChatQueueDrain(recordId);
  return listPhoneChatQueue(recordId);
}

function removePhoneChatQueued(recordId: string, queueId: string): PhoneQueuedSummary[] {
  const list = (phoneChatQueues.get(recordId) ?? []).filter((item) => item.id !== queueId);
  if (list.length) phoneChatQueues.set(recordId, list);
  else phoneChatQueues.delete(recordId);
  notifyChanged('thread');
  return listPhoneChatQueue(recordId);
}

function enqueuePhoneBot(botId: string, item: Omit<PhoneQueuedBotItem, 'id'>): PhoneQueuedSummary[] {
  const next: PhoneQueuedBotItem = { ...item, id: `bq-${++phoneQueueSeq}` };
  phoneBotQueues.set(botId, [...(phoneBotQueues.get(botId) ?? []), next]);
  notifyChanged('bots');
  ensureBotRunPoller();
  return listPhoneBotQueue(botId);
}

function removePhoneBotQueued(botId: string, queueId: string): PhoneQueuedSummary[] {
  const list = (phoneBotQueues.get(botId) ?? []).filter((item) => item.id !== queueId);
  if (list.length) phoneBotQueues.set(botId, list);
  else phoneBotQueues.delete(botId);
  notifyChanged('bots');
  return listPhoneBotQueue(botId);
}

function scheduleChatQueueDrain(recordId: string): void {
  const queue = phoneChatQueues.get(recordId);
  if (!queue?.length || chatDrainTimers.has(recordId)) return;
  let record: StructuredSessionRecord;
  try { record = phoneChat(recordId); } catch { phoneChatQueues.delete(recordId); return; }
  const state = phoneChatState(record);
  const pane = findPaneForRecord(record.id);
  const live = pane === null ? null : getStructuredChat(record.provider, pane);
  if (state.busy || live?.approvals?.length || live?.status === 'failed' || live?.stoppedTurn?.reason === 'error') return;
  const timer = setTimeout(() => {
    chatDrainTimers.delete(recordId);
    const items = phoneChatQueues.get(recordId);
    if (!items?.length) return;
    let current: StructuredSessionRecord;
    try { current = phoneChat(recordId); } catch { phoneChatQueues.delete(recordId); return; }
    const currentState = phoneChatState(current);
    const currentPane = findPaneForRecord(current.id);
    const currentLive = currentPane === null ? null : getStructuredChat(current.provider, currentPane);
    if (currentState.busy || currentLive?.approvals?.length || currentLive?.status === 'failed' || currentLive?.stoppedTurn?.reason === 'error') return;
    const [next, ...rest] = items;
    if (rest.length) phoneChatQueues.set(recordId, rest);
    else phoneChatQueues.delete(recordId);
    notifyChanged('thread');
    void writePhoneChat(recordId, async (rec) => {
      const targetPane = findPaneForRecord(rec.id);
      if (rec.standalone || rec.listChat) await sendStandaloneStructuredMessage(rec.id, next.text, next.images);
      else if (targetPane !== null) await sendStructuredChat(rec.provider, targetPane, next.text, next.images);
    }).catch(() => {
      // Restore item at front on transient send failure so it is not silently lost.
      phoneChatQueues.set(recordId, [next, ...(phoneChatQueues.get(recordId) ?? [])]);
      notifyChanged('thread');
    });
  }, 550);
  chatDrainTimers.set(recordId, timer);
}

function scheduleBotQueueDrain(botId: string): void {
  const queue = phoneBotQueues.get(botId);
  if (!queue?.length || botDrainTimers.has(botId)) return;
  const bot = visibleBots().find((entry) => entry.id === botId);
  if (!bot) { phoneBotQueues.delete(botId); return; }
  const hosts = get(botHostState);
  if (!hosts[bot.boxId]) return;
  const runs = runsFor(hosts, bot);
  if (runs.some((run) => run.status === 'running') || phoneChatWrites.has(bot.id)) return;
  const timer = setTimeout(() => {
    botDrainTimers.delete(botId);
    const items = phoneBotQueues.get(botId);
    if (!items?.length || phoneChatWrites.has(botId)) return;
    const target = visibleBots().find((entry) => entry.id === botId);
    if (!target) { phoneBotQueues.delete(botId); return; }
    const latestHosts = get(botHostState);
    if (!latestHosts[target.boxId]) return;
    const latestRuns = runsFor(latestHosts, target);
    if (latestRuns.some((run) => run.status === 'running')) return;
    const currentChat = splitChats(get(botChats)[target.id], latestRuns)[0];
    const [next, ...rest] = items;
    if (rest.length) phoneBotQueues.set(botId, rest);
    else phoneBotQueues.delete(botId);
    phoneChatWrites.add(target.id);
    notifyChanged('bots');
    void sendBotMessage(target.id, next.text, next.attachments, currentChat.id)
      .then(() => {
        ensureBotRunPoller();
        return refreshBotState().catch(() => {});
      })
      .catch(() => {
        phoneBotQueues.set(botId, [next, ...(phoneBotQueues.get(botId) ?? [])]);
        notifyChanged('bots');
      })
      .finally(() => {
        phoneChatWrites.delete(target.id);
      });
  }, 550);
  botDrainTimers.set(botId, timer);
}

function hasRunningBots(hosts: Record<string, { runs: Array<{ status: string }> }>): boolean {
  return Object.values(hosts).some((host) => host.runs.some((run) => run.status === 'running'));
}

function ensureBotRunPoller(): void {
  if (botRunPoller) return;
  botRunPoller = setInterval(() => {
    void refreshBotState().then((hosts) => {
      if (!hasRunningBots(hosts) && phoneBotQueues.size === 0 && botRunPoller) {
        clearInterval(botRunPoller);
        botRunPoller = null;
      }
    }).catch(() => {});
  }, 4_000);
}

type KnownPhoneProject = { id: string; name: string; root_path: string };
const knownPhoneProjects = new Map<string, KnownPhoneProject>();

function rememberOpenProjects() {
  for (const { id, name, root_path } of get(projects).values()) knownPhoneProjects.set(id, { id, name, root_path });
}

/** Every project the desktop sidebar lists, in sidebar order, whether or not its workspace is open. */
async function listAllPhoneProjects() {
  rememberOpenProjects();
  try {
    const recents = await invoke<Array<{ id: string; name: string; root_path: string }>>('workspace_get_recent');
    for (const { id, name, root_path } of recents) {
      if (!knownPhoneProjects.has(id)) knownPhoneProjects.set(id, { id, name, root_path: String(root_path) });
    }
  } catch { /* backend unavailable: open projects still resolve */ }
  const idByPath = new Map<string, string>();
  for (const project of knownPhoneProjects.values()) idByPath.set(normalizeProjectPath(project.root_path), project.id);
  for (const project of get(projects).values()) idByPath.set(normalizeProjectPath(project.root_path), project.id);
  const settings = get(allProjectSettings);
  const seen = new Set<string>();
  const items: Array<{ id: string; workspaceId: string; name: string; path: string; lastOpened: string }> = [];
  for (const ws of useWorkspaceStore.getState().recentWorkspaces) {
    const paths = ws.project_paths ?? [];
    for (const path of paths) {
      const key = normalizeProjectPath(path);
      const id = idByPath.get(key);
      if (!id || seen.has(key)) continue;
      seen.add(key);
      const folder = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
      const fallback = paths.length > 1 ? folder : (ws.name || folder);
      const known = knownPhoneProjects.get(id);
      items.push({ id, workspaceId: ws.id, path, lastOpened: ws.last_opened, name: projectConfigFor(settings, path, id).displayName || fallback });
      if (known && known.root_path !== path) knownPhoneProjects.set(id, { ...known, root_path: path });
    }
  }
  const hidden = loadPathSet(HIDDEN_PROJECTS_KEY);
  const pinned = loadPathSet(PINNED_PROJECTS_KEY);
  return applyProjectPrefs(items, hidden, pinned).map((item) => ({
    ...item,
    pinned: pinned.has(normalizeProjectPath(item.path)),
  }));
}

async function serializePhoneProjects() {
  const settings = get(allProjectSettings);
  const list = await listAllPhoneProjects();
  return list.map((item) => {
    const project = knownPhoneProjects.get(item.id);
    const chats = listStructuredSessions({ projectId: item.id, standalone: false })
      .filter((record) => record.listChat === true && !record.arenaMetrics && !record.side && !record.hidden && !isChatDeleting(record.id));
    return {
      id: item.id, name: item.name, path: item.path, lastOpened: item.lastOpened, pinned: item.pinned,
      icon: iconReference(projectIconFor(settings, project?.root_path ?? item.path, item.id)),
      chatCount: chats.length,
      chatTitles: chats.slice(0, 50).map((record) => record.title || 'New thread'),
    };
  });
}

/** An agent as the phone draws it: a name and the logo to use. */
function phoneAgent(command: string, name: string, model?: string) {
  return { name, brand: agentBrandKey(command, name) ?? command, ...(model ? { model } : {}) };
}

async function resolvePhoneProject(id: unknown): Promise<KnownPhoneProject | undefined> {
  if (typeof id !== 'string') return undefined;
  const open = get(projects).get(id);
  if (open) return open;
  if (!knownPhoneProjects.has(id)) await listAllPhoneProjects();
  return knownPhoneProjects.get(id);
}

function phoneTerminals() {
  const panes = get(structuredChatPanes);
  const openProjects = get(projects);
  const threadHostedIds = new Set(Object.values(get(terminalThreadSessions)));
  const pool = get(allProjectSessions);
  const list = pool.length ? pool : get(sessions);
  return list.filter(({ id, hidden, projectId, threadHosted }) =>
    !hidden && !panes[id] && (
      threadHosted || threadHostedIds.has(id) || phoneTaskTerminals.has(id) || !projectId || openProjects.has(projectId)
    ));
}

function terminalAgents(projectId: string) {
  const usage = get(usageState);
  return filterInstalledAgents(getPresetRuns(projectId).filter(({ isAgent, command }) => isAgent && !isDeepSeekHarness(command)), {
    installedCommands: installedAgentCommands(usage),
    haveDetection: haveAgentDetection(usage),
    customCommands: new Set(get(customAgents).map(({ command }) => command)),
  });
}

function phoneChat(id: unknown): StructuredSessionRecord {
  const records = get(structuredSessions);
  const record = typeof id === 'string' && Object.prototype.hasOwnProperty.call(records, id) ? records[id] : undefined;
  if (!record || record.archived || record.hidden || record.side
      || (!record.standalone && !record.projectId)) {
    throw new Error('Chat is unavailable');
  }
  return record;
}

const MAX_SHARED_CHAT = 200_000;
const MAX_MENU_ROWS = 400;

/** The chat's `/` menu as the desktop fills it, without the agent's own built-in commands. */
async function phoneChatMenu(record: StructuredSessionRecord) {
  const [{ loadSkills }, { pluginMenuRows }, { installedPlugins }] = await Promise.all([
    import('$lib/components/terminal/TerminalChatView'),
    import('$lib/services/chat-menu-plugins'),
    import('$lib/services/plugins'),
  ]);
  const skills = await loadSkills(record.provider, record.cwd).catch(() => []);
  const pane = findPaneForRecord(record.id);
  const own = pane === null ? [] : getStructuredChat(record.provider, pane)?.availableCommands ?? [];
  const builtinPhoneCommands = [
    { name: '/secret', description: 'Send a secret privately without logging its value: /secret NAME=VALUE [note]', kind: 'command', source: 'Spacron', insert: '/secret ' },
    { name: '/compact', description: 'Compact conversation context in the background', kind: 'command', source: 'Spacron', insert: '/compact' },
    { name: '/rewind', description: 'Rewind to previous turn (add --files to restore Git checkpoint)', kind: 'command', source: 'Spacron', insert: '/rewind ' },
  ];
  const rows = [
    ...get(savedPrompts).map(({ name, text }) => ({ name: `/${name}`, description: text.split('\n', 1)[0], kind: 'prompt', source: '', insert: text })),
    ...skills.filter(({ kind }) => kind !== 'builtin'),
    ...pluginMenuRows(get(installedPlugins), get(mcpServers)),
    ...builtinPhoneCommands,
    ...own.filter(({ name }) => !skills.some((skill) => skill.name === name) && !builtinPhoneCommands.some((cmd) => cmd.name === name))
      .map(({ name, description }) => ({ name, description, kind: 'command', source: '', insert: `${name} ` })),
  ];
  return rows.slice(0, MAX_MENU_ROWS).map(({ name, description, kind, source, insert }) => ({
    name, description: description.slice(0, 160), kind, source, insert,
  }));
}

function phoneChatState(record: StructuredSessionRecord) {
  const isTerminal = record.view === 'terminal';
  const command = record.preset || commandForStructuredAgent(record.provider);
  const canManage = record.standalone || Boolean(record.listChat);
  if (isTerminal) {
    const terminalPtyId = getTerminalThreadSessionId(record.id);
    const pool = get(allProjectSessions);
    const terminalSession = terminalPtyId !== null
      ? (pool.length ? pool : get(sessions)).find((s) => s.id === terminalPtyId) ?? null
      : null;
    const terminalRunning = terminalPtyId !== null && Boolean(terminalSession?.isRunning);
    const turn = terminalRunning && terminalPtyId !== null ? get(agentTurnStates)[terminalPtyId] : undefined;
    const author = getAgentDisplayName(command) ?? command;
    return {
      provider: record.provider,
      view: 'terminal' as const,
      terminalSessionId: terminalRunning ? terminalPtyId : null,
      terminalRunning,
      canSwitchToChat: canSwitchTerminalThreadToChat(record),
      canSwitchToTerminal: canManage && !record.arenaMetrics,
      browserId: record.standalone ? record.standaloneWorkspaceId || record.id : undefined,
      author,
      brand: agentBrandKey(command, author) ?? command,
      model: record.model,
      effort: record.effort ?? 'default',
      access: record.access ?? undefined,
      busy: phoneChatWrites.has(record.id) || (terminalRunning && turn?.phase === 'working'),
      activity: undefined,
      activeSubagents: 0,
      subagents: undefined,
      backgroundTasks: undefined,
      taskList: undefined,
      canDelete: canManage,
      writable: canManage,
    };
  }
  const pane = findPaneForRecord(record.id);
  const state = pane === null ? null : getStructuredChat(record.provider, pane);
  const turn = pane === null ? undefined : get(agentTurnStates)[pane];
  const author = STRUCTURED_AGENT_DEFS.find(entry => entry.agent === record.provider)?.name
    ?? getAgentDisplayName(command) ?? command;
  const liveTool = state?.items ? [...state.items].reverse().find((item) => item.kind === 'tool' && item.toolStatus === 'running') : undefined;
  const activity = liveTool
    ? formatToolActivity(liveTool)
    : state?.approvals?.length
      ? 'Waiting for approval'
      : undefined;
  const allSubagents = pane === null ? [] : getStructuredSubagents(record.provider, pane);
  const isActiveSubagent = (status: string) => ['starting', 'running', 'needs-input'].includes(status);
  const orderedSubagents = [...allSubagents].sort((a, b) => {
    const aActive = isActiveSubagent(a.status) ? 1 : 0;
    const bActive = isActiveSubagent(b.status) ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return (b.startedAt || 0) - (a.startedAt || 0);
  });
  const activeSubagentsCount = orderedSubagents.filter((child) => isActiveSubagent(child.status)).length;
  const compactEntry = pane === null ? null : getBackgroundCompact(pane);
  const canCompact = pane !== null && state ? canBackgroundCompact(record.provider, state) : false;
  const contextUsed = state?.contextUsed ?? null;
  const contextWindow = state?.contextWindow ?? null;
  const contextPercent = contextUsed != null && contextWindow && contextWindow > 0
    ? Math.min(100, Math.round((contextUsed / contextWindow) * 100))
    : null;
  const context = (contextUsed != null || canCompact || compactEntry)
    ? {
        used: contextUsed,
        window: contextWindow,
        percent: contextPercent,
        canCompact,
        compactStatus: compactEntry?.status ?? 'idle',
        compactSavings: compactEntry ? formatCompactSavings(compactEntry.tokensBefore, compactEntry.tokensAfter) : null,
        ...(compactEntry?.error ? { compactError: compactEntry.error.slice(0, 240) } : {}),
      }
    : undefined;
  return {
    provider: record.provider,
    view: 'chat' as const,
    terminalSessionId: null as number | null,
    terminalRunning: false,
    canSwitchToChat: false,
    canSwitchToTerminal: canManage && !record.arenaMetrics,
    // A Standard chat has its own browser, keyed like the desktop's panel.
    browserId: record.standalone ? record.standaloneWorkspaceId || record.id : undefined,
    author,
    brand: agentBrandKey(command, author) ?? command,
    model: state?.model ?? record.model,
    effort: state?.effort ?? record.effort ?? 'default',
    access: record.access ?? undefined,
    busy: phoneChatWrites.has(record.id) || state?.status === 'working' || state?.status === 'starting' || turn?.phase === 'working',
    activity,
    context,
    // Phones from before the detailed lists read the count and the descriptions.
    activeSubagents: activeSubagentsCount,
    subagents: orderedSubagents.slice(0, 20).map((child) => {
      const childPane = child.childSessionId != null && child.view === 'chat' ? child.childSessionId : null;
      const childAgent = childPane != null ? get(structuredChatPanes)[childPane] : undefined;
      const liveChildItems = childPane != null && childAgent ? (getStructuredChat(childAgent, childPane)?.items?.length ?? 0) : 0;
      return {
        id: child.id,
        name: child.name || getAgentDisplayName(child.agent) || child.agent,
        provider: getAgentDisplayName(child.agent) || child.agent,
        brand: agentBrandKey(child.agent, child.agent) ?? child.agent,
        model: child.model,
        origin: child.origin ?? 'spacron',
        branch: child.branch,
        startedAt: child.startedAt,
        completedAt: child.completedAt,
        task: child.assignment.slice(0, 600),
        status: child.status,
        ...(child.question ? { question: child.question.slice(0, 400) } : {}),
        ...(child.exit?.detail ? { exitDetail: child.exit.detail.slice(0, 300) } : {}),
        hasTranscript: liveChildItems > 0 || Boolean(child.items?.length) || Boolean(child.output?.trim()),
        logCount: child.log?.length ?? 0,
        canCancel: isActiveSubagent(child.status),
        canReply: child.status === 'needs-input',
      };
    }),
    backgroundTasks: state?.backgroundTasks?.map((task) => task.description),
    taskList: state?.backgroundTasks?.map(({ id, description }) => ({ id, description })),
    canDelete: canManage,
    writable: canManage || state?.status === 'ready' || state?.status === 'working',
  };
}

/** Send a phone's message, and fail when the agent stopped on an error straight away. */
async function deliverPhoneMessage(record: StructuredSessionRecord, text: string, images: string[]): Promise<void> {
  const pane = findPaneForRecord(record.id);
  const previousStop = pane === null ? undefined : getStructuredChat(record.provider, pane)?.stoppedTurn;
  if (record.standalone || record.listChat) await sendStandaloneStructuredMessage(record.id, text, images);
  else if (pane !== null) await sendStructuredChat(record.provider, pane, text, images);
  else throw new Error('Open this chat on the desktop to continue.');
  const activePane = findPaneForRecord(record.id);
  const stopped = activePane === null ? undefined : getStructuredChat(record.provider, activePane)?.stoppedTurn;
  if (stopped?.reason === 'error' && stopped !== previousStop) throw new Error(stopped.detail || 'The desktop could not send this message.');
}

async function writePhoneChat(id: unknown, work: (record: StructuredSessionRecord) => Promise<void>) {
  const record = phoneChat(id);
  const chat = phoneChatState(record);
  if (chat.busy) throw new Error('Wait for the current turn to finish.');
  if (!chat.writable) throw new Error('Open this chat on the desktop to continue.');
  phoneChatWrites.add(record.id);
  try {
    await work(record);
  } finally {
    phoneChatWrites.delete(record.id);
  }
  return phoneChatState(phoneChat(id));
}

function iconReference(icon: string): string {
  return icon.startsWith('data:') || /^https?:\/\//i.test(icon) ? 'custom' : icon;
}

async function mobileIconImage(icon: string): Promise<string | null> {
  if (icon.length > 2_000_000 || !/^data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]/i.test(icon)) return null;
  const image = new Image();
  image.src = icon;
  try {
    await image.decode();
    const scale = Math.min(128 / Math.max(image.naturalWidth, image.naturalHeight), 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  } catch {
    return null;
  }
}

export function snapshotTasks(projectId?: string, board:Task[]=get(tasks)) {
  const all = board.filter((t) => !projectId || t.projectId === projectId);
  const done = all.filter((t) => t.status === 'done').length;
  return {
    progress: { total: all.length, done, doing: all.filter((t) => t.status === 'doing').length },
    // Titles and status only: descriptions can carry prompts or pasted code.
    tasks: all.slice(0, MAX_ITEMS).map((t) => ({
      id: t.id, title: t.title, status: t.status, projectId: t.projectId,
      priority: t.priority ?? null, dueDate: t.dueDate ?? null,
    })),
  };
}

export function snapshotUsage() {
  return {
    lastFetchedAt: get(usageState).lastFetchedAt,
    providers: get(usageState).providers.map((p) => ({
      provider: p.provider,
      brand: agentBrandKey(p.provider, p.name) ?? undefined,
      name: p.name,
      status: p.status,
      plan: p.plan,
      account: p.account ?? null,
      note: p.note ?? null,
      windows: p.windows.map((w) => ({
        label: w.label, usedPercent: w.usedPercent, windowMinutes: w.windowMinutes,
        resetsAt: w.resetsAtIso ?? (w.resetsAtEpochSecs ? new Date(w.resetsAtEpochSecs * 1000).toISOString() : null),
      })),
    })),
  };
}

export function snapshotAutomationRuns() {
  const a = automationSnapshot();
  return {
    automations: a.automations.slice(0, MAX_ITEMS).map((x) => ({
      id: x.id, name: x.name, enabled: x.enabled, schedule: x.schedule, nextRunAt: x.nextRunAt,
    })),
    runs: [...a.runs].sort((x, y) => y.startedAt - x.startedAt).slice(0, 50).map((r) => ({
      id: r.id, automationId: r.automationId, name: r.name, startedAt: r.startedAt,
      finishedAt: r.finishedAt ?? null, status: r.status,
    })),
  };
}


function phoneChatPhase(record: StructuredSessionRecord, chat: ReturnType<typeof phoneChatState>): string {
  if (record.view === 'terminal') {
    const terminalPtyId = chat.terminalSessionId;
    const turn = terminalPtyId !== null ? get(agentTurnStates)[terminalPtyId] : undefined;
    if (turn?.phase === 'blocked') return 'Needs input';
    if (chat.busy) return 'Running';
    if (record.lifecycle === 'failed' || turn?.phase === 'failed') return 'Failed';
    return 'Idle';
  }
  const pane = findPaneForRecord(record.id);
  const state = pane === null ? null : getStructuredChat(record.provider, pane);
  const turn = pane === null ? undefined : get(agentTurnStates)[pane];
  if (state?.approvals?.length || turn?.phase === 'blocked') return 'Needs input';
  if (chat.busy) return 'Running';
  if (state?.status === 'failed') return 'Failed';
  if (record.awaitingAnswer) return 'Needs input';
  return 'Idle';
}

function buildChatList(scope?: 'standalone' | string) {
  rememberOpenProjects();
  const names = knownPhoneProjects;
  const records = scope === 'standalone'
    ? listStandaloneStructuredRecords()
    : listStructuredSessions({ projectId: scope, standalone: false })
      .filter((record) => record.listChat === true && !record.arenaMetrics && !record.side && !record.hidden && !isChatDeleting(record.id) && record.projectId);
  return records.slice(0, MAX_ITEMS).map((record) => {
    const chat = phoneChatState(record);
    const pane = findPaneForRecord(record.id);
    return {
      id: record.id, title: record.title || 'New thread', ...chat,
      projectId: record.projectId,
      project: record.projectId ? names.get(record.projectId)?.name : undefined,
      phase: phoneChatPhase(record, chat),
      worktree: record.projectId ? phoneChatWorktree(record, names.get(record.projectId)?.root_path) : null,
      // Only chats that changed agents need their journal read.
      previousAgents: record.previousAgentCommands?.length
        ? previousChatAgents(record, record.preset || commandForStructuredAgent(record.provider))
          .map(({ command, name, model }) => phoneAgent(command, name, model))
        : [],
      updatedAt: record.updatedAt, pinned: record.pinned === true,
      // What the desktop's sidebar uses to mark a chat Done and to file it under Snoozed or Settled.
      unread: Boolean(record.lastCompletedAt) || (pane !== null && Boolean(get(structuredChatUnread)[pane])),
      snoozedUntil: record.snoozedUntil ?? null, settledAt: record.settledAt ?? null,
      continueAt: get(usageContinueAt)[record.id] ?? null,
    };
  });
}

function toolInputSummary(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const key of ['command', 'cmd', 'path', 'file_path', 'file', 'pattern', 'query', 'url', 'description']) {
        if (typeof parsed[key] === 'string' && parsed[key].trim()) return parsed[key].trim();
      }
    } catch { /* fall through */ }
    return '';
  }
  if (trimmed.startsWith('*** Begin Patch')) return '';
  return trimmed.split(/\r?\n/)[0]?.trim() ?? '';
}

function formatToolActivity(item: TerminalChatItem): string {
  const rawName = (item.toolName ?? '').trim();
  const text = ((item.text ?? '').trim().split(/\r?\n/)[0] ?? '').trim() || toolInputSummary(item.toolInput);
  if (rawName && text && text.toLowerCase() !== rawName.toLowerCase()) {
    return `${rawName}: ${text}`.slice(0, 140);
  }
  if (rawName) return rawName.slice(0, 140);
  if (text) return text.slice(0, 140);
  return 'Working…';
}

export function mergeLiveItems(historyItems: readonly TerminalChatItem[], liveItems: readonly TerminalChatItem[]): TerminalChatItem[] {
  if (!liveItems.length) return [...historyItems];
  if (!historyItems.length) return [...liveItems];
  const liveIds = new Set(liveItems.map((item) => item.id));
  // `liveItems` is the authoritative ordered tail from the running provider
  // (including older items that the 400-item journal may have compacted out).
  // Keep only earlier history items that strictly precede the live overlap.
  const firstLiveInHistory = historyItems.findIndex((item) => liveIds.has(item.id));
  if (firstLiveInHistory === -1) return [...historyItems, ...liveItems];
  const prefix = historyItems.slice(0, firstLiveInHistory).filter((item) => !liveIds.has(item.id));
  return [...prefix, ...liveItems];
}

// The live tail can be much larger than the journal page. Window it before
// extracting file changes or formatting messages for a phone.
export function arenaHistoryWindow(history: readonly TerminalChatItem[], live: readonly TerminalChatItem[], limit: number) {
  const merged = live.length > limit ? live : mergeLiveItems(history, live);
  return { items: merged.slice(-limit), limited: merged.length > limit };
}

export function cleanUserText(raw: string): string {
  return typedPrompt(raw).trim();
}

export function approvalQuestionsFor(approval: StructuredApproval): AskQuestion[] {
  if (approval.questions?.length) return approval.questions;
  const header = approval.kind === 'command'
    ? 'Command approval'
    : approval.kind === 'fileChange'
      ? 'File change approval'
      : 'Approval needed';
  const prompt = approval.detail?.trim()
    ? `${approval.title}\n${approval.detail.trim().slice(0, 1200)}`
    : approval.title;
  const options = approval.options?.length
    ? approval.options.map((option) => ({ id: option.id, label: option.label, description: null }))
    : [
        { id: 'accept', label: 'Allow once', description: null },
        { id: 'acceptForSession', label: 'Allow for this chat', description: null },
        { id: 'decline', label: 'Decline', description: null },
      ];
  return [{ header, text: prompt, options, multiple: false, allowOther: false }];
}

export interface PhoneChangedFile {
  path: string;
  fullPath: string;
  kind: 'edit' | 'write' | 'delete';
  added: number;
  removed: number;
  byCommand?: boolean;
  count?: number;
  diff?: string[];
}

function normalizeToolForDiff(item: TerminalChatItem): TerminalChatItem {
  if (item.kind !== 'tool' || item.toolData != null) return item;
  const raw = item.toolInput?.trim();
  if (!raw) return item;
  if (/^\*\*\* (Add|Update|Delete) File:/.test(raw) || raw.startsWith('*** Begin Patch')) {
    return { ...item, toolData: { patch: raw } };
  }
  if (raw.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...item, toolData: parsed };
    } catch { /* clipped JSON */ }
  }
  return item;
}

function relativeChangePath(rawPath: string, cwd?: string | null): string {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cwd || cwd === '.') return clean;
  const base = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!base) return clean;
  const lowerClean = /^[a-z]:/i.test(clean) ? clean.toLowerCase() : clean;
  const lowerBase = /^[a-z]:/i.test(base) ? base.toLowerCase() : base;
  if (lowerClean.startsWith(lowerBase + '/')) return clean.slice(base.length + 1);
  return clean;
}

export function extractChatChanges(items: readonly TerminalChatItem[], cwd?: string | null): PhoneChangedFile[] {
  const byPath = new Map<string, PhoneChangedFile>();
  for (const rawItem of items) {
    if (rawItem.kind !== 'tool' || rawItem.toolStatus === 'running' || rawItem.toolStatus === 'error') continue;
    const item = normalizeToolForDiff(rawItem);
    const fromCommand = isCommandTool(item);
    for (const change of fileChangesFor(item)) {
      const rel = relativeChangePath(change.path, cwd);
      const key = /^[a-z]:/i.test(rel) ? rel.toLowerCase() : rel;
      const existing = byPath.get(key);
      const entry: PhoneChangedFile = existing ?? {
        path: rel,
        fullPath: change.path,
        kind: change.kind,
        added: 0,
        removed: 0,
        ...(fromCommand ? { byCommand: true } : {}),
      };
      if (!fromCommand) delete entry.byCommand;
      entry.added += change.added;
      entry.removed += change.removed;
      if (change.kind === 'delete') entry.kind = 'delete';
      else if (existing && existing.kind === 'delete') entry.kind = change.kind;
      if (change.lines.length) {
        const formatted = withContext(change.lines, 2).map((line) =>
          line === null ? '⋯' : `${line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}${line.text.slice(0, 260)}`,
        );
        const currentDiff = entry.diff ?? [];
        if (currentDiff.length < 100) {
          if (currentDiff.length > 0 && currentDiff[currentDiff.length - 1] !== '⋯') currentDiff.push('⋯');
          const room = 100 - currentDiff.length;
          currentDiff.push(...formatted.slice(0, room));
          entry.diff = currentDiff;
        }
      }
      if (!existing && byPath.size < 60) byPath.set(key, entry);
    }
  }
  return [...byPath.values()];
}

interface PhoneHandover {
  from: { name: string; brand: string; model?: string };
  to: { name: string; brand: string; model?: string };
  sameAgent: boolean;
  effort?: string;
  carriesContext: boolean;
}

/** Per chat, the files its history shows: the only ones `chats.media` hands to a phone. */
const phoneMediaFiles = new Map<string, Set<string>>();

function buildChatHistory(record: ReturnType<typeof phoneChat>, limit: number, includeLiveActivity = true, windowed = false, pastSteps = 0) {
  const chat = phoneChatState(record);
  const history = structuredSessionHistory(record.id, limit);
  const pane = findPaneForRecord(record.id);
  const liveState = pane === null ? null : getStructuredChat(record.provider, pane);
  const live = liveState?.items ?? [];
  const page = windowed ? arenaHistoryWindow(history.items, live, limit) : null;
  // Placed and merged like the desktop, so a handover sits before the message it applies to.
  const combined = visibleSwitches(page?.items ?? mergeLiveItems(history.items, live));
  const changedFiles = includeLiveActivity ? extractChatChanges(combined, record.cwd) : [];
  // Group changed files per user turn so each turn's reply can show what it touched.
  const turnChangesByAssistantId = new Map<string, Array<{ path: string; kind: 'edit' | 'write' | 'delete'; added: number; removed: number; byCommand?: boolean; count?: number }>>();
  if (includeLiveActivity && changedFiles.length) {
    let turnTools: TerminalChatItem[] = [];
    let lastAssistantId: string | null = null;
    const flushTurn = () => {
      if (lastAssistantId && turnTools.length) {
        const files = extractChatChanges(turnTools, record.cwd);
        if (files.length) {
          turnChangesByAssistantId.set(
            lastAssistantId,
            files.map(({ path, kind, added, removed, byCommand, count }) => ({
              path, kind, added, removed,
              ...(byCommand ? { byCommand: true } : {}),
              ...(count != null ? { count } : {}),
            })),
          );
        }
      }
      turnTools = [];
      lastAssistantId = null;
    };
    for (const item of combined) {
      if (item.kind === 'user' || item.kind === 'command') {
        flushTurn();
      } else if (item.kind === 'tool') {
        turnTools.push(item);
      } else if (item.kind === 'assistant' || item.kind === 'progress') {
        if (stripFollowUp(item.text).trim()) lastAssistantId = item.id;
      }
    }
    flushTurn();
  }
  let lastUserIndex = -1;
  for (let i = combined.length - 1; i >= 0; i -= 1) {
    if (combined[i].kind === 'user' || combined[i].kind === 'command') { lastUserIndex = i; break; }
  }
  const shown = includeLiveActivity && !windowed
    ? mediaByItem(combined.filter(item => item.kind !== 'assistant' && item.kind !== 'progress' || stripFollowUp(item.text).trim())) : null;
  if (shown) phoneMediaFiles.set(record.id, shown.files);
  let author = chat.author;
  const messages: Array<{ editable?: boolean; hasCheckpoint?: boolean; media?: ChatMediaRef[]; images?: string[]; visuals?: Record<string,string>; changes?: Array<{ path: string; kind: 'edit' | 'write' | 'delete'; added: number; removed: number }>; id: string; kind: 'user' | 'assistant' | 'divider' | 'activity'; text: string; author?: string; status?: 'running' | 'done' | 'error'; at?: number; handover?: PhoneHandover }> = [];
  const sentAt = (item: TerminalChatItem) => {
    const at = item.time ? Date.parse(item.time) : NaN;
    return Number.isFinite(at) ? { at } : {};
  };
  let hasRunningActivity = false;
  let pastStepsLeft = pastSteps;
  for (let idx = combined.length - 1; idx >= 0; idx -= 1) {
    const item = combined[idx];
    if (item.agentSwitch) {
      const { from, to, carriesContext, model, effort, fromModel } = item.agentSwitch;
      messages.push({ id: item.id, kind: 'divider', text: `Switched from ${from.name} to ${to.name}${carriesContext ? ' · Context carried forward' : ''}`,
        handover: {
          from: phoneAgent(from.command, from.name, fromModel), to: phoneAgent(to.command, to.name, model),
          sameAgent: from.command === to.command, effort, carriesContext,
        } });
      author = from.name;
    }
    if (item.kind === 'user' || item.kind === 'command') {
      const saved = includeLiveActivity && !item.images?.length && isSafeVisualsKey(record.visualsKey) ? item.savedImages ?? [] : [];
      const images = saved.length ? saved.map((file) => savedImageRef(record.visualsKey!, file)) : item.images;
      const text = cleanUserText(saved.length ? withoutImageMarker(item.text) : item.text);
      if (text || images?.length) messages.push({ id: item.id, kind: 'user', author, ...sentAt(item),
        ...(includeLiveActivity && phoneCanRevise(record, item, text) ? { editable: true } : {}),
        ...(includeLiveActivity && record.turnCheckpoints?.[item.id] ? { hasCheckpoint: true } : {}),
        images: includeLiveActivity ? images : undefined, text: text.length > 60000 ? text.slice(0, 60000) + '…' : text });
    } else if (item.kind === 'assistant' || item.kind === 'progress' || item.kind === 'command-output') {
      const text = stripFollowUp(item.text).trim();
      if (text) {
        const changes = turnChangesByAssistantId.get(item.id);
        messages.push({
          id: item.id, kind: 'assistant', author, ...sentAt(item),
          text: text.length > 60000 ? text.slice(0, 60000) + '…' : text,
          ...(changes?.length ? { changes } : {}),
          ...(shown?.media.has(item.id) ? { media: shown.media.get(item.id) } : {}),
        });
      }
    } else if (item.kind === 'notice') {
      const text = (item.text ?? '').trim();
      if (text) messages.push({ id: item.id, kind: 'divider', text: text.length > 800 ? text.slice(0, 800) + '…' : text });
    } else if (includeLiveActivity && item.kind === 'tool' && (idx > lastUserIndex || pastStepsLeft > 0)) {
      const summary = formatToolActivity(item);
      if (summary) {
        const past = idx < lastUserIndex;
        if (past) pastStepsLeft -= 1;
        // A step of a finished turn is never still running.
        const status = past ? (item.toolStatus === 'error' ? 'error' : 'done') : item.toolStatus ?? (chat.busy ? 'running' : 'done');
        if (status === 'running') hasRunningActivity = true;
        messages.push({
          id: item.id,
          kind: 'activity',
          ...sentAt(item),
          text: summary,
          status,
          ...(shown?.media.has(item.id) ? { media: shown.media.get(item.id) } : {}),
        });
      }
    }
  }
  const ordered = messages.reverse();
  const asking = liveState?.approvals.find(a => a.questions?.length) ?? liveState?.approvals[0];
  const askingQuestions = asking ? approvalQuestionsFor(asking) : null;
  const cleanedCombined = stripFollowUpItems(combined);
  const detected = includeLiveActivity && !chat.busy && !liveState?.approvals.length
    ? trailingAssistantTextAsk(cleanedCombined) : null;
  if (includeLiveActivity && chat.busy && !asking && !hasRunningActivity) {
    ordered.push({
      id: '__working__',
      kind: 'activity',
      text: chat.activity || 'Working…',
      status: 'running',
    });
  }
  const todos = includeLiveActivity ? latestTodos(combined) : null;
  const ask = asking && askingQuestions ? { key: JSON.stringify([pane, record.provider, asking.requestId, askingQuestions]),
    requestId: asking.requestId, questions: askingQuestions,
    // Only a written answer can carry a file; an approval is a plain choice.
    ...(asking.questions?.length ? { attachments: true } : {}) } : detected ? {
      ...detected, intro: stripTextAskBlock(ordered.find(m => m.id === detected.id)?.text ?? ''),
    } : undefined;
  return { messages: ordered, changedFiles, limited: history.hasMore || Boolean(page?.limited), chat, ask,
    ...(todos && shouldShowTodoDock(todos) ? { todos: todos.map(({ text, status }) => ({ text, status })) } : {}) };
}

/** Snapshot the box serves to phones while this laptop is offline. */
export function buildServerSnapshot() {
  const chats = buildChatList();
  const histories: Record<string, unknown[]> = {};
  // The newest chats carry their full history; older ones a shorter tail so the snapshot stays small.
  for (const [index, chat] of chats.slice(0, 200).entries()) {
    const cap = index < 25 ? 2000 : 200;
    try { histories[chat.id] = buildChatHistory(phoneChat(chat.id), cap, false).messages.slice(-cap); } catch { /* chat vanished */ }
  }
  return { chats, histories, agents: serverChatAgents() };
}

/** Which process on the box runs which chat, and how far it may go alone, so a phone can carry on without this desktop. */
function serverChatAgents() {
  const autoRead = get(chatAutoAnswerInline);
  return Object.values(get(structuredSessions)).flatMap((record) => {
    const pane = findPaneForRecord(record.id);
    const provider = pane === null ? undefined : structuredChatProvider(record.provider);
    const acpId = provider?.processId?.(pane!);
    if (acpId == null) return [];
    return [{ acpId, chatId: record.id, access: provider!.get(pane!)?.access ?? record.access ?? 'ask', autoRead,
      provider: record.provider, brief: waitingPaneContext(pane!) }];
  });
}

async function handleRequest(method: string, params: unknown): Promise<unknown> {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  switch (method) {
    case 'agents.icons': {
      const { phoneAgentIcons } = await import('./phone-agent-icons');
      return phoneAgentIcons(get(usageState).providers, p.theme === 'light' ? 'light' : 'dark');
    }
    case 'agents.status': return { agents: snapshotAgentStatus().filter((agent) => typeof p.projectId !== 'string' || agent.projectId === p.projectId) };
    case 'projects.file':
    case 'tasks.github':
    case 'tasks.github.detail':
    case 'tasks.github.action': {
      const target = await resolvePhoneProject(p.projectId);
      if (!target) throw new Error('Choose a project.');
      if (!get(projects).has(target.id)) await openProjectByPath(target.root_path);
      if (!get(projects).has(target.id)) throw new Error('Open this project on the desktop first.');
      if (method === 'projects.file') {
        if (typeof p.relative !== 'string' || p.relative.length > 4096) throw new Error('Invalid path.');
        return invoke('phone_project_file', {projectId:target.id,relative:p.relative});
      }
      if (method === 'tasks.github.action') {
        const runId = typeof p.runId === 'number' && Number.isSafeInteger(p.runId) && p.runId > 0 ? p.runId : 0;
        if (!runId) throw new Error('Invalid workflow run.');
        if (p.action === 'rerun') return { ok: await rerunWorkflow(target.id, runId) };
        if (p.action === 'cancel') return { ok: await cancelWorkflowRun(target.id, runId) };
        throw new Error('Unknown workflow action.');
      }
      if (method === 'tasks.github.detail') {
        const section = p.section === 'issues' || p.section === 'actions' ? p.section : 'prs';
        const feature = section === 'issues' ? 'issues' : section === 'actions' ? 'actions' : 'pull requests';
        try {
          if (section === 'issues') {
            const num = typeof p.number === 'number' && Number.isSafeInteger(p.number) && p.number > 0 ? p.number : 0;
            if (!num) throw new Error('Invalid issue number.');
            const { issue, comments } = await getIssueDetails(target.id, num);
            return {
              issue: {
                id: issue.id, number: issue.number, title: issue.title, body: issue.body?.slice(0, 16000) ?? '',
                status: issue.state, author: issue.author?.login || '',
                labels: issue.labels.map(l => ({ name: l.name, color: l.color })),
                assignees: issue.assignees.map(a => a.login),
                commentsCount: issue.commentsCount, created: issue.createdAt, updated: issue.updatedAt,
                url: issue.htmlUrl,
              },
              comments: comments.slice(0, 40).map(c => ({
                id: c.id, author: c.author?.login || '', body: c.body?.slice(0, 4000) ?? '', created: c.createdAt,
              })),
            };
          }
          if (section === 'actions') {
            if (typeof p.jobId === 'number' && Number.isSafeInteger(p.jobId) && p.jobId > 0) {
              const raw = await getWorkflowJobLog(target.id, p.jobId);
              const trimmed = raw.length > 12000 ? '…(earlier log truncated)\n' + raw.slice(-12000) : raw;
              return { log: trimmed };
            }
            const runId = typeof p.id === 'number' && Number.isSafeInteger(p.id) && p.id > 0 ? p.id : 0;
            if (!runId) throw new Error('Invalid workflow run.');
            const jobs = await getWorkflowRunJobs(target.id, runId);
            return {
              jobs: jobs.slice(0, 40).map(job => ({
                id: job.id, name: job.name, status: job.status, conclusion: job.conclusion ?? '',
                startedAt: job.startedAt, completedAt: job.completedAt, htmlUrl: job.htmlUrl,
                failureReason: job.failureReason,
                steps: job.steps.slice(0, 60).map(step => ({
                  number: step.number, name: step.name, status: step.status, conclusion: step.conclusion ?? '',
                })),
              })),
            };
          }
          const num = typeof p.number === 'number' && Number.isSafeInteger(p.number) && p.number > 0 ? p.number : 0;
          if (!num) throw new Error('Invalid pull request number.');
          const { pr, comments } = await getPullRequestDetails(target.id, num);
          const [files, checks] = await Promise.all([
            getPullRequestFiles(target.id, num).catch(() => []),
            pr.headSha ? getPullRequestChecks(target.id, pr.headSha).catch(() => null) : Promise.resolve(null),
          ]);
          return {
            pr: {
              id: pr.id, number: pr.number, title: pr.title, body: pr.body?.slice(0, 16000) ?? '',
              status: pr.draft ? 'draft' : pr.state, state: pr.state, draft: pr.draft,
              author: pr.author?.login || '', headBranch: pr.headBranch, baseBranch: pr.baseBranch,
              headSha: pr.headSha, mergeable: pr.mergeable, mergeableState: pr.mergeableState,
              additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
              commentsCount: pr.commentsCount, created: pr.createdAt, updated: pr.updatedAt,
              mergedAt: pr.mergedAt, url: pr.htmlUrl,
            },
            comments: comments.slice(0, 40).map(c => ({
              id: c.id, author: c.author?.login || '', body: c.body?.slice(0, 4000) ?? '',
              created: c.createdAt, path: c.path, line: c.line,
            })),
            files: files.slice(0, 80).map(f => ({
              filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions,
            })),
            checks: checks ? {
              total: checks.total, passed: checks.passed, failed: checks.failed, running: checks.running,
              checks: checks.checks.slice(0, 40).map(c => ({
                id: c.id, name: c.name, status: c.status, conclusion: c.conclusion ?? '', htmlUrl: c.htmlUrl,
              })),
            } : null,
          };
        } catch (error) {
          throw new Error(workItemsLoadError(error, feature));
        }
      }
      const page = typeof p.page === 'number' && Number.isSafeInteger(p.page) && p.page > 0 ? p.page : 1;
      const section = p.section === 'issues' || p.section === 'actions' ? p.section : 'prs';
      const stateFilter = p.state === 'open' || p.state === 'closed' || p.state === 'all' ? p.state : 'all';
      const statusFilter = typeof p.statusFilter === 'string' && p.statusFilter && p.statusFilter !== 'all' ? p.statusFilter : undefined;
      const branch = typeof p.branch === 'string' && p.branch && p.branch !== 'all' ? p.branch : undefined;
      const feature = section === 'issues' ? 'issues' : section === 'actions' ? 'actions' : 'pull requests';
      try {
        const items = section === 'actions'
          ? (await listWorkflowRuns(target.id, { page, statusFilter, branch })).map(run => ({
              id: run.id, title: run.displayTitle || run.name, status: run.conclusion || run.status,
              runStatus: run.status, conclusion: run.conclusion ?? '', workflowName: run.name,
              event: run.event, headBranch: run.headBranch, headSha: run.headSha,
              author: run.actor?.login || '',
              detail: [run.name, run.headBranch, run.actor?.login ? '@' + run.actor.login : ''].filter(Boolean).join(' · '),
              url: run.htmlUrl, created: run.createdAt, updated: run.updatedAt, number: run.runNumber,
            }))
          : section === 'issues'
          ? (await listIssues(target.id, stateFilter, page)).map(issue => ({
              id: issue.id, title: issue.title, status: issue.state,
              author: issue.author?.login || '',
              labels: issue.labels.map(l => ({ name: l.name, color: l.color })),
              commentsCount: issue.commentsCount,
              detail: [issue.author?.login ? '@' + issue.author.login : '', issue.commentsCount ? `${issue.commentsCount} comments` : ''].filter(Boolean).join(' · '),
              body: issue.body?.slice(0, 4000), url: issue.htmlUrl, created: issue.createdAt, updated: issue.updatedAt, number: issue.number,
            }))
          : (await listPullRequests(target.id, stateFilter, page)).map(pr => ({
              id: pr.id, title: pr.title, status: pr.draft ? 'draft' : pr.state,
              state: pr.state, draft: pr.draft, author: pr.author?.login || '',
              headBranch: pr.headBranch, baseBranch: pr.baseBranch, headSha: pr.headSha,
              commentsCount: pr.commentsCount,
              additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
              detail: [pr.author?.login ? '@' + pr.author.login : '', pr.headBranch + ' → ' + pr.baseBranch].filter(Boolean).join(' · '),
              body: pr.body?.slice(0, 4000), url: pr.htmlUrl, created: pr.createdAt, updated: pr.updatedAt, number: pr.number,
            }));
        return { items };
      } catch (error) {
        throw new Error(workItemsLoadError(error, feature));
      }
    }
    case 'tasks.agents': {
      return {
        agents: getStructuredAgentEntries()
          .filter(({ installed }) => installed)
          .map(({ agent, name, command }) => ({
            id: agent, name, brand: agentBrandKey(command, name) ?? command,
          })),
      };
    }
    case 'tasks.sendToAgent': {
      const target = await resolvePhoneProject(p.projectId);
      if (!target) throw new Error('Choose a project first.');
      let text = typeof p.prompt === 'string' ? p.prompt.trim() : '';
      if (!text || text.length > 16000) throw new Error('Enter a prompt of up to 16,000 characters.');
      const installed = getStructuredAgentEntries().filter((entry) => entry.installed);
      if (!installed.length) throw new Error('No installed coding agents are available on the desktop.');
      const chosen = typeof p.agent === 'string' && p.agent
        ? installed.find(({ agent }) => agent === p.agent)
        : installed[0];
      if (!chosen) throw new Error('That agent is unavailable on the desktop.');
      text = await secureOutgoing(text);
      const record = createProjectListChat(target.id, target.root_path);
      if (record.provider !== chosen.agent) {
        retargetStandaloneRecord(record.id, chosen.agent, { model: null, effort: null });
      }
      const state = await writePhoneChat(record.id, async (current) => {
        const pane = findPaneForRecord(current.id);
        const previousStop = pane === null ? undefined : getStructuredChat(current.provider, pane)?.stoppedTurn;
        await sendStandaloneStructuredMessage(current.id, text, []);
        const activePane = findPaneForRecord(current.id);
        const stopped = activePane === null ? undefined : getStructuredChat(current.provider, activePane)?.stoppedTurn;
        if (stopped?.reason === 'error' && stopped !== previousStop) {
          throw new Error(stopped.detail || 'The desktop could not send this message.');
        }
      });
      const updated = phoneChat(record.id);
      return {
        chat: {
          ...state,
          id: updated.id,
          title: updated.title || (typeof p.title === 'string' && p.title.trim()) || 'New thread',
          sub: `${target.name} · ${chosen.name}`,
          projectId: target.id,
          brand: state.brand || agentBrandKey(chosen.command, chosen.name) || chosen.command,
        },
      };
    }
    case 'tasks.list': {
      const id = typeof p.projectId === 'string' ? p.projectId : undefined;
      if (!id || get(tasks).some(t => t.projectId === id)) return snapshotTasks(id);
      // The desktop loads boards lazily. Read a closed board without changing the active one.
      const target = await resolvePhoneProject(id);
      if (!target) throw new Error('Project unavailable.');
      const saved = await readProjectState(id, target.root_path, 'tasks.json');
      const board = saved ? JSON.parse(saved) : [];
      return snapshotTasks(id, Array.isArray(board) ? board.filter(t => t?.projectId === id) : []);
    }
    case 'usage.limits': return snapshotUsage();
    case 'automations.runs': return snapshotAutomationRuns();
    case 'terminals.list': {
      rememberOpenProjects();
      const names = knownPhoneProjects;
      return { terminals: phoneTerminals().filter((session) => p.projectId === undefined || session.projectId === p.projectId)
        .slice(0, MAX_ITEMS).map(({ id, paneTitle, title, projectId, agentPreset, agentName, isRunning }) => ({
          id, title: paneTitle || agentName || title, projectId, project: projectId ? names.get(projectId)?.name : undefined,
          brand: agentBrandKey(agentPreset ?? '', agentName ?? ''), running: isRunning,
        })) };
    }
    case 'terminals.agents':
    case 'terminals.launch': {
      const projectId = p.projectId;
      const target = await resolvePhoneProject(projectId);
      if (typeof projectId !== 'string' || !target) throw new Error('Select a project first.');
      if (method === 'terminals.launch' && !get(projects).has(projectId)) {
        await openProjectByPath(target.root_path);
        if (!get(projects).has(projectId)) throw new Error('Open this project on the desktop first.');
      }
      const agents = terminalAgents(projectId);
      if (method === 'terminals.agents') return { agents: agents.map(({ command, name }) => ({ command, name, brand: agentBrandKey(command, name) ?? command })) };
      const selected = agents.find(({ command }) => command === p.command);
      if (!selected) throw new Error('This CLI is unavailable in the desktop launcher.');
      if (phoneTerminalLaunches.has(projectId)) throw new Error('A terminal is already starting in this project.');
      phoneTerminalLaunches.add(projectId);
      try {
        const id = await quickSpawnAgent(selected.command, { projectId, view: 'terminal', worktreePath: null });
        if (id === null) throw new Error('Spacron could not launch this CLI.');
        return { id, title: selected.name, projectId, project: target.name,
          brand: agentBrandKey(selected.command, selected.name), running: true };
      } finally {
        phoneTerminalLaunches.delete(projectId);
      }
    }
    case 'terminals.read':
    case 'terminals.input': {
      const session = phoneTerminals().find(({ id }) => id === p.id);
      if (!session) throw new Error('This terminal is no longer available.');
      if (method === 'terminals.input') {
        if (!session.isRunning) throw new Error('This terminal has stopped.');
        if (typeof p.data !== 'string' || !p.data.length || p.data.length > 8000) throw new Error('Invalid terminal input.');
        writeToSession(session.id, p.data);
        return { accepted: true };
      }
      const end = getSessionOutputProduced(session.id);
      const available = getSessionOutputLength(session.id);
      const cursor = typeof p.cursor === 'number' && Number.isSafeInteger(p.cursor) ? p.cursor : -1;
      const reset = cursor < end - available || cursor < 0 || cursor > end;
      const output = getSessionOutputTail(session.id, reset ? available : end - cursor);
      return { output, cursor: end, reset, running: session.isRunning, ...getTerminalGeometry(session.id) };
    }
    case 'projects.list': {
      return { projects: await serializePhoneProjects() };
    }
    case 'projects.reorder': {
      const id = typeof p.id === 'string' ? p.id : '';
      const direction = p.direction === 'up' || p.direction === 'down' ? p.direction : null;
      if (!id || !direction) throw new Error('Choose a project and direction.');
      const list = await listAllPhoneProjects();
      const currentIndex = list.findIndex((item) => item.id === id);
      if (currentIndex < 0) throw new Error('Project is unavailable');
      const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
      if (targetIndex >= 0 && targetIndex < list.length) {
        const current = list[currentIndex];
        const target = list[targetIndex];
        if (current.pinned === target.pinned) {
          const recents = useWorkspaceStore.getState().recentWorkspaces;
          if (current.workspaceId === target.workspaceId) {
            const paths = recents.find((w) => w.id === current.workspaceId)?.project_paths ?? [];
            const from = paths.indexOf(current.path);
            const to = paths.indexOf(target.path);
            if (from >= 0 && to >= 0) reorderWorkspaceProject(current.workspaceId, from, to);
          } else {
            const from = recents.findIndex((w) => w.id === current.workspaceId);
            const to = recents.findIndex((w) => w.id === target.workspaceId);
            if (from >= 0 && to >= 0) reorderRecentWorkspaces(from, to);
          }
          try {
            localStorage.setItem('spacron.hud.projectSort', 'custom');
            window.dispatchEvent(new CustomEvent('spacron:project-sort-changed', { detail: 'custom' }));
          } catch { /* storage/window unavailable */ }
        }
      }
      return { projects: await serializePhoneProjects() };
    }
    case 'projects.icon.get':
    case 'projects.icon.set': {
      const project = await resolvePhoneProject(p.id);
      if (!project) throw new Error('Project is unavailable');
      if (method === 'projects.icon.set') {
        if (typeof p.icon !== 'string' || !PROJECT_ICON_CHOICES.has(p.icon)) throw new Error('Unknown project icon');
        setProjectIcon(project.id, project.root_path, p.icon);
        return { icon: p.icon };
      }
      const icon = projectIconFor(get(allProjectSettings), project.root_path, project.id);
      return /^https:\/\//i.test(icon) ? { uri: icon } : mobileIconImage(icon).then((uri) => ({ uri }));
    }
    case 'chats.list': return { chats: buildChatList(p.scope === 'standalone' ? 'standalone' : typeof p.projectId === 'string' ? p.projectId : undefined) };
    case 'chats.answer': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      if (pane === null) throw new Error('This question is no longer active.');
      const asking = getStructuredChat(record.provider, pane)?.approvals.find(a => a.requestId === p.requestId);
      const questions = asking ? approvalQuestionsFor(asking) : undefined;
      if (!asking || !questions || p.key !== JSON.stringify([pane, record.provider, asking.requestId, questions])) {
        throw new Error('This question has changed. Refresh the chat.');
      }
      const raw = p.answers;
      if (!Array.isArray(raw) || raw.length !== questions.length) throw new Error('Answer each question.');
      const answers: AskAnswer[] = questions.map((q,i) => {
        const a = raw[i];
        if (!Array.isArray(a?.optionIds) || typeof a.other !== 'string' || a.other.length > 4000 ||
            (!q.allowOther && a.other) || (!q.multiple && a.optionIds.length > 1) ||
            a.optionIds.some((id: unknown) => !q.options.some(o => o.id === id))) {
          throw new Error('Invalid answer.');
        }
        return {optionIds: a.optionIds, other: a.other.trim()};
      });
      const files = phoneAttachments(p);
      if (files.length) {
        const attachTo = p.attachTo;
        if (!asking.questions?.length || typeof attachTo !== 'number' || !questions[attachTo]?.allowOther) {
          throw new Error('This question cannot take a file.');
        }
        const attachments = [];
        for (const file of files) {
          const name = file.photo ? file.name : 'phone-' + file.name;
          const path = await invoke<string>('save_pasted_image', { name, data: Array.from(file.bytes) });
          attachments.push({ path, name, isImage: file.photo });
        }
        answers[attachTo].attachments = attachments;
      }
      if (!allAnswered(questions, answers)) throw new Error('Answer each question.');
      if (asking.questions?.length) {
        await answerStructuredChatApproval(record.provider, pane, asking.requestId, 'accept', undefined, answers);
      } else {
        const chosenId = answers[0]?.optionIds[0];
        if (asking.options?.length) {
          const picked = asking.options.find((option) => option.id === chosenId);
          const kind = (picked?.kind ?? '').toLowerCase();
          const decision = kind.includes('reject') ? 'decline' : kind.includes('always') ? 'acceptForSession' : 'accept';
          await answerStructuredChatApproval(record.provider, pane, asking.requestId, decision, picked?.id);
        } else {
          const decision = chosenId === 'decline' ? 'decline' : chosenId === 'acceptForSession' ? 'acceptForSession' : 'accept';
          await answerStructuredChatApproval(record.provider, pane, asking.requestId, decision);
        }
      }
      return { answered: true };
    }
    case 'visuals.controls': {
      if (typeof p.file !== 'string' || !/^[A-Za-z0-9][\w.-]{0,250}\.html$/.test(p.file)) throw new Error('Invalid visual.');
      let folder: string | undefined;
      if (p.bot === true) {
        const bot = visibleBots().find(entry => entry.id === p.id);
        if (bot) folder = botVisualFolder(bot);
      } else {
        const record = phoneChat(p.id);
        const pane = findPaneForRecord(record.id);
        folder = isSafeVisualsKey(record.visualsKey)
          ? record.visualsKey
          : pane !== null ? visualsKeyFromSpot(structuredVisualsSpot(pane)) ?? undefined : undefined;
      }
      if (!folder) return null;
      const key = visualKey(folder, p.file);
      if (p.controls !== undefined) saveControls(key, p.controls);
      return readControls(key);
    }
    case 'chats.media': {
      const record = phoneChat(p.id);
      if (typeof p.path !== 'string' || !phoneMediaFiles.get(record.id)?.has(p.path)) throw new Error('This file is not in the chat.');
      const offset = typeof p.offset === 'number' && Number.isSafeInteger(p.offset) && p.offset > 0 ? p.offset : 0;
      const { phoneChatMedia } = await import('./phone-chat-media');
      return phoneChatMedia(record.cwd, p.path, offset);
    }
    case 'chats.history': {
      const record = phoneChat(p.id);
      const windowed = typeof p.arenaLimit === 'number' && Number.isInteger(p.arenaLimit);
      const limit = windowed ? Math.max(1, Math.min(5000, Number(p.arenaLimit))) : 5000;
      // `steps`: the phone folds finished turns, so it can take their steps too.
      const result = buildChatHistory(record, limit, true, windowed, p.steps === true ? 400 : 0);
      if (windowed) {
        // Bound the total inline diff across all files on mobile.
        let budget = 32000;
        for (const file of result.changedFiles) {
          file.diff = file.diff?.map(line => {
            const part = line.slice(0, Math.min(500, budget));
            budget -= part.length;
            return part;
          }).filter(Boolean);
        }
      }
      const pane = findPaneForRecord(record.id);
      const key = isSafeVisualsKey(record.visualsKey)
        ? record.visualsKey
        : pane === null ? undefined : visualsKeyFromSpot(structuredVisualsSpot(pane)) ?? undefined;
      const cached = new Set(Array.isArray(p.cachedMedia) ? p.cachedMedia : []);
      let remaining = 2_000_000;
      let reads = 12;
      for (const message of [...result.messages].reverse()) {
        const paths = message.images;
        delete message.images;
        if (cached.has(message.id) || remaining <= 0 || reads <= 0) continue;
        if (paths?.length) {
          const images = await imageDataUrlsFor(paths.slice(0, Math.min(reads, 4)));
          reads -= Math.min(paths.length, 4);
          message.images = images.filter(uri => {
            if (uri.length > remaining) return false;
            remaining -= uri.length;
            return true;
          });
        }
        if (!key || message.kind !== 'assistant') continue;
        for (const match of message.text.matchAll(/^ *::spacron-visual\{[^\n]*?file="([\w.-]+\.html)"/gm)) {
          if (reads-- <= 0) break;
          const file = match[1];
          const html = await invoke<string>('chat_visuals_read', {key, file}).catch(() => '');
          if (html && html.length <= remaining) {
            remaining -= html.length;
            (message.visuals ??= {})[file] = html;
          }
        }
      }
      return {...result, title:record.title || 'New thread', queue: listPhoneChatQueue(record.id)};
    }
    case 'chats.create': {
      if (p.projectId === undefined) {
        const record = createDraftStandaloneStructuredChat();
        return { id: record.id, title: 'New thread', ...phoneChatState(record) };
      }
      const project = await resolvePhoneProject(p.projectId);
      if (!project) throw new Error('Select a project first.');
      const record = createProjectListChat(project.id, project.root_path);
      return { id: record.id, title: 'New thread', projectId: project.id, ...phoneChatState(record) };
    }
    case 'chats.delete': {
      const record = phoneChat(p.id);
      if (!record.standalone && !record.listChat) throw new Error('Manage this pane chat on the desktop.');
      if (phoneChatState(record).busy && record.view !== 'terminal') throw new Error('Wait for the current turn to finish.');
      phoneChatWrites.add(record.id);
      try {
        if (!await removeStandaloneStructuredChat(record.id)) throw new Error('Chat is unavailable.');
        if (record.standalone && get(selectedStandaloneChatId) === record.id) {
          const next = listStandaloneStructuredRecords()[0];
          if (!get(standaloneChatOpen)) selectedStandaloneChatId.set(next?.id ?? null);
          else if (next) showStandaloneStructuredChat(next.id);
          else startStandaloneStructuredChat();
        } else if (record.listChat && record.projectId && get(projectListChat)?.recordId === record.id) {
          await openNextProjectChat(record.projectId, record.id, record.cwd).catch(() => {
            if (get(projectListChat)?.recordId === record.id) closeProjectListChat();
          });
        }
        return { deleted: true };
      } finally {
        phoneChatWrites.delete(record.id);
      }
    }
    case 'chats.update': {
      const record = phoneChat(p.id);
      await updatePhoneChat(record, phoneChatState(record).busy, p.action, p.preset);
      return { updated: true };
    }
    case 'chats.menu': return { rows: await phoneChatMenu(phoneChat(p.id)) };
    case 'chats.export': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      const history = structuredSessionHistory(record.id, 5000);
      const input = {
        items: mergeLiveItems(history.items, pane === null ? [] : getStructuredChat(record.provider, pane)?.items ?? []),
        agentName: phoneChatState(record).author,
        root: record.cwd,
        truncated: history.hasMore,
      };
      const { chatToMarkdown, exportChat } = await import('$lib/services/chat-export');
      if (p.format === 'html' || p.format === 'md') return { path: await exportChat(input, p.format) };
      if (p.format !== 'share') throw new Error('Choose how to export this chat.');
      const text = chatToMarkdown(input);
      return { text: text.length > MAX_SHARED_CHAT ? text.slice(0, MAX_SHARED_CHAT) + '\n\n_The rest was left out. Save it on the computer for the whole chat._\n' : text };
    }
    case 'chats.task.output': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      const state = pane === null ? null : getStructuredChat(record.provider, pane);
      const task = state?.backgroundTasks?.find((entry) => entry.id === p.taskId);
      if (!task) return { text: '', running: false };
      const streamed = state?.items.find((item) => item.id === task.id)?.toolOutput ?? '';
      const outputFile = task.outputFile?.trim() || '';
      if (outputFile) {
        try {
          const text = await invoke<string>('fs_tail_task_output', { path: outputFile });
          return { text: text || streamed, running: true };
        } catch {
          return { text: streamed, running: true };
        }
      }
      return { text: streamed, running: true };
    }
    case 'chats.task': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      const task = pane === null ? undefined
        : getStructuredChat(record.provider, pane)?.backgroundTasks?.find((entry) => entry.id === p.taskId);
      if (pane === null || !task) throw new Error('This task has finished.');
      const { openBackgroundTaskInTerminal } = await import('$lib/services/structured-chat/background-task-terminal');
      const id = await openBackgroundTaskInTerminal({
        chatSessionId: pane, agent: record.provider, task, cwd: record.cwd,
        savedThreadId: record.id, standalone: record.standalone, reveal: false,
      });
      if (id === null) throw new Error('Could not open a terminal for this task.');
      phoneTaskTerminals.add(id);
      const session = phoneTerminals().find((entry) => entry.id === id);
      return { id, title: session?.title ?? task.description, projectId: record.projectId ?? '',
        project: get(projects).get(record.projectId ?? '')?.name ?? '', running: session?.isRunning ?? true };
    }
    case 'away.summary': {
      const awayMs = p.awayMs;
      if (typeof awayMs !== 'number' || !Number.isFinite(awayMs) || awayMs <= 0) throw new Error('Invalid time away.');
      if (!get(awaySummaryEnabled)) return { rows: [], more: 0 };
      const [{ AWAY_LABEL, AWAY_MAX_ROWS, currentAwayRows }, { awayDuration, awayHeadline }] = await Promise.all([
        import('$lib/services/away-rows'), import('$lib/services/away-summary'),
      ]);
      const now = Date.now();
      const rows = currentAwayRows(now - awayMs, now);
      return {
        headline: rows.length ? awayHeadline(rows) : '',
        duration: awayDuration(awayMs),
        more: Math.max(0, rows.length - AWAY_MAX_ROWS),
        rows: rows.slice(0, AWAY_MAX_ROWS).map((row) => {
          const record = row.paneId === null ? null : recordForPane(row.paneId);
          return {
            key: row.key, outcome: row.outcome, label: AWAY_LABEL[row.outcome],
            title: row.title || row.agentName, agentName: row.agentName,
            project: row.projectId ? get(projects).get(row.projectId)?.name : undefined,
            projectId: row.projectId ?? undefined, detail: row.detail.slice(0, 300),
            chatId: record && !record.archived && !record.hidden && !record.side ? record.id : undefined,
          };
        }),
      };
    }
    case 'chats.details': {
      const record = phoneChat(p.id);
      return phoneChatDetails(record, await resolvePhoneProject(record.projectId), phoneChatState(record).busy);
    }
    case 'chats.workspace': {
      const project = await resolvePhoneProject(phoneChat(p.id).projectId);
      let warning: string | undefined;
      await writePhoneChat(p.id, (record) => setPhoneChatWorkspace(record, project, {
        ...p, onWarning: (message) => { warning = message; },
      }));
      return { ...await phoneChatDetails(phoneChat(p.id), project, false), warning };
    }
    case 'chats.merge': {
      const project = await resolvePhoneProject(phoneChat(p.id).projectId);
      let result = { merged: false, message: '' };
      await writePhoneChat(p.id, async (record) => { result = await mergePhoneChat(record, project); });
      return result;
    }
    case 'chats.agents': {
      const record = phoneChat(p.id);
      return {
        agents: getStructuredAgentEntries().filter(({ agent, installed }) => installed || agent === record.provider).map(({ agent, name, command }) => ({
          id: agent, name, command, brand: agentBrandKey(command, name) ?? command,
        })),
        terminalAgents: getTerminalAgentEntries().filter(({ installed }) => installed).map(({ command, name }) => ({
          id: command, command, name, brand: agentBrandKey(command, name) ?? command,
        })),
      };
    }
    case 'chats.terminal': {
      const record = phoneChat(p.id);
      if (record.arenaMetrics) throw new Error('Arena competitors stay in chat view.');
      if (!record.standalone && !record.listChat) throw new Error('Manage this pane chat on the desktop.');
      const action = p.action === 'chat' || p.action === 'relaunch' ? p.action : 'open';
      if (action === 'chat') {
        phoneChatWrites.add(record.id);
        try {
          const ok = await switchTerminalThreadToChat(record.id);
          if (!ok) throw new Error('This CLI does not support Chat view.');
        } finally {
          phoneChatWrites.delete(record.id);
        }
        const updated = phoneChat(record.id);
        return { id: updated.id, title: updated.title || 'New thread', ...phoneChatState(updated) };
      }
      if (action === 'relaunch') {
        phoneChatWrites.add(record.id);
        try {
          const sid = await launchTerminalThread(record.id, { restart: true, resumeId: record.nativeSessionId });
          if (sid === null) throw new Error('Spacron could not relaunch this terminal.');
        } finally {
          phoneChatWrites.delete(record.id);
        }
        const updated = phoneChat(record.id);
        return { id: updated.id, title: updated.title || 'New thread', ...phoneChatState(updated) };
      }
      const command = typeof p.command === 'string' && p.command.trim() ? p.command.trim() : undefined;
      const model = typeof p.model === 'string' ? p.model : p.model === null ? null : undefined;
      const effort = typeof p.effort === 'string' ? p.effort : p.effort === null ? null : undefined;
      if (command) {
        const knownStructured = getStructuredAgentEntries().some((entry) => entry.command === command || entry.agent === command);
        const knownTerminal = getTerminalAgentEntries().some((entry) => entry.command === command && entry.installed);
        const sameCurrent = command === record.preset || command === commandForStructuredAgent(record.provider);
        if (!knownStructured && !knownTerminal && !sameCurrent) {
          throw new Error('This CLI is unavailable on the desktop.');
        }
      }
      const resolvedCommand = command
        ? (getStructuredAgentEntries().find((entry) => entry.agent === command)?.command ?? command)
        : undefined;
      phoneChatWrites.add(record.id);
      try {
        const sid = await switchThreadToTerminal(record.id, { command: resolvedCommand, model, effort });
        if (sid === null) throw new Error('Spacron could not open this CLI in terminal.');
      } finally {
        phoneChatWrites.delete(record.id);
      }
      const updated = phoneChat(record.id);
      return { id: updated.id, title: updated.title || 'New thread', ...phoneChatState(updated) };
    }
    case 'chats.models':
    case 'chats.models.add':
    case 'chats.models.remove':
    case 'chats.configure': {
      const record = phoneChat(p.id);
      if (method === 'chats.configure' && record.arenaMetrics) {
        throw new Error('Arena competitors keep their assigned model.');
      }
      const agent = getStructuredAgentEntries().find(({ agent, installed }) => agent === p.agent && (installed || agent === record.provider));
      if (!agent) throw new Error('This agent is unavailable on the desktop.');
      const pane = findPaneForRecord(record.id);
      const live = pane !== null && record.provider === agent.agent ? getStructuredChat(record.provider, pane) : null;
      const models = async () => {
        const resolved = resolveStructuredAgentModels(agent.agent, live);
        const loaded = live?.models?.length ? resolved : await loadStructuredAgentModels(agent.agent, false, record.cwd).catch(() => []);
        const base = (loaded.length ? loaded : resolved).filter(({ supported }) => supported !== false);
        const custom = customModelsForAgent(get(customAgentModels), agent.command);
        return mergeCustomAgentModels(base, custom);
      };
      const serializeModels = (list: Awaited<ReturnType<typeof models>>) => {
        const customMap = get(customAgentModels);
        return [...new Map(list.map(({ id, label, reasoningEfforts }) => [id, {
          id, label,
          custom: hasCustomModel(customMap, agent.command, id),
          efforts: (reasoningEfforts ?? []).filter((level) => level !== 'default')
            .map((level) => ({ id: level, label: REASONING_LABELS[level] ?? level })),
        }]) ).values()].slice(0, MAX_ITEMS);
      };
      if (method === 'chats.models.add') {
        const slug = typeof p.model === 'string' ? p.model : '';
        const label = typeof p.label === 'string' ? p.label.slice(0, 120) : undefined;
        let added: { id: string; label?: string } | null = null;
        customAgentModels.update((map) => {
          const result = addCustomAgentModel(map, agent.command, slug, label);
          if (!result) return map;
          added = result.entry;
          return result.next;
        });
        if (!added) throw new Error('Enter a valid model slug (letters, digits, ., _, :, /, @, -, or []).');
        return { added, models: serializeModels(await models()) };
      }
      if (method === 'chats.models.remove') {
        const slug = typeof p.model === 'string' ? p.model.trim() : '';
        if (!slug) throw new Error('Choose a custom model to remove.');
        customAgentModels.update((map) => removeCustomAgentModel(map, agent.command, slug));
        return { removed: slug, models: serializeModels(await models()) };
      }
      if (method === 'chats.models') return models().then((list) => ({
        models: serializeModels(list),
      }));
      const { model, effort } = p;
      if (model !== undefined && model !== null && typeof model !== 'string') throw new Error('Choose a model.');
      if (effort !== undefined && typeof effort !== 'string') throw new Error('Choose a reasoning level.');
      if (model === undefined && effort === undefined) throw new Error('Choose a model.');
      return writePhoneChat(record.id, async (current) => {
        const sameAgent = current.provider === agent.agent;
        const targetModel = model === undefined ? (sameAgent ? current.model : null) : model;
        const list = await models();
        if (model && !list.some(({ id }) => id === model)) throw new Error('This model is unavailable.');
        if (effort !== undefined && effort !== 'default') {
          const found = list.find(({ id }) => id === (targetModel ?? list.find(({ isDefault }) => isDefault)?.id));
          if (!found?.reasoningEfforts?.includes(effort as never)) throw new Error('This model does not support that reasoning level.');
        }
        const nextEffort = effort ?? (sameAgent ? current.effort : null);
        const currentPane = findPaneForRecord(current.id);
        if (model === null && effort === undefined && sameAgent) return;
        if (currentPane === null) {
          retargetStandaloneRecord(current.id, agent.agent, { model: targetModel, effort: nextEffort });
        } else if (current.standalone || current.listChat) {
          // Answers at once; the agent changes over in the background.
          await switchStandaloneStructuredAgent(current.id, agent.agent, { model: targetModel, effort: nextEffort });
        } else if (!await switchStructuredAgent(currentPane, agent.agent, { model: targetModel, ...(effort !== undefined || !sameAgent ? { effort: nextEffort } : {}) })) {
          throw new Error('The desktop could not switch this chat.');
        }
      });
    }
    case 'chats.stop': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      if (pane !== null) await interruptStructuredChat(record.provider, pane);
      return { ok: true };
    }
    case 'chats.queue.remove': {
      const record = phoneChat(p.id);
      const queueId = typeof p.queueId === 'string' ? p.queueId : '';
      if (!queueId) throw new Error('Choose a queued message.');
      return { ok: true, queue: removePhoneChatQueued(record.id, queueId) };
    }
    case 'chats.send': {
      let text = typeof p.text === 'string' ? p.text.trim() : '';
      if (!text || text.length > 16000) throw new Error('Enter a message of up to 16,000 characters.');
      const record = phoneChat(p.id);
      const currentState = phoneChatState(record);
      if (!currentState.writable) throw new Error('Open this chat on the desktop to continue.');
      // Handle Spacron's /compact command directly from mobile composer.
      if (/^\/(?:compact|summarize)\s*$/i.test(text)) {
        const activePane = findPaneForRecord(record.id) ?? (record.standalone || record.listChat ? await ensureStandaloneRecordStarted(record.id) : null);
        if (activePane === null) throw new Error('Open this chat on the desktop to compact its context.');
        const status = await startBackgroundCompact(record.provider, activePane);
        return { ...phoneChatState(phoneChat(record.id)), compacted: status };
      }
      // Handle Spacron's /rewind [--files] command directly from mobile composer.
      const rewindMatch = /^\/(?:rewind|undo)(?:\s+([\s\S]*))?$/i.exec(text);
      if (rewindMatch) {
        if (record.view === 'terminal' || record.arenaMetrics || record.side || !(record.standalone || record.listChat)) {
          throw new Error('This chat cannot be rewound from the phone.');
        }
        if (currentState.busy) throw new Error('Stop the running turn before rewinding.');
        const restoreFiles = /^(--files|files|-f)\b/i.test((rewindMatch[1] ?? '').trim());
        let filesRestored: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } | undefined;
        const chatState = await writePhoneChat(p.id, async (activeRecord) => {
          const pane = await ensureStandaloneRecordStarted(activeRecord.id);
          const res = await rewindStructuredSessionDetailed(pane, { restoreFiles });
          if (!res.ok) throw new Error(res.error || 'Could not rewind this conversation.');
          filesRestored = res.filesRestored;
        });
        return { ...chatState, rewound: true, ...(filesRestored ? { filesRestored } : {}) };
      }
      // Handle Spacron's /secret command privately so the raw value never enters history or queues.
      const secretMatch = /^\/secret(?:\s+([\s\S]*))?$/i.exec(text);
      let display = text;
      if (secretMatch) {
        const parsed = parseSecretCommand(secretMatch[1] ?? '');
        if (!parsed.ok) throw new Error(parsed.error);
        const filePath = await storeMaskedSecret(parsed.name, parsed.value);
        text = buildSecretAgentPrompt(parsed.name, filePath, parsed.note);
        display = `/secret ${parsed.name}=${maskSecretValue(parsed.value)}${parsed.note ? ` ${parsed.note}` : ''}`;
      } else {
        text = await secureOutgoing(text);
        display = text;
      }
      const shouldQueue = p.queue === true || currentState.busy || (phoneChatQueues.get(record.id)?.length ?? 0) > 0;
      if (shouldQueue) {
        const images: string[] = [];
        for (const attachment of phoneAttachments(p)) {
          const path = await invoke<string>('save_pasted_image', {
            name: attachment.photo ? attachment.name : 'phone-' + attachment.name,
            data: Array.from(attachment.bytes),
          });
          if (attachment.photo) images.push(path);
          else text += '\n\nAttached file: ' + path;
        }
        const queue = enqueuePhoneChat(record.id, { text, images, display });
        return { ...phoneChatState(record), queued: true, queue };
      }
      return writePhoneChat(p.id, async (activeRecord) => {
        const images: string[] = [];
        for (const attachment of phoneAttachments(p)) {
          const path = await invoke<string>('save_pasted_image', {
            name:attachment.photo ? attachment.name : 'phone-'+attachment.name,
            data:Array.from(attachment.bytes),
          });
          if (attachment.photo) images.push(path);
          else text += '\n\nAttached file: '+path;
        }
        await deliverPhoneMessage(activeRecord, text, images);
      });
    }
    case 'chats.revise': {
      const typed = typeof p.text === 'string' ? p.text.trim() : '';
      if (!typed || typed.length > PHONE_MESSAGE_LIMIT) throw new Error('Enter a message of up to 16,000 characters.');
      const messageId = typeof p.messageId === 'string' ? p.messageId : '';
      if (!messageId) throw new Error('Choose a message to edit.');
      const record = phoneChat(p.id);
      if (record.view === 'terminal' || record.arenaMetrics || record.side || !(record.standalone || record.listChat)) {
        throw new Error('Messages in this chat cannot be edited.');
      }
      if (phoneChatQueues.get(record.id)?.length) throw new Error('Remove the queued messages first.');
      const text = await secureOutgoing(typed);
      const restoreFiles = p.restoreFiles === true;
      let restored: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } | undefined;
      const chatState = await writePhoneChat(p.id, async (activeRecord) => {
        const res = await revisePhoneChat(activeRecord, messageId, text,
          (images) => deliverPhoneMessage(activeRecord, text, images), { restoreFiles });
        restored = res.filesRestored;
      });
      return restored ? { ...chatState, filesRestored: restored } : chatState;
    }
    case 'chats.rewind': {
      const record = phoneChat(p.id);
      if (record.view === 'terminal' || record.arenaMetrics || record.side || !(record.standalone || record.listChat)) {
        throw new Error('This chat cannot be rewound from the phone.');
      }
      if (phoneChatQueues.get(record.id)?.length) throw new Error('Remove the queued messages first.');
      const messageId = typeof p.messageId === 'string' && p.messageId ? p.messageId : undefined;
      const restoreFiles = p.restoreFiles === true;
      if (p.verifyOnly === true) {
        const items = recordItemsSnapshot(record.id);
        const cut = items.map((item) => item.kind === 'user' && (!messageId || item.id === messageId)).lastIndexOf(true);
        const checkpoint = cut >= 0 ? record.turnCheckpoints?.[items[cut].id] : undefined;
        if (!checkpoint) return { ok: false, toRestore: [], toRemove: [], reason: 'No Git checkpoint was recorded for that turn.' };
        return verifyTurnCheckpoint(checkpoint.root, checkpoint.id);
      }
      let filesRestored: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } | undefined;
      const chatState = await writePhoneChat(p.id, async (activeRecord) => {
        const pane = await ensureStandaloneRecordStarted(activeRecord.id);
        const res = await rewindStructuredSessionDetailed(pane, { turnId: messageId, restoreFiles });
        if (!res.ok) throw new Error(res.error || 'Could not rewind this conversation.');
        filesRestored = res.filesRestored;
      });
      return { ok: true, chat: chatState, ...(filesRestored ? { filesRestored } : {}) };
    }
    case 'chats.compact': {
      const record = phoneChat(p.id);
      if (record.view === 'terminal') throw new Error('Terminal threads cannot be compacted.');
      const activePane = findPaneForRecord(record.id) ?? (record.standalone || record.listChat ? await ensureStandaloneRecordStarted(record.id) : null);
      if (activePane === null) throw new Error('Open this chat on the desktop to compact its context.');
      if (p.action === 'cancel') {
        cancelQueuedBackgroundCompact(activePane);
        return { status: 'idle', chat: phoneChatState(phoneChat(record.id)) };
      }
      const status = await startBackgroundCompact(record.provider, activePane);
      return { status, chat: phoneChatState(phoneChat(record.id)) };
    }
    case 'chats.reopen': {
      const projectId = typeof p.projectId === 'string' && p.projectId ? p.projectId : null;
      const reopened = reopenLatestClosedChat(projectId);
      if (!reopened) return { chat: null };
      const chat = phoneChatState(reopened);
      rememberOpenProjects();
      return {
        chat: {
          id: reopened.id,
          title: reopened.title || 'New thread',
          ...chat,
          projectId: reopened.projectId,
          project: reopened.projectId ? knownPhoneProjects.get(reopened.projectId)?.name : undefined,
          phase: phoneChatPhase(reopened, chat),
          updatedAt: reopened.updatedAt,
          pinned: reopened.pinned === true,
        },
      };
    }
    case 'chats.subagent.detail':
    case 'chats.subagent.cancel':
    case 'chats.subagent.reply': {
      const record = phoneChat(p.id);
      const pane = findPaneForRecord(record.id);
      const subagentId = typeof p.subagentId === 'string' ? p.subagentId : '';
      if (pane === null || !subagentId) throw new Error('This sub-agent is no longer available.');
      const child = getStructuredSubagents(record.provider, pane).find((entry) => entry.id === subagentId);
      if (!child) throw new Error('This sub-agent is no longer available.');
      if (method === 'chats.subagent.cancel') {
        await cancelStructuredSubagent(record.provider, pane, subagentId);
        return { ok: true };
      }
      if (method === 'chats.subagent.reply') {
        const answer = typeof p.answer === 'string' ? p.answer.trim() : '';
        if (!answer || answer.length > 8000) throw new Error('Enter a reply of up to 8,000 characters.');
        await answerStructuredSubagent(record.provider, pane, subagentId, answer);
        return { ok: true };
      }
      const childPane = child.childSessionId != null && child.view === 'chat' ? child.childSessionId : null;
      const childAgent = childPane != null ? get(structuredChatPanes)[childPane] : undefined;
      const liveChildItems = childPane != null && childAgent ? (getStructuredChat(childAgent, childPane)?.items ?? []) : [];
      const sourceItems = liveChildItems.length > 0 ? liveChildItems : (child.items ?? []);
      const items = sourceItems.slice(-120).map((item) => ({
        id: item.id,
        kind: item.kind,
        text: (item.text ?? '').slice(0, 6000),
        ...(item.toolName ? { toolName: item.toolName } : {}),
        ...(item.toolInput ? { toolInput: item.toolInput.slice(0, 2000) } : {}),
        ...(item.toolOutput ? { toolOutput: item.toolOutput.slice(0, 4000) } : {}),
        ...(item.toolStatus ? { toolStatus: item.toolStatus } : {}),
        ...(item.time ? { time: item.time } : {}),
      }));
      const isActive = ['starting', 'running', 'needs-input'].includes(child.status);
      return {
        id: child.id,
        name: child.name || getAgentDisplayName(child.agent) || child.agent,
        provider: getAgentDisplayName(child.agent) || child.agent,
        brand: agentBrandKey(child.agent, child.agent) ?? child.agent,
        model: child.model ?? null,
        origin: child.origin ?? 'spacron',
        branch: child.branch ?? null,
        status: child.status,
        startedAt: child.startedAt,
        completedAt: child.completedAt ?? null,
        assignment: child.assignment.slice(0, 4000),
        exitDetail: child.exit?.detail?.slice(0, 1000) ?? null,
        output: child.output?.slice(0, 12000) ?? null,
        question: child.question?.slice(0, 1000) ?? null,
        items,
        log: (child.log ?? []).slice(-40).map((entry) => ({
          at: entry.at,
          kind: entry.kind,
          text: (entry.text ?? '').slice(0, 400),
        })),
        canCancel: isActive,
        canReply: child.status === 'needs-input',
      };
    }
    case 'desktop.prefs.get':
    case 'desktop.prefs.set': {
      if (method === 'desktop.prefs.set') {
        if (typeof p.backgroundAutoCompact === 'boolean') backgroundAutoCompact.set(p.backgroundAutoCompact);
        if (typeof p.agentAutoUpdateOnIdle === 'boolean') agentAutoUpdateOnIdle.set(p.agentAutoUpdateOnIdle);
      }
      const updates = get(agentUpdates);
      const pendingCliUpdates = Object.values(updates.byCommand).filter((info) => info.updateAvailable).length;
      return {
        backgroundAutoCompact: get(backgroundAutoCompact),
        agentAutoUpdateOnIdle: get(agentAutoUpdateOnIdle),
        pendingCliUpdates,
        updatingClis: updates.updating.length,
      };
    }
    case 'bots.list': {
      const hidden = new Set(get(hiddenBotIds));
      let hostState = get(botHostState);
      if (!Object.keys(hostState).length) {
        hostState = await refreshBotState().catch(() => hostState);
      }
      const all = visibleBots().slice(0, MAX_ITEMS);
      const serialize = (bot: (typeof all)[number]) => {
        const running = runsFor(hostState, bot).some((run) => run.status === 'running');
        return {
          id: bot.id, name: bot.name, agent: bot.agent, schedule: bot.schedule, enabled: bot.enabled,
          avatar: iconReference(bot.avatar ?? DEFAULT_AVATAR),
          running,
          status: running ? 'Running' : undefined,
        };
      };
      return {
        bots: all.filter((bot) => !hidden.has(bot.id)).map(serialize),
        hiddenBots: all.filter((bot) => hidden.has(bot.id)).map(serialize),
      };
    }
    case 'bots.hide': {
      if (p.all === true && p.hidden === false) {
        unhideAllBots();
        return { ok: true };
      }
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('Bot is unavailable');
      const hidden = Boolean(p.hidden);
      setBotHidden(bot.id, hidden);
      return { ok: true, id: bot.id, hidden };
    }
    case 'bots.edit.get':
    case 'bots.edit.models':
    case 'bots.edit.save': {
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('Bot is unavailable');
      const agents = botAgents();
      const connectors = connectorChoices(bot.boxId).map(({ key, name, usable }) => ({ key, name, usable }));
      const local = bot.boxId === LOCAL_HOST;
      const imageProviders = botMediaProviders('image');
      const videoProviders = botMediaProviders('video');
      if (method === 'bots.edit.get') {
        const { name, instructions, enabled, schedule, time, day, agent, model, soul, starterPrompts, access, projectDir,
          browser, browserVisible, canCreateBots, computerUse, voiceOver, voiceOverProvider, voiceOverModel, imageProvider, videoProvider } = bot;
        return {
          name, instructions, enabled, schedule,
          values: { name, instructions, enabled, schedule, time, day, agent, model: model ?? '', soul: soul ?? '',
            starterPrompts: starterPrompts ?? [], access, projectDir: projectDir ?? '', browser, browserVisible: !!browserVisible,
            canCreateBots, computerUse, voiceOver: !!voiceOver, voiceOverProvider: voiceOverProvider ?? '',
            voiceOverModel: voiceOverModel ?? '', imageProvider: imageProvider ?? '', videoProvider: videoProvider ?? '',
            mcpKeys: bot.mcpKeys ?? (bot.connectors ? connectors.filter(({ usable }) => usable).map(({ key }) => key) : []) },
          local, agents, connectors, speechProviders: BOT_SPEECH_ENGINES.map(({ id, label }) => ({ id, label, local: isLocalSpeechEngine(id) })),
          imageProviders: imageProviders.map(({ id, label }) => ({ id, label })),
          videoProviders: videoProviders.map(({ id, label }) => ({ id, label })),
          folders: local ? [...get(projects).values()].map(({ name, root_path }) => ({ id: root_path, label: name })) : [],
        };
      }
      const agent = agents.find(({ command }) => command === p.agent)?.command ?? (p.agent === bot.agent ? bot.agent : null);
      if (method === 'bots.edit.models') {
        if (!agent) throw new Error('This coding tool is unavailable.');
        if (agentProgram(agent) === 'dsh') return { models: [] };
        const models = await freshLiveAgentProviderModels(agentProgram(agent), false, local ? 'local' : `box:${bot.boxId}`);
        return { models: models.filter(({ id, supported }) => id !== 'default' && supported !== false).slice(0, MAX_ITEMS).map(({ id, label }) => ({ id, label })) };
      }
      if (p.agent === undefined) {
        if (typeof p.name !== 'string' || typeof p.instructions !== 'string' || typeof p.enabled !== 'boolean') {
          throw new Error('Enter a valid name and instructions.');
        }
        const { name, instructions, enabled, schedule } = saveBot({ ...bot, name: p.name, instructions: p.instructions, enabled: p.enabled });
        return { name, instructions, enabled, schedule };
      }
      const string = (key: string) => {
        const value = p[key];
        if (typeof value !== 'string') throw new Error('Check the bot settings and try again.');
        return value;
      };
      const flag = (key: string) => {
        const value = p[key];
        if (typeof value !== 'boolean') throw new Error('Check the bot settings and try again.');
        return value;
      };
      const schedules = ['manual', 'hourly', 'daily', 'weekdays', 'weekly'] as const;
      const schedule = schedules.find((entry) => entry === p.schedule);
      const access = (['research', 'folder', 'full'] as const).find((entry) => entry === p.access);
      const day = p.day;
      if (!agent || !schedule || !access || typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
        throw new Error('Choose a valid coding tool, access level and schedule.');
      }
      const allowedKeys = new Set([...connectors.filter(({ usable }) => usable).map(({ key }) => key), ...(bot.mcpKeys ?? [])]);
      const mcpKeys = Array.isArray(p.mcpKeys) ? p.mcpKeys.filter((key): key is string => typeof key === 'string' && allowedKeys.has(key)) : [];
      const voiceOverProvider = BOT_SPEECH_ENGINES.find(({ id }) => id === p.voiceOverProvider)?.id;
      const canUseMedia = local && access !== 'research' && !['agy', 'droid'].includes(agentProgram(agent));
      const voiceOver = canUseMedia && flag('voiceOver');
      if (voiceOver && !voiceOverProvider) throw new Error('Choose a voice-over provider.');
      const browser = flag('browser');
      const requestedFolder = string('projectDir').trim();
      const saved = saveBot({
        ...bot, name: string('name'), instructions: string('instructions'), soul: string('soul'), agent,
        model: string('model').trim() || null, schedule, time: string('time'), day, access, enabled: flag('enabled'),
        projectDir: requestedFolder || null, mcpKeys, connectors: mcpKeys.length > 0, browser,
        browserVisible: local && browser && flag('browserVisible'), canCreateBots: flag('canCreateBots'), computerUse: flag('computerUse'),
        starterPrompts: Array.isArray(p.starterPrompts) ? p.starterPrompts.filter((item): item is string => typeof item === 'string') : [],
        voiceOver, voiceOverProvider, voiceOverModel: voiceOverProvider && isLocalSpeechEngine(voiceOverProvider) ? string('voiceOverModel').trim() : undefined,
        imageProvider: canUseMedia ? imageProviders.find(({ id }) => id === p.imageProvider)?.id : undefined,
        videoProvider: canUseMedia ? videoProviders.find(({ id }) => id === p.videoProvider)?.id : undefined,
      });
      return { name: saved.name };
    }
    case 'bots.chat.stop': {
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('This bot is unreachable.');
      const state = await refreshBotState();
      if (!state[bot.boxId]) throw new Error('This bot is unreachable.');
      for (const run of runsFor(state, bot)) if (run.status === 'running') await stopBotRun(bot, run.id);
      return { ok: true };
    }
    case 'bots.chat.queue.remove': {
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('This bot is unreachable.');
      const queueId = typeof p.queueId === 'string' ? p.queueId : '';
      if (!queueId) throw new Error('Choose a queued message.');
      return { ok: true, queue: removePhoneBotQueued(bot.id, queueId) };
    }
    case 'bots.files': {
      const bot = visibleBots().find((entry) => entry.id === p.botId);
      if (!bot) throw new Error('This bot is unavailable.');
      if (bot.boxId !== LOCAL_HOST) throw new Error('Files of bots on a server can only be opened on the desktop.');
      if (typeof p.relative !== 'string' || p.relative.length > 4096) throw new Error('Invalid path.');
      const homeRoot = get(botHostState)[bot.boxId]?.homeRoot ?? '';
      const root = bot.projectDir || (homeRoot ? `${homeRoot.replace(/[\\/]+$/, '')}/${bot.id}` : '');
      if (!root) throw new Error('This bot has no folder yet.');
      return invoke('phone_bot_file', { root, relative: p.relative });
    }
    case 'bots.groups.list':
    case 'bots.groups.save':
    case 'bots.groups.delete':
    case 'bots.groups.clear':
    case 'bots.groups.send': {
      const known = visibleBots();
      const id = typeof p.id === 'string' ? p.id : '';
      const owned = () => {
        const group = get(botGroups).find((entry) => entry.id === id);
        if (!group) throw new Error('This group is unavailable.');
        return group;
      };
      if (method === 'bots.groups.save') {
        const name = typeof p.name === 'string' ? p.name.trim() : '';
        const ids = Array.isArray(p.botIds) ? [...new Set(p.botIds.filter((value): value is string => typeof value === 'string'))] : [];
        const members = ids.map((botId) => known.find((bot) => bot.id === botId)).filter((bot): bot is (typeof known)[number] => !!bot);
        if (!name || name.length > 80) throw new Error('Enter a group name of up to 80 characters.');
        if (members.length < 2 || members.length !== ids.length) throw new Error('Pick at least two bots.');
        const host = members[0].boxId;
        if (members.some((bot) => bot.boxId !== host)) throw new Error('A group needs bots from one place: this PC or one box.');
        await saveGroup(host, name, ids, id || undefined);
      } else if (method === 'bots.groups.delete') {
        owned();
        await deleteGroup(id);
      } else if (method === 'bots.groups.clear') {
        owned();
        await clearGroup(id);
      } else if (method === 'bots.groups.send') {
        const text = typeof p.text === 'string' ? p.text.trim() : '';
        if (!text || text.length > 16000) throw new Error('Enter a message of up to 16,000 characters.');
        const group = owned();
        await sendGroupMessage(id, await secureOutgoing(text, botKeyTarget(known.filter((bot) => group.botIds.includes(bot.id)))));
      } else {
        await refreshGroups();
      }
      const members = (botId: string) => known.find((bot) => bot.id === botId);
      return {
        groups: get(botGroups).slice(0, MAX_ITEMS).map((group) => ({
          id: group.id, name: group.name, working: group.working ?? null, host: group.host,
          members: group.botIds.map((botId) => members(botId)).filter((bot): bot is (typeof known)[number] => !!bot)
            .map((bot) => ({ id: bot.id, name: bot.name, avatar: iconReference(bot.avatar ?? DEFAULT_AVATAR) })),
          messages: group.messages.slice(-60).map(({ from, name, text, ts }) => ({ from, name, text: text.slice(0, 8000), ts })),
        })),
        bots: known.slice(0, MAX_ITEMS).map((bot) => ({ id: bot.id, name: bot.name, host: bot.boxId, avatar: iconReference(bot.avatar ?? DEFAULT_AVATAR) })),
      };
    }
    case 'bots.chat.history':
    case 'bots.chat.new':
    case 'bots.chat.delete':
    case 'bots.chat.send': {
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('This bot is unreachable.');
      let text = typeof p.text === 'string' ? p.text.trim() : '';
      const sending = method === 'bots.chat.send';
      const deleting = method === 'bots.chat.delete';
      const writing = sending || deleting || method === 'bots.chat.new';
      if (sending && (!text || text.length > 16000)) throw new Error('Enter a message of up to 16,000 characters.');
      if (writing && phoneChatWrites.has(bot.id)) throw new Error('The bot is already updating.');
      if (writing) phoneChatWrites.add(bot.id);
      try {
        const state = await refreshBotState();
        if (!state[bot.boxId]) throw new Error('This bot is unreachable.');
        const runs = runsFor(state, bot);
        const chats = splitChats(get(botChats)[bot.id], runs);
        const current = chats[0];
        const chat = {
          provider: bot.agent, author: bot.name, botAttachments: true,
          model: bot.model ?? null, busy: runs.some((run) => run.status === 'running'), writable: true,
        };
        if (sending) {
          text = await secureOutgoing(text, botKeyTarget([bot]));
          const paths:string[] = [];
          for (const attachment of phoneAttachments(p)) {
            const file = new File([attachment.bytes], attachment.photo ? 'Photo.jpg' : attachment.name);
            paths.push(await attachToBot(bot, file));
          }
          if (chat.busy || p.queue === true || (phoneBotQueues.get(bot.id)?.length ?? 0) > 0) {
            const queue = enqueuePhoneBot(bot.id, { text, attachments: paths, display: text });
            return { ...chat, busy: true, queued: true, queue };
          }
          await sendBotMessage(bot.id, text, paths, current.id);
          ensureBotRunPoller();
          return { ...chat, busy: true, queue: listPhoneBotQueue(bot.id) };
        }
        if (writing) {
          if (chat.busy) throw new Error('Wait for the bot to finish its current run.');
          if (deleting) {
            if (p.conversation !== current.id) throw new Error('The bot conversation changed. Reopen it and try again.');
            await deleteBotChat(bot, current);
          } else startNextBotChat(bot.id, runs);
          return chat;
        }
        const { sections, hidden } = botTimeline(chats, p.showArchived === true, 16);
        const cached = new Set(Array.isArray(p.cachedMedia) ? p.cachedMedia : []);
        let previewBudget = 2_000_000;
        let reads = 12;
        const messages = await Promise.all(sections.map(async ({ chat: section, runs: recent }) => {
          const entries = await Promise.all(recent.map(async (run) => {
            const items = [];
            const prompt = stripFollowUp(run.message ?? '').trim();
            const files = run.attachments ?? [];
            if (prompt || files.length) {
              const id = run.id+'-user';
              const names = files.map(path => path.replace(/^attachments\/[0-9a-f]{8}-/, ''));
              const text = [prompt.slice(0, 60000), ...names.map(name=>'Attached file: '+name)].filter(Boolean).join('\n\n');
              const images:string[] = [];
              if (!cached.has(id)) {
                for (const path of files) {
                  if (!/\.(png|jpe?g|gif|webp)$/i.test(path)) continue;
                  if (reads<=0 || previewBudget<=0) break;
                  reads--;
                  const uri = await attachmentPreview(bot,path);
                  if (uri && uri.length<=previewBudget) {
                    images.push(uri);
                    previewBudget-=uri.length;
                  }
                }
              }
              items.push({id,kind:'user',text,images});
            }
            const log = (run.log || run.status === 'running') ? await fetchBotLog(bot, run.id).catch(() => null) : null;
            const reply = log ? stripFollowUp(botChatReply(log)).trim() : '';
            if (reply) {
              const id = run.id + '-bot';
              const visuals: Record<string, string> = {};
              if (!cached.has(id)) {
                for (const match of reply.matchAll(/^ *::spacron-visual\{[^\n]*?file="([A-Za-z0-9][\w.-]{0,250}\.html)"/gm)) {
                  if (reads <= 0 || previewBudget <= 0) break;
                  reads--;
                  const file = match[1];
                  const html = await botVisualSpot(bot, file).then(() =>
                    invoke<string>('chat_visuals_read', { key: botVisualFolder(bot), file })).catch(() => '');
                  if (html && html.length <= previewBudget) {
                    previewBudget -= html.length;
                    visuals[file] = html;
                  }
                }
              }
              items.push({ id, visuals: Object.keys(visuals).length ? visuals : undefined, kind: 'assistant', author: bot.name, text: reply.length > 60000 ? reply.slice(0, 60000) + '…' : reply });
            }
            if (run.status === 'running') {
              const count = log?.toolCount ?? 0;
              items.push({
                id: `${run.id}-working`,
                kind: 'activity',
                text: count > 0 ? `Working… (${count} ${count === 1 ? 'action' : 'actions'})` : 'Working…',
                status: 'running',
              });
            } else if (!reply && run.status === 'failed' && run.detail?.trim()) {
              items.push({ id: `${run.id}-error`, kind: 'divider', text: run.detail.trim().slice(0, 400) });
            }
            return items;
          }));
          return [...(section.id > 0 ? [{ id: `chat-${section.id}`, kind: 'divider', text: 'New conversation' }] : []), ...entries.flat()];
        }));
        const latest = messages.flat().at(-1);
        const questions = !chat.busy && latest?.kind === 'assistant' && latest.id === current.runs[0]?.id + '-bot'
          ? extractTextQuestions(latest.text) : null;
        const ask = questions && latest ? {
          key: latest.id, id: latest.id, questions, intro: stripTextAskBlock(latest.text),
        } : undefined;
        return { chat, ask, queue: listPhoneBotQueue(bot.id), conversation: current.id, canDelete: current.runs.length > 0, messages: messages.flat(), limited: hidden > 0, hasArchived: chats.some(({ archived }) => archived) };
      } finally {
        if (writing) phoneChatWrites.delete(bot.id);
      }
    }
    case 'bots.avatar.get':
    case 'bots.avatar.set': {
      const bot = visibleBots().find((entry) => entry.id === p.id);
      if (!bot) throw new Error('Bot is unavailable');
      if (method === 'bots.avatar.get') {
        return { uri: validAvatar(bot.avatar) && bot.avatar.startsWith('data:image/') ? bot.avatar : null };
      }
      if (typeof p.icon !== 'string') throw new Error('Unknown bot avatar');
      setBotAvatar(bot.id, p.icon);
      return { icon: p.icon };
    }
    case 'arena.list': {
      await ensureArenaPreloaded();
      return {
        launching: get(arenaState).launching,
        runs: await serializeArenaRuns(get(arenaHistory)),
        agents: getStructuredAgentEntries().map(({ agent, command, name, installed }) => ({
          id: agent,
          command,
          name,
          installed,
          brand: agentBrandKey(command, name) ?? command,
        })),
      };
    }
    case 'arena.models': {
      const command = typeof p.command === 'string' ? p.command.trim() : '';
      const entry = getStructuredAgentEntries().find((item) => item.command === command || item.agent === command);
      if (!entry) throw new Error('This agent is unavailable on the desktop.');
      const resolved = resolveStructuredAgentModels(entry.agent, null);
      const loaded = await loadStructuredAgentModels(entry.agent).catch(() => []);
      const base = (loaded.length ? loaded : resolved).filter(({ supported }) => supported !== false);
      const list = mergeCustomAgentModels(base, customModelsForAgent(get(customAgentModels), entry.command));
      const customMap = get(customAgentModels);
      return {
        models: [...new Map(list.map(({ id, label, isDefault, reasoningEfforts }) => [id, {
          id,
          label,
          isDefault: Boolean(isDefault),
          custom: hasCustomModel(customMap, entry.command, id),
          efforts: (reasoningEfforts ?? [])
            .filter((level) => level !== 'default')
            .map((level) => ({ id: level, label: REASONING_LABELS[level] ?? level })),
        }])).values()].slice(0, MAX_ITEMS),
      };
    }
    case 'arena.start': {
      const task = typeof p.task === 'string' ? p.task.trim() : '';
      const placement: ArenaPlacement = p.placement === 'copy' || p.placement === 'git' ? p.placement : 'empty';
      const confirmed = p.confirmed === true;
      const rawAgents = Array.isArray(p.agents) ? p.agents : [];
      const catalog = getStructuredAgentEntries();
      const agents: ArenaAgentSelection[] = [];
      for (const raw of rawAgents) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const command = typeof item.command === 'string' ? item.command.trim() : '';
        const match = catalog.find((entry) => entry.command === command || entry.agent === command);
        if (!match || !match.installed) throw new Error(`Agent "${command || 'unknown'}" is not installed on the desktop.`);
        const model = typeof item.model === 'string' && item.model.trim() ? item.model.trim() : undefined;
        const effort = typeof item.effort === 'string' && item.effort.trim() && item.effort !== 'default' ? item.effort.trim() : undefined;
        agents.push({ command: match.command, name: match.name, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
      }
      let projectId = '';
      let rootPath: string | null = null;
      if (placement !== 'empty') {
        const target = await resolvePhoneProject(p.projectId);
        if (!target) throw new Error('Choose a project for this Arena workspace.');
        if (!get(projects).has(target.id)) await openProjectByPath(target.root_path);
        projectId = target.id;
        rootPath = target.root_path;
      }
      const result = await startArenaRun(projectId, rootPath, { task, agents, placement, confirmed, matchName: typeof p.matchName === 'string' ? p.matchName : undefined });
      if (!result.run) throw new Error(result.error || 'Could not start Arena run.');
      const [serialized] = await serializeArenaRuns([result.run]);
      return { run: serialized };
    }
    case 'arena.rank':
    case 'arena.judge.preview':
    case 'arena.judge': {
      await ensureArenaPreloaded();
      const run = get(arenaHistory).find(entry => entry.id === p.runId);
      if (!run) throw new Error('Match unavailable.');
      if (method === 'arena.rank') {
        const index = run.competitors.findIndex(c => c.chatId && c.chatId === p.chatId);
        if (index < 0 || typeof p.place !== 'number') throw new Error('Invalid ranking.');
        await rankCompetitor(run, index, p.place);
        return { ok: true };
      }
      const sessions = get(structuredSessions);
      if (run.competitors.some(({chatId}) => chatId && (get(arenaSending).has(chatId) ||
        ['working', 'starting'].includes(sessions[chatId]?.lifecycle ?? ''))))
        throw new Error('Wait for all competitors to finish.');
      const evidence = judgeEvidence(run);
      if (evidence.length > 128000) throw new Error('This match exceeds the judge input limit.');
      const agents = getStructuredAgentEntries().filter(a => a.installed && supportsJudge(a.command))
        .map(({ command, name }) => ({ command, name }));
      if (method === 'arena.judge.preview') return { evidence, agents };
      if (p.evidence !== evidence)
        throw new Error('Match changed. Review again.');
      const command = p.judgeCommand;
      const selected = p.judgeModel;
      if (typeof command !== 'string' || !agents.some(a => a.command === command) || typeof selected !== 'string')
        throw new Error('Select an installed judge and review again.');
      const verdict = await requestAgentVerdict(command, selected, evidence);
      if (!verdict.trim()) throw new Error('Empty verdict.');
      return { verdict };
    }
    case 'arena.rename': {
      await ensureArenaPreloaded();
      const runId = typeof p.runId === 'string' ? p.runId : '';
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 80) : '';
      const run = get(arenaHistory).find((entry) => entry.id === runId);
      if (!run) throw new Error('This Arena run is unavailable.');
      await renameArenaRun(run, name);
      return { ok: true, runs: await serializeArenaRuns(get(arenaHistory)) };
    }
    case 'arena.delete': {
      await ensureArenaPreloaded();
      const runId = typeof p.runId === 'string' ? p.runId : '';
      const chatId = typeof p.chatId === 'string' && p.chatId ? p.chatId : undefined;
      const run = get(arenaHistory).find((entry) => entry.id === runId);
      if (!run) throw new Error('This Arena run is unavailable.');
      const competitor = chatId ? run.competitors.find((c) => c.chatId === chatId) : undefined;
      if (chatId && !competitor) throw new Error('This competitor is unavailable.');
      await deleteArenaChats(run, competitor);
      return { ok: true, runs: await serializeArenaRuns(get(arenaHistory)) };
    }
    case 'arena.files': {
      await ensureArenaPreloaded();
      const runId = typeof p.runId === 'string' ? p.runId : '';
      const chatId = typeof p.chatId === 'string' ? p.chatId : '';
      const relative = typeof p.relative === 'string' ? p.relative : '';
      if (relative.length > 4096) throw new Error('Invalid path.');
      const run = get(arenaHistory).find((entry) => entry.id === runId);
      const index = typeof p.index === 'number' && Number.isInteger(p.index) ? p.index : -1;
      const competitor = run?.competitors.find((c) => (chatId ? c.chatId === chatId : false))
        ?? (index >= 0 ? run?.competitors[index] : undefined);
      const record = competitor?.chatId ? get(structuredSessions)[competitor.chatId] : undefined;
      const root = competitor?.worktreePath || record?.cwd || '';
      if (!root) throw new Error('This competitor has no output folder yet.');
      type ArenaFile = { kind: string; text?: string };
      let read = (path: string) => invoke<ArenaFile>('phone_bot_file', { root, relative: path });
      if (record?.machine) {
        if (get(activeConnection)?.id !== record.machine.id) throw new Error(`Connect Spacron to ${record.machine.name} to see these files.`);
        const { readRemoteArenaFile } = await import('./arena-remote-files');
        read = (path) => readRemoteArenaFile(root, path);
      }
      if (p.preview === true && /\.html?$/i.test(relative)) {
        const file = await read(relative);
        if (file.kind !== 'text' || !file.text) return file;
        const { bundleArenaPage } = await import('./arena-phone-preview');
        const previewHtml = await bundleArenaPage(relative, file.text, path => read(path) as Promise<import('./arena-phone-preview').ArenaAsset>);
        return { ...file, previewHtml };
      }
      return read(relative);
    }
    default: throw new Error(`Unsupported: ${method}`);
  }
}

async function ensureArenaPreloaded(): Promise<void> {
  const historyId = await arenaHistoryId().catch(() => null);
  const ids = new Set<string>();
  if (historyId) ids.add(historyId);
  for (const project of get(projects).values()) ids.add(project.id);
  for (const id of knownPhoneProjects.keys()) ids.add(id);
  await Promise.all([...ids].map((id) => preloadArenaHistory(id).catch(() => {})));
}

type ArenaLoggedUsage = {
  model: string | null;
  tokens: number;
  estimatedUsd: number | null;
  reportedUsd: number | null;
};

async function serializeArenaCompetitor(competitor: ArenaCompetitor, index: number) {
  const records = get(structuredSessions);
  const errors = get(arenaChatErrors);
  const sending = get(arenaSending);
  const record = competitor.chatId ? records[competitor.chatId] : undefined;
  const chat = record ? phoneChatState(record) : null;
  const error = competitor.error || (competitor.chatId ? errors[competitor.chatId] : undefined) || null;
  const boundPane = record ? findPaneForRecord(record.id) : null;
  const running = !error && Boolean(competitor.chatId) && (
    sending.has(competitor.chatId!)
    || (boundPane !== null && (record?.lifecycle === 'working' || record?.lifecycle === 'starting'))
    || Boolean(chat?.busy)
  );
  const phase = error ? 'Failed' : record && chat ? phoneChatPhase(record, chat) : running ? 'Running' : 'Idle';

  const metrics = record?.arenaMetrics;
  const end = running ? Date.now() : (record?.updatedAt ?? Date.now());
  const elapsedMs = record
    ? Math.max(0, metrics ? metrics.elapsed + (metrics.since == null ? 0 : end - metrics.since) : end - record.createdAt)
    : 0;

  let logged: ArenaLoggedUsage | null = null;
  if (record?.provider && record.nativeSessionId) {
    const source = record.provider.replace(/^acp:/, '');
    if (!running || source === 'antigravity') {
      logged = await invoke<ArenaLoggedUsage | null>('stats_arena_usage', {
        provider: source,
        sessionId: record.nativeSessionId,
      }).catch(() => null);
    }
  }

  let estimatedUsd: number | null = logged?.estimatedUsd ?? null;
  if (estimatedUsd == null && !logged && metrics?.usage) {
    const rateModel = metrics.reportedModel || record?.model || competitor.model;
    if (rateModel) {
      const rates = await invoke<[number, number, number] | null>('stats_model_rate', { model: rateModel }).catch(() => null);
      if (rates) {
        const u = metrics.usage;
        estimatedUsd = (Math.max(0, u.input - u.cached) * rates[0] + u.output * rates[1] + u.cached * rates[2]) / 1e6;
      }
    }
  }

  const cost = metrics?.cost ?? (logged?.reportedUsd != null ? { amount: logged.reportedUsd, currency: 'USD' } : null);
  const tokens = logged?.tokens ?? metrics?.tokens ?? (metrics?.usage ? metrics.usage.input + metrics.usage.output : null);
  const latestReply = competitor.chatId
    ? [...recordItemsSnapshot(competitor.chatId)].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())?.text?.trim().slice(0, 280) ?? null
    : null;

  return {
    index: index + 1,
    chatId: competitor.chatId ?? null,
    command: competitor.command,
    name: competitor.name,
    brand: agentBrandKey(competitor.command, competitor.name) ?? competitor.command,
    model: logged?.model || metrics?.reportedModel || record?.model || competitor.model || null,
    effort: record?.effort || competitor.effort || null,
    worktreePath: competitor.worktreePath,
    branch: competitor.branch,
    hasFiles: Boolean(competitor.worktreePath || record?.cwd),
    error,
    running,
    phase,
    elapsedMs,
    since: running ? Date.now() : null,
    cost,
    estimatedUsd,
    tokens,
    latestReply,
  };
}

async function serializeArenaRuns(runs: readonly ArenaRun[]) {
  return Promise.all(
    runs.slice(0, 30).map(async (run) => ({
      id: run.id,
      task: run.task,
      matchName: run.matchName,
      ranks: run.ranks,
      createdAt: run.createdAt,
      competitors: await Promise.all(run.competitors.map((c, idx) => serializeArenaCompetitor(c, idx))),
    })),
  );
}

type AlertKind = 'finished' | 'needs_input' | 'failed';
const ALERT_TEXT: Record<AlertKind, string> = {
  finished: 'finished its turn',
  needs_input: 'needs your input',
  failed: 'hit a failure',
};

/** Fire a push alert when any session, standalone chat, or bot finishes, needs input, or fails. */
function watchTurnAlerts(): void {
  const prev = new Map<number, string>();
  const recentAlerts = new Map<string, number>();
  let primed = false;

  const sendAlert = (dedupeKey: string, kind: AlertKind, title: string, body = 'Open Spacron to take a look.') => {
    const now = Date.now();
    const lastAt = recentAlerts.get(dedupeKey) ?? 0;
    if (now - lastAt < 1500) return;
    recentAlerts.set(dedupeKey, now);
    void invoke('phone_link_notify', { kind, title, body }).catch(() => {});
  };

  const label = (id: number) => {
    const s = get(sessions).find((x) => x.id === id);
    if (s) return s.agentName || s.paneTitle || s.title || 'Agent';
    const record = recordForPane(id) ?? Object.values(get(structuredSessions)).find((r) => findPaneForRecord(r.id) === id);
    if (record?.arenaMetrics) return getStructuredPaneAgentName(id);
    return record?.title || (record ? phoneChatState(record).author : null) || 'Agent';
  };

  agentTurnStates.subscribe((states) => {
    for (const [key, st] of Object.entries(states)) {
      const id = Number(key);
      const marker = `${st.phase}@${st.since}`;
      const before = prev.get(id);
      prev.set(id, marker);
      if (!primed || before === marker) continue;
      const kind: AlertKind | null =
        st.phase === 'finished' ? 'finished' : st.phase === 'blocked' ? 'needs_input' : st.phase === 'failed' ? 'failed' : null;
      if (!kind) continue;
      sendAlert(`pane:${id}:${kind}`, kind, `${label(id)} ${ALERT_TEXT[kind]}`);
    }
    primed = true;
  });

  // Also listen directly to structured chat events so fast standalone/list chat
  // turns never miss notifications if agentTurnStates debounced across states.
  subscribeStructuredEvents((paneId, event) => {
    const record = recordForPane(paneId);
    if (!record || record.side) return;
    if (event.type === 'turn.completed') {
      // The turn's phase is already settled: it may have ended on a question.
      const phase = get(agentTurnStates)[paneId]?.phase;
      const kind: AlertKind = phase === 'blocked' ? 'needs_input' : phase === 'failed' ? 'failed' : 'finished';
      sendAlert(`pane:${paneId}:${kind}`, kind, `${label(paneId)} ${ALERT_TEXT[kind]}`);
      scheduleChatQueueDrain(record.id);
    } else if (event.type === 'approval.requested') {
      sendAlert(`pane:${paneId}:needs_input`, 'needs_input', `${label(paneId)} ${ALERT_TEXT.needs_input}`);
    } else if (event.type === 'error') {
      sendAlert(`pane:${paneId}:failed`, 'failed', `${label(paneId)} ${ALERT_TEXT.failed}`);
    }
  });

  // Watch bot runs for completion/failure and notify the phone.
  const botRunStatus = new Map<string, string>();
  let botsPrimed = false;
  botHostState.subscribe((hosts) => {
    const allBots = get(bots);
    const botNames = new Map(allBots.map((bot) => [bot.id, bot.name]));
    const hostEntries = Object.values(hosts);
    for (const host of hostEntries) {
      for (const run of host.runs) {
        const before = botRunStatus.get(run.id);
        botRunStatus.set(run.id, run.status);
        if (!botsPrimed) continue;
        const newlyFinished = before === 'running'
          || (before === undefined && Boolean(run.finishedAt) && Date.now() - (run.finishedAt ?? 0) < 30_000);
        if (newlyFinished && (run.status === 'completed' || run.status === 'failed')) {
          const kind: AlertKind = run.status === 'failed' ? 'failed' : 'finished';
          const name = botNames.get(run.botId) || run.name || 'Bot';
          sendAlert(`bot:${run.id}:${kind}`, kind, `${name} ${ALERT_TEXT[kind]}`);
        }
      }
    }
    if (hostEntries.length > 0) botsPrimed = true;
    if (hasRunningBots(hosts)) ensureBotRunPoller();
    for (const botId of phoneBotQueues.keys()) scheduleBotQueueDrain(botId);
  });
}

let lastPublished = '';
let publishTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePublish(): void {
  if (publishTimer) return;
  publishTimer = setTimeout(() => {
    publishTimer = null;
    // Box unreachable or older server: try again on the next change.
    void publishServerSnapshot().catch(() => {});
  }, 2000);
}

/** Tell the box about the chats as they are now, so a phone can carry on with them. */
export async function publishServerSnapshot(): Promise<void> {
  if (!get(remoteTarget)) { lastPublished = ''; return; }
  // Read first: the snapshot then holds at least everything up to it.
  const seenSeq = lastRemoteEventSeq();
  const snap = buildServerSnapshot();
  const key = JSON.stringify(snap);
  if (key === lastPublished) return;
  await backendInvokeRemote('phone_publish', { ...snap, seenSeq });
  lastPublished = key;
}

/** Messages typed on the phone while the laptop was off wait on the box; run them here. */
let draining = false;
async function drainOutbox(): Promise<void> {
  if (draining || !get(remoteTarget)) return;
  draining = true;
  try {
    const taken = await backendInvokeRemote<{ messages?: Array<{ chatId?: string; text?: string; stop?: boolean }> }>('phone_outbox_take', {});
    for (const m of taken?.messages ?? []) {
      if (m?.chatId && m.stop) { try { await handleRequest('chats.stop', { id: m.chatId }); } catch { /* chat gone */ } continue; }
      if (!m?.chatId || !m?.text) continue;
      // Nobody is there to send it again, so a key that cannot be protected goes as it is.
      const text = typeof m.text === 'string' ? await secureOutgoing(m.text).catch(() => m.text) : m.text;
      try { await handleRequest('chats.send', { id: m.chatId, text }); } catch { /* chat gone: drop it */ }
    }
    if (taken?.messages?.length) { lastPublished = ''; schedulePublish(); }
  } catch { /* box unreachable or older server */ } finally { draining = false; }
}

function startServerPublisher(): void {
  structuredSessions.subscribe(schedulePublish);
  agentTurnStates.subscribe(schedulePublish);
  remoteTarget.subscribe(() => { schedulePublish(); void drainOutbox(); });
  // The box holds a phone's message for a moment so a connected desktop can take it.
  onRemoteEvent('phone://outbox', () => void drainOutbox());
  setInterval(() => { void drainOutbox(); schedulePublish(); }, 15_000);
}

let started = false;

export function initPhoneLink(): void {
  if (started || !isElectronRuntime()) return;
  started = true;

  void listen<{ reqId: string; method: string; params: unknown }>('phone-link:request', async ({ payload }) => {
    try {
      const result = await handleRequest(payload.method, payload.params);
      await invoke('phone_link_reply', { reqId: payload.reqId, result });
      if (/^bots\.(chat\.(delete|new|send|stop)|edit\.save|hide|show)$/.test(payload.method)) changed('bots');
    } catch (e) {
      await invoke('phone_link_reply', { reqId: payload.reqId, error: e instanceof Error ? e.message : String(e) });
    }
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = '';
  const push = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const agents = snapshotAgentStatus();
      const key = JSON.stringify(agents);
      if (key === last) return;
      last = key;
      void invoke('phone_link_broadcast', { event: 'agents.status', data: { agents } }).catch(() => {});
    }, 500);
  };
  // Batch streaming updates without pushing transcripts or secrets to idle phones.
  const pending = new Set<string>();
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;
  function changed(scope: string) {
    pending.add(scope);
    if (notifyTimer) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      const scopes = [...pending];
      pending.clear();
      void invoke('phone_link_broadcast', {event:'desktop.changed', data:{scopes}}).catch(() => {});
    }, 180);
  }
  notifyChanged = changed;
  let known = new Set<string>();
  structuredSessions.subscribe(records => {
    const visible = new Set(Object.values(records).filter(r => !r.hidden && !r.archived && !r.side && (r.standalone || r.projectId)).map(r => r.id));
    const removed = [...known].filter(id => !visible.has(id));
    known = visible;
    if (removed.length) void invoke('phone_link_broadcast', {event:'chats.removed', data:{ids:removed}}).catch(() => {});
    changed('chats');
  });
  agentTurnStates.subscribe(() => changed('chats'));
  terminalThreadSessions.subscribe(() => { changed('chats'); changed('thread'); });
  for (const {agent} of STRUCTURED_AGENT_DEFS) {
    subscribeStructuredChat(agent, () => {
      changed('thread');
      for (const recordId of phoneChatQueues.keys()) scheduleChatQueueDrain(recordId);
    });
  }
  tasks.subscribe(() => changed('tasks'));
  arenaHistory.subscribe(() => changed('arena'));
  arenaState.subscribe(() => changed('arena'));
  arenaSending.subscribe(() => changed('arena'));
  arenaChatErrors.subscribe(() => changed('arena'));
  botChats.subscribe(() => changed('bots'));
  projects.subscribe(() => changed('projects'));
  allProjectSettings.subscribe(() => changed('projects'));
  bots.subscribe(() => changed('bots'));
  hiddenBotIds.subscribe(() => changed('bots'));
  // History reads refresh the host store too. Notify only on a real run change.
  let runKey = '';
  botHostState.subscribe(hosts => {
    const key = JSON.stringify(Object.values(hosts).map(host => host.runs.map(run => [run.id,run.status])));
    if (runKey !== key) { runKey = key; changed('bots'); }
  });
  const catalogChanged = () => changed('catalog');
  onAgentLogoReady(catalogChanged);
  customAgents.subscribe(catalogChanged);
  customAgentModels.subscribe(catalogChanged);
  liveAgentModelsVersion.subscribe(catalogChanged);
  favouriteAgentCommands.subscribe(catalogChanged);
  acpDisabledCommands.subscribe(catalogChanged);
  acpExplicitCommands.subscribe(catalogChanged);
  acpRegistryEnabled.subscribe(catalogChanged);
  acpCommandOverrides.subscribe(catalogChanged);
  discoveredAcpCommands.subscribe(catalogChanged);
  subscribeAllMcpSubagents(() => changed('thread'));
  backgroundCompactByPane.subscribe(() => changed('thread'));
  backgroundAutoCompact.subscribe(() => changed('settings'));
  agentAutoUpdateOnIdle.subscribe(() => changed('settings'));
  agentUpdates.subscribe(() => changed('settings'));
  let catalog = '';
  usageState.subscribe(usage => {
    const signature = JSON.stringify([usage.detected.map(d => [d.command,d.installed]), usage.providers.map(p => [p.provider,p.name])]);
    if (signature !== catalog) { catalog = signature; changed('catalog'); }
    changed('usage');
  });
  watchTurnAlerts();
  startServerPublisher();
  agentTurnStates.subscribe(push);
  sessions.subscribe(push);
}
