/**
 * The computer agent's pill at the top of the screen (docs/computer-use.md):
 * the user types or speaks, the agent they picked does it, and the pill shows what it is
 * doing and asks what it needs to ask. Nothing opens in Spacron.
 *
 * The voice agent button starts a live voice call instead (`LiveAgentVoice` in
 * the title bar, which reports to `screenVoice`).
 *
 * Electron only draws the pill (`electron/native/agentPill.ts`). Everything it
 * shows is decided here, and every click comes back as the id of a button.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import { APP_PAGE } from '$lib/platform/page';
import { computerUse } from '$lib/stores/settings';
import { answerDesktopGrant, desktopGrantQueue, desktopStopCounter, revokeDesktopGrant, type DesktopGrantRequest } from '$lib/stores/computerUse';
import { chatIdentityId } from '$lib/stores/mcpBridge';
import { isDesktopTool } from './desktop-tool-approval';
import { pickActiveWindowId } from './live-voice-desktop';
import { dashHost, hasDashTranscriptionSink } from './dash-host';
import { recordTranscription } from '$lib/stores/voiceHistory';
import { activeTheme } from '$lib/stores/theme';
import { accountsState } from '$lib/stores/agentAccounts';
import { createVoiceInputSession } from '$lib/services/voice-input';
import { createQuietMeter } from './speech-end';
import { correctDictation } from '$lib/services/dictation-context';
import {
  answerStructuredChatApproval, getStructuredChat, interruptStructuredChat, subscribeStructuredChat,
} from '$lib/services/structured-chat/registry';
import { exportStructuredRecordForHandover, revealPillChat, structuredSessions } from '$lib/services/structured-chat/session-store';
import { virtualPaneForStandaloneRecord } from '$lib/services/structured-chat/standalone-structured';
import type { StructuredApproval, StructuredChatState } from '$lib/services/structured-chat/codex-session';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import type { LiveAgentState, ScreenVoiceView } from '$lib/components/terminal/LiveAgentVoice';
import type { SettingsTab } from '$lib/types/layout';
import { invoke } from '@tauri-apps/api/core';
import { computerAgentName, getComputerAgentName } from './computer-agent-name';
import { computerAgentPicks, getComputerAgentChoice, startComputerTask } from './computer-agent';
import { computerAgentLoading, keepComputerAgentReady, stopChatAgent } from './computer-agent-ready';
import { parseQuickCommand, runQuickCommand, type QuickCommand } from './quick-commands';

const ENABLED_KEY = 'spacron_agent_pill';
const SPOT_KEY = 'spacron_agent_pill_spot';
const INTERRUPTED_KEY = 'spacron_dash_interrupted_task';
/** Quiet after the last spoken words before transcribing and starting the agent.
 *  Long enough that mid-sentence thinking pauses never cut a task off. */
const PAUSE_MS = 4_000;
/** Quiet after which the user is done, whatever else the microphone picks up. */
const DONE_QUIET_MS = 4_000;
const NO_SPEECH_MS = 12_000;

export interface PillButton { id: string; label: string; primary?: boolean; /** On the title line. */ top?: boolean }
/** A line under what is said: what is seen, or how the work goes. */
export interface PillRow { label: string; text: string; tone: 'see' | 'busy' | 'done' | 'error' }
export interface PillState {
  phase: 'idle' | 'listening' | 'transcribing' | 'working' | 'ask' | 'live' | 'done';
  title: string;
  hint?: string;
  text?: string;
  rows?: PillRow[];
  buttons?: PillButton[];
  /** Shows the text box with its microphone, and the voice agent button if `live`. */
  compose?: { placeholder: string; live: boolean; shortcut: string };
  canStop?: boolean;
  /** A voice call's microphone, on the title line; `wait` until the call is connected. */
  mic?: 'on' | 'muted' | 'wait';
  /** Set when the × does something; says what. */
  closeLabel?: string;
  /** Let the agent's own clicks through to the app under the pill. */
  clickThrough?: boolean;
  /** Where on the screen it was last dragged to; the Electron side knows the places. */
  spot?: string;
  /** The app's colours; the page has its own dark ones without them. */
  theme?: { bg: string; fg: string; accent?: string };
}

interface PillTask {
  recordId: string;
  agentName: string;
  /** Which agent and model it was started with; another pick starts a new chat. */
  choice: string;
  fullAccess: boolean;
  /** Risky steps too, when the user picked that in Settings. */
  skipConfirm: boolean;
  sending: boolean;
  stopped: boolean;
  error: string | null;
  /** Items already in the chat before the latest message. */
  from: number;
  unsubscribe: () => void;
}

export const agentPillEnabled = writable(readEnabled());
/** The shortcut, once the system accepted it. */
export const agentPillShortcut = writable<string | null>(null);

/** The computer agent's voice call. */
export const screenVoice = writable<ScreenVoiceView | null>(null);
/** What that call may know about the picked agent's work, so it can say how it went. */
export const pillAgentState = writable<LiveAgentState>({ busy: false, waitingForApproval: false, reply: '' });

export interface DashEngineStateReport {
  enabled: boolean;
  shortcut: string | null;
  busy: boolean;
}

interface InterruptedTask {
  recordId: string;
  agentName: string;
  choice: string;
}

let initialized = false;
let task: PillTask | null = null;
let notice: { text: string; tab?: SettingsTab } | null = null;
/** What was just done without an agent. */
let quickResult: string | null = null;
/** A task that was in progress when the Dash engine crashed; shown with Continue/Open chat. */
let recoveredTask: InterruptedTask | null = null;
let voice: { phase: 'listening' | 'transcribing'; heard: string; finish: () => void; cancel: () => void } | null = null;
let actions = new Map<string, () => void>();
/** The agent's name, from Enter until its chat exists. */
let starting: string | null = null;
let stopShown: () => void = () => {};
let lastSent = '';
/** What the agent is asking, if the pill shows that. */
let asking = '';
const subscriptions: (() => void)[] = [];
let spot = readSpot();
/** Requests already answered without asking, so a redraw does not answer twice. */
const autoAnswered = new Set<string>();
let externalToggle: (() => void) | null = null;
let externalThemeColors: PillState['theme'] | undefined;
let stateReporter: ((state: DashEngineStateReport) => void) | null = null;
let lastReportedState = '';

export function readAgentPillEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) === '1'; } catch { return false; }
}

function readEnabled(): boolean {
  return readAgentPillEnabled();
}

function readSpot(): string | undefined {
  try { return localStorage.getItem(SPOT_KEY) ?? undefined; } catch { return undefined; }
}

function saveInterruptedTask(entry: InterruptedTask | null): void {
  try {
    if (entry) localStorage.setItem(INTERRUPTED_KEY, JSON.stringify(entry));
    else localStorage.removeItem(INTERRUPTED_KEY);
  } catch { /* restricted storage */ }
}

function takeInterruptedTask(): InterruptedTask | null {
  try {
    const raw = localStorage.getItem(INTERRUPTED_KEY);
    localStorage.removeItem(INTERRUPTED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<InterruptedTask> | null;
    if (typeof parsed?.recordId === 'string' && typeof parsed.agentName === 'string' && typeof parsed.choice === 'string') {
      return { recordId: parsed.recordId, agentName: parsed.agentName, choice: parsed.choice };
    }
  } catch { /* ignore */ }
  return null;
}

/** Main window registers its IPC toggle handler when Dash runs in a separate engine. */
export function setToggleAgentPillHandler(handler: (() => void) | null): void {
  externalToggle = handler;
}

/** Theme colours forwarded from the main window into the hidden Dash engine. */
export function setExternalThemeColors(colors: PillState['theme'] | null): void {
  externalThemeColors = colors ?? undefined;
  draw();
}

/** Plain colours only: a see-through one would show the app behind the pill. */
export function resolvePillThemeColors(theme: { colors?: Record<string, string> } | null | undefined): PillState['theme'] {
  const colors = theme?.colors;
  const solid = (key: string) => (colors && /^#([\da-f]{3}|[\da-f]{6})$/i.test(colors[key] ?? '') ? colors[key] : undefined);
  const bg = solid('bg-secondary') ?? solid('bg-primary');
  const fg = solid('text-primary');
  return bg && fg ? { bg, fg, accent: solid('accent') } : undefined;
}

export function initAgentPill(opts?: { onStateChange?: (state: DashEngineStateReport) => void }): void {
  const bridge = getElectronBridge();
  if (initialized || !bridge?.pill) return;
  initialized = true;
  stateReporter = opts?.onStateChange ?? null;
  lastReportedState = '';
  subscriptions.push(bridge.listen('pill:action', (event: unknown) => {
    const action = (event as { payload?: unknown } | null)?.payload ?? event;
    const { id, text } = (action ?? {}) as { id?: unknown; text?: unknown };
    if (typeof id === 'string') press(id, typeof text === 'string' ? text.trim() : '');
  }));
  subscriptions.push(agentPillEnabled.subscribe((on) => {
    try { localStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* restricted storage */ }
    if (!on) {
      // No microphone may stay open out of sight.
      voice?.cancel();
      quickResult = null;
      recoveredTask = null;
      // Nor may an agent work, or wait for an answer, where nobody can find it.
      if (task && isBusy(task)) {
        if (APP_PAGE === 'dash') void openTaskChat(task.recordId);
        else revealPillChat(task.recordId);
      }
      if (get(screenVoice)?.active) get(screenVoice)?.toggle();
    }
    getReady();
    draw();
    if (on) lookAhead();
  }));
  subscriptions.push(desktopGrantQueue.subscribe(draw));
  if (desktopStopCounter) {
    let seenStop = get(desktopStopCounter);
    subscriptions.push(desktopStopCounter.subscribe((count) => {
      if (count === seenStop) return;
      seenStop = count;
      if (task && isBusy(task)) stopTask();
    }));
  }
  subscriptions.push(screenVoice.subscribe(draw));
  subscriptions.push(computerAgentLoading.subscribe(draw));
  subscriptions.push(computerUse.subscribe(() => {
    getReady();
    draw();
  }));
  subscriptions.push(computerAgentPicks.subscribe(() => {
    syncLiveAccess();
    getReady();
  }));
  subscriptions.push(computerAgentName.subscribe(draw));
  subscriptions.push(accountsState.subscribe(getReady));
  subscriptions.push(agentPillShortcut.subscribe(draw));
  subscriptions.push(activeTheme.subscribe(draw));
}

/**
 * Called in the Dash engine right after an automatic crash restart.
 * Offers to continue an interrupted task without ever repeating a click on its own.
 */
export function recoverDashAfterCrash(): void {
  const interrupted = takeInterruptedTask();
  if (interrupted && get(structuredSessions)[interrupted.recordId]) {
    recoveredTask = interrupted;
  } else {
    recoveredTask = null;
    quickResult = `${getComputerAgentName()} restarted`;
  }
  draw();
}

/** Apply Full-access changes to an already-running task or live call at once. */
function syncLiveAccess(): void {
  const choice = getComputerAgentChoice();
  const nextFull = choice.access === 'full-access';
  const nextSkip = nextFull && choice.skipConfirm === true;
  let changed = false;
  if (task) {
    if (task.fullAccess && !nextFull) {
      task.fullAccess = false;
      task.skipConfirm = false;
      changed = true;
      void revokeDesktopGrant(`s:${chatIdentityId(virtualPaneForStandaloneRecord(task.recordId))}`);
    } else if (task.fullAccess !== nextFull || task.skipConfirm !== nextSkip) {
      task.fullAccess = nextFull;
      task.skipConfirm = nextSkip;
      changed = true;
    }
  }
  const call = get(screenVoice);
  if (call?.active && !nextFull && call.desktopChatId) {
    changed = true;
    void revokeDesktopGrant(`c:${call.desktopChatId}`);
  }
  if (changed) draw();
}

/** Hand a pill chat over to the main window; on the Dash page, move its record atomically. */
function openTaskChat(recordId: string): void {
  if (recoveredTask?.recordId === recordId) recoveredTask = null;
  if (APP_PAGE !== 'dash') {
    dashHost.openChat(recordId);
    return;
  }
  if (task?.recordId === recordId) {
    task.unsubscribe();
    task = null;
    saveInterruptedTask(null);
  }
  draw();
  void exportStructuredRecordForHandover(recordId).then((bundle) => {
    if (bundle) dashHost.openChat(recordId, bundle);
    else dashHost.openChat(recordId);
    getReady();
    draw();
  }).catch((error) => {
    console.error('[pill] could not hand over chat:', error);
    dashHost.openChat(recordId);
  });
}

function continueRecoveredTask(interrupted: InterruptedTask): void {
  recoveredTask = null;
  const choice = getComputerAgentChoice();
  const prompt = `${getComputerAgentName()} restarted after an interruption. First check the current state of the screen before acting — do not repeat an action that already happened — then finish what I asked.`;
  const current: PillTask = {
    recordId: interrupted.recordId,
    agentName: interrupted.agentName,
    choice: JSON.stringify(choice),
    fullAccess: choice.access === 'full-access',
    skipConfirm: choice.skipConfirm === true,
    sending: false,
    stopped: false,
    error: null,
    from: chatOf({ recordId: interrupted.recordId } as PillTask)?.items.length ?? 0,
    unsubscribe: () => {},
  };
  current.unsubscribe = subscribeStructuredChat(choice.provider, draw);
  task = current;
  giveToAgent(prompt);
}

/** Ends this copy of the module; returns whether it was running. */
function stopAgentPill(): boolean {
  const was = initialized;
  initialized = false;
  stateReporter = null;
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  voice?.cancel();
  if (task) {
    task.unsubscribe();
    // The new copy does not know this chat, so it must not work on unseen.
    if (isBusy(task)) revealPillChat(task.recordId);
    else if (get(structuredSessions)[task.recordId]?.fromPill) void stopChatAgent(task.recordId);
    task = null;
  }
  return was;
}

/** The title bar button: bring the pill up ready to type in, or put it away. */
export function toggleAgentPill(): void {
  if (externalToggle) {
    externalToggle();
    return;
  }
  if (!initialized) {
    showRestartNeeded();
    return;
  }
  const show = !get(agentPillEnabled);
  agentPillEnabled.set(show);
  if (show) getElectronBridge()?.pill?.focus?.();
}

/** Start the picked agent before it is asked for anything, unless the next message goes to the chat already open. */
function getReady(): void {
  const choice = getComputerAgentChoice();
  const needed = get(agentPillEnabled) && get(computerUse) === true && !starting && task?.choice !== JSON.stringify(choice);
  keepComputerAgentReady(needed ? choice : null);
}

/** The app's window reloads after an update, but the part that draws the pill needs a restart. */
function showRestartNeeded(): void {
  dashHost.showError('The pill could not be shown. Close Spacron completely, then open it again.');
}

/** Whether the pill is asking this one, so the main window need not. */
export function pillHandlesGrant(request: DesktopGrantRequest): boolean {
  return initialized && get(agentPillEnabled) && (isOwnListing(request) || isFromCall(request) || (task !== null && isOurs(request, task)));
}

function isOurs(request: DesktopGrantRequest, current: PillTask): boolean {
  return request.sessionId !== null && request.sessionId === chatIdentityId(virtualPaneForStandaloneRecord(current.recordId));
}

/** Asked by the voice agent. Only one Live Voice call runs at a time. */
function isFromCall(request: DesktopGrantRequest): boolean {
  return get(screenVoice)?.active === true && request.chatId?.startsWith('voice:') === true;
}

/** The ids under which the pill itself is looking at the screen. */
const lookIds = new Set<string>();

function isOwnListing(request: DesktopGrantRequest): boolean {
  return request.chatId !== null && lookIds.has(request.chatId) && (request.kind === 'window_list' || request.kind === 'window');
}

/** What is open and on the taskbar and desktop, and what is in the window in front. */
interface ScreenLook { windows?: string; front?: { window: string; controls: string }; at: number }
let lastLook: ScreenLook | null = null;
let lookedAt = 0;
/** Looks begun before a task started show a screen that is gone. */
let outdatedBefore = 0;
const LOOK_KEPT_MS = 60_000;
/** A look this fresh (from lookAhead while typing/speaking) is reused straight away without delaying task start. */
const FRESH_LOOK_MS = 2_500;

/** Fills `look` as it goes, so whoever stops waiting has what was found by then. */
async function lookAtScreen(look: ScreenLook): Promise<void> {
  const chatId = `pill:${crypto.randomUUID()}`;
  lookIds.add(chatId);
  const read = async (name: string, args: object = {}) => (await invoke<{ text: string }>('mcp_call_desktop_tool', {
    chatId, name, args: { ...args, reason: 'See what is open before starting the task.' },
  })).text;
  try {
    look.windows = await read('desktop_list_windows', { desktop: true });
    const id = pickActiveWindowId(look.windows);
    if (!id) return;
    look.front = { window: id, controls: await read('desktop_ui_tree', { window: id }) };
    if (look.at >= outdatedBefore) lastLook = look;
  } catch { /* the agent looks for itself */ } finally {
    lookIds.delete(chatId);
    for (const request of get(desktopGrantQueue)) if (request.chatId === chatId) answerDesktopGrant(request.requestId, false);
    void invoke('mcp_desktop_end_chat_turn', { chatId }).catch(() => undefined);
  }
}

/**
 * Look while the user is still typing or speaking. It also wakes up apps that
 * describe their controls only once something asks, so the look when the task
 * starts is quick. Stays on this computer until there is a task. Full access
 * only, as otherwise the user is asked.
 */
function lookAhead(): void {
  if (!get(agentPillEnabled) || get(computerUse) !== true || getComputerAgentChoice().access !== 'full-access') return;
  if (starting || (task && isBusy(task)) || Date.now() - lookedAt < 1_000) return;
  lookedAt = Date.now();
  void lookAtScreen({ at: lookedAt });
}

/** The screen as it is now, for the task. Seeing it costs the agent steps of several seconds. */
async function screenNow(): Promise<ScreenLook> {
  const now = Date.now();
  const before = lastLook && now - lastLook.at < LOOK_KEPT_MS ? lastLook : null;
  lastLook = null;
  if (before?.windows && before.front && now - before.at < FRESH_LOOK_MS) {
    outdatedBefore = now + 1;
    return before;
  }
  const look: ScreenLook = { at: now };
  await Promise.race([lookAtScreen(look), new Promise((resolve) => setTimeout(resolve, before?.front ? 450 : 800))]);
  // One that was still going when the task came may have finished meanwhile.
  const earlier = before ?? lastLook;
  const found = { ...look, windows: look.windows ?? earlier?.windows };
  // Not read in time: the earlier look will do if that window is still in front.
  if (!found.front && earlier?.front && found.windows && pickActiveWindowId(found.windows) === earlier.front.window) found.front = earlier.front;
  // The task changes the screen, so this look must not serve the next one.
  lastLook = null;
  outdatedBefore = Date.now() + 1;
  return found;
}

/** Do a task, or say the next thing to the agent that just did one. */
export async function runPillTask(text: string): Promise<void> {
  if (!text.trim()) return;
  if (starting || (task && isBusy(task))) throw new Error('The agent is still working. Stop it first.');
  const choice = getComputerAgentChoice();
  const key = JSON.stringify(choice);
  notice = null;
  quickResult = null;
  recoveredTask = null;
  const previous = task?.choice === key && get(structuredSessions)[task.recordId] ? task : null;
  if (!previous) forgetTask();
  const agentName = getComputerAgentName();
  let current: PillTask | null = previous;
  if (previous) {
    Object.assign(previous, { sending: true, stopped: false, error: null, from: chatOf(previous)?.items.length ?? 0 });
    saveInterruptedTask({ recordId: previous.recordId, agentName, choice: key });
  } else starting = agentName;
  draw();
  try {
    const screen = choice.access === 'full-access' ? await screenNow() : undefined;
    // Stopped or cleared while that was read.
    if (previous && (previous.stopped || task !== previous)) return;
    await startComputerTask(text, choice, {
      windows: screen?.windows,
      front: screen?.front,
      recordId: previous?.recordId,
      onChat: (recordId) => {
        starting = null;
        if (previous) return;
        current = task = { recordId, agentName, choice: key, fullAccess: choice.access === 'full-access', skipConfirm: choice.skipConfirm === true, sending: true, stopped: false, error: null, from: 0, unsubscribe: () => {} };
        saveInterruptedTask({ recordId, agentName, choice: key });
        current.unsubscribe = subscribeStructuredChat(choice.provider, draw);
        draw();
      },
    });
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    if (current) current.error = message;
    else notice = { text: message, tab: get(computerUse) !== true ? 'computer-agent' : undefined };
    throw failure;
  } finally {
    starting = null;
    if (current) current.sending = false;
    draw();
    getReady();
  }
}

function forgetTask(): void {
  if (!task) return;
  const { recordId } = task;
  task.unsubscribe();
  task = null;
  saveInterruptedTask(null);
  // One agent at a time is enough, unless the user opened this chat in Spacron.
  if (get(structuredSessions)[recordId]?.fromPill) void stopChatAgent(recordId);
  getReady();
}

function chatOf(current: PillTask): StructuredChatState | null {
  const provider = get(structuredSessions)[current.recordId]?.provider;
  return getStructuredChat(provider, virtualPaneForStandaloneRecord(current.recordId));
}

/** How long a working task may show nothing new before the pill says the connection is slow. */
const SLOW_AFTER_MS = 20_000;
let quietCount = -1;
let quietSince = 0;
let slowTimer: ReturnType<typeof setTimeout> | null = null;

/** True once a working task has added nothing to its chat for a while. Redraws when that time is up. */
function stalled(count: number): boolean {
  const now = Date.now();
  if (count !== quietCount || !quietSince) {
    quietCount = count;
    quietSince = now;
  }
  const quiet = now - quietSince;
  if (quiet >= SLOW_AFTER_MS) return true;
  if (slowTimer) clearTimeout(slowTimer);
  slowTimer = setTimeout(() => { slowTimer = null; draw(); }, SLOW_AFTER_MS - quiet + 50);
  return false;
}

function isBusy(current: PillTask): boolean {
  if (current.stopped || current.error) return false;
  const status = chatOf(current)?.status;
  return current.sending || status === 'working' || status === 'starting';
}

// --- What the pill shows ----------------------------------------------------

function draw(): void {
  if (!initialized) return;
  const bridge = getElectronBridge();
  asking = '';
  for (const request of get(desktopGrantQueue)) if (allowedByAccess(request)) allowOnce(request);
  const taskBusy = Boolean(task && isBusy(task));
  if (task && !taskBusy) saveInterruptedTask(null);
  const state = get(agentPillEnabled) ? { ...view(), spot, theme: themeColors() } : null;
  tellVoice();
  if (stateReporter) {
    const report: DashEngineStateReport = {
      enabled: get(agentPillEnabled),
      shortcut: get(agentPillShortcut),
      busy: Boolean(starting || voice || get(screenVoice)?.active || taskBusy),
    };
    const reportKey = JSON.stringify(report);
    if (reportKey !== lastReportedState) {
      lastReportedState = reportKey;
      stateReporter(report);
    }
  }
  const sent = JSON.stringify(state);
  if (sent === lastSent) return;
  lastSent = sent;
  bridge?.pill?.update(state)
    .then((result) => agentPillShortcut.set(result.shortcut))
    .catch((error) => {
      console.error('[pill] could not update:', error);
      lastSent = '';
      if (!state || !get(agentPillEnabled)) return;
      agentPillEnabled.set(false);
      showRestartNeeded();
    });
}

/** Plain colours only: a see-through one would show the app behind the pill. */
function themeColors(): PillState['theme'] {
  return externalThemeColors ?? resolvePillThemeColors(get(activeTheme));
}

/** Full access: the pill's own window requests are allowed without a question,
 *  except risky-action confirmations (`confirm`), which ask unless the user
 *  turned that off in Settings as well. Payments and passwords always ask. */
function allowedByAccess(request: DesktopGrantRequest): boolean {
  if (!pillHandlesGrant(request)) return false;
  if (isOwnListing(request)) return true;
  const confirm = request.kind === 'confirm';
  if (confirm && request.sensitive !== false) return false;
  if (isFromCall(request)) {
    const choice = getComputerAgentChoice();
    return choice.access === 'full-access' && (!confirm || choice.skipConfirm === true);
  }
  return task!.fullAccess && !task!.stopped && (!confirm || task!.skipConfirm);
}

function allowOnce(request: DesktopGrantRequest): void {
  const key = `grant:${request.requestId}`;
  if (autoAnswered.has(key)) return;
  autoAnswered.add(key);
  // After this redraw: answering takes it off the queue, which draws again.
  queueMicrotask(() => answerDesktopGrant(request.requestId, true));
}

function tellVoice(): void {
  const items = (task && chatOf(task)?.items.slice(task.from)) ?? [];
  const busy = Boolean(starting || (task && isBusy(task)));
  const error = task ? taskError(task) : notice?.text;
  const next: LiveAgentState = {
    busy,
    waitingForApproval: Boolean(asking),
    // Only once it is done, so the call is not told about every word.
    reply: busy ? '' : task?.stopped ? 'The user stopped it.' : error ? `It could not finish: ${error}` : lastReply(items) ?? '',
    ...(busy ? { currentActivity: progressLabel(items) } : {}),
    ...(asking ? { approvalSummary: asking } : {}),
  };
  if (JSON.stringify(next) !== JSON.stringify(get(pillAgentState))) pillAgentState.set(next);
}

function taskError(current: PillTask): string | null {
  const chat = chatOf(current);
  return current.error ?? (chat?.status === 'failed' ? chat.error ?? 'The agent stopped working.' : null);
}

/** The end of what is being said, starting at a whole word. */
function latestWords(caption: string): string {
  const said = caption.trim();
  return said.length > 260 ? `…${said.slice(-260).replace(/^\S*\s+/, '')}` : said;
}

function view(): PillState {
  actions = new Map();
  stopShown = stopTask;
  if (voice) {
    return voice.phase === 'listening'
      ? { phase: 'listening', title: voice.heard || 'Listening…', closeLabel: 'Cancel' }
      : { phase: 'transcribing', title: 'One moment…' };
  }
  const taskHint = get(computerAgentLoading) ? `${getComputerAgentName()} is loading, but you can type` : `Ask ${getComputerAgentName()} to do anything`;
  const compose = (placeholder: string, live = true) => ({ placeholder, live, shortcut: get(agentPillShortcut) ?? '' });
  const call = get(screenVoice);
  if (notice && !call?.active) {
    const { tab } = notice;
    return {
      phase: 'done', title: 'Not started', text: notice.text, closeLabel: 'Dismiss', compose: compose(taskHint),
      buttons: tab ? [button('settings', 'Open Settings', () => openSettings(tab), true)] : [],
    };
  }

  const chat = task && chatOf(task);
  if (task?.stopped && chat?.status === 'working') void interrupt(task);
  const callAsk = call?.active && callAskView(call);
  if (callAsk) return callAsk;
  const ask = task && !task.stopped && askView(task, chat, compose);
  if (ask) {
    asking = [ask.title, ask.text].filter(Boolean).join(': ');
    return ask;
  }

  if (call?.active) {
    stopShown = call.toggle;
    actions.set('mute', call.toggleMute);
    const busy = task && isBusy(task);
    const error = task && taskError(task);
    const rows: PillRow[] = [];
    if (call.watching) rows.push({ label: 'Seeing', text: call.watching, tone: 'see' });
    if (task) {
      rows.push(busy
        ? { label: task.agentName, text: progressLabel(chat?.items.slice(task.from) ?? []), tone: 'busy' }
        : { label: task.agentName, text: error ?? (task.stopped ? 'Stopped' : 'Done'), tone: error ? 'error' : 'done' });
    }
    if (notice) rows.push({ label: 'Not started', text: notice.text, tone: 'error' });
    return {
      phase: 'live', title: call.status, hint: getComputerAgentName(), text: latestWords(call.caption) || undefined, rows,
      mic: call.muted ? 'muted' : call.status === 'Listening' || call.status === 'Speaking' ? 'on' : 'wait',
      buttons: busy ? [button('stop-task', `Stop ${task?.agentName}`, stopTask)] : [],
      canStop: true, clickThrough: true,
    };
  }
  if (starting) return { phase: 'working', title: 'Starting', hint: starting, clickThrough: true };
  if (recoveredTask) {
    const interrupted = recoveredTask;
    return {
      phase: 'done',
      title: `${getComputerAgentName()} restarted`,
      text: 'It stopped unexpectedly during the last step. Check your screen first — the last action may already have happened.',
      buttons: [
        button('continue-recovery', 'Continue', () => continueRecoveredTask(interrupted), true),
        { ...button('open', 'Open chat', () => openTaskChat(interrupted.recordId)), top: true },
      ],
      closeLabel: 'Clear',
      compose: compose(taskHint),
    };
  }
  if (quickResult) return { phase: 'done', title: quickResult, closeLabel: 'Clear', compose: compose(taskHint) };
  if (call?.failed && !(task && isBusy(task))) {
    const { settingsTab: tab } = call;
    return {
      phase: 'done', title: 'Voice could not start', text: call.status, closeLabel: 'Dismiss', compose: compose(taskHint),
      buttons: tab ? [button('settings', 'Open Settings', () => { call.dismiss(); openSettings(tab); }, true)] : [],
    };
  }

  if (!task) return { phase: 'idle', title: '', closeLabel: 'Hide the pill', compose: compose(taskHint) };
  const current = task;
  if (isBusy(current)) {
    return {
      phase: 'working', title: progressLabel(chat?.items.slice(current.from) ?? []),
      hint: stalled(chat?.items.length ?? 0) ? `${current.agentName} · Slow connection` : current.agentName,
      canStop: true, clickThrough: true,
    };
  }
  quietSince = 0;
  const error = taskError(current);
  const reply = lastReply(chat?.items.slice(current.from) ?? [])?.slice(0, 1_500);
  return {
    phase: 'done',
    title: current.stopped ? 'Stopped' : error ? 'Could not finish' : 'Done',
    text: error ?? reply ?? undefined,
    buttons: [{ ...button('open', 'Open chat', () => openTaskChat(current.recordId)), top: true }],
    closeLabel: 'Clear', compose: compose('What next?'),
  };
}

function button(id: string, label: string, run: () => void, primary = false): PillButton {
  actions.set(id, run);
  return { id, label, primary };
}

/** What the voice agent needs answered: a window, or a task it wants to hand over. */
function callAskView(call: ScreenVoiceView): PillState | null {
  const request = get(desktopGrantQueue).find((entry) => isFromCall(entry) && !allowedByAccess(entry));
  const { pendingSend } = call;
  if (!request && !pendingSend) return null;
  stopShown = call.toggle;
  if (request) {
    const note = request.kind === 'window_list' || request.kind === 'confirm' ? '' : `\nPictures of it go to ${call.name} until the call ends.`;
    return grantView(request, call.name, note);
  }
  return {
    phase: 'ask', canStop: true, title: `Give this to ${getComputerAgentName()}?`, text: pendingSend!.text,
    buttons: [
      button('send:yes', 'Send', () => pendingSend!.answer(true), true),
      button('send:no', "Don't send", () => pendingSend!.answer(false)),
    ],
  };
}

function grantView(request: DesktopGrantRequest, who: string, note = ''): PillState {
  const target = `“${request.windowTitle ?? 'untitled'}”${request.process ? ` (${request.process})` : ''}`;
  const reason = request.reason && request.reason !== '(no reason given)' ? `\nIts reason: “${request.reason}”` : '';
  if (request.kind === 'confirm') {
    const action = request.action?.trim() || 'perform a sensitive action';
    return {
      phase: 'ask', canStop: true, title: 'Confirm action?',
      text: `${who} is about to ${action} in ${target}.${reason}`,
      buttons: [
        button(`grant:${request.requestId}:yes`, 'Allow once', () => answerDesktopGrant(request.requestId, true), true),
        button(`grant:${request.requestId}:no`, 'Cancel', () => answerDesktopGrant(request.requestId, false)),
      ],
    };
  }
  const what = request.kind === 'window_list' ? 'see which windows are open, and the names on your taskbar and desktop'
    : request.kind === 'control' ? `click and type in ${target}` : `see ${target}`;
  return {
    phase: 'ask', canStop: true, title: request.kind === 'control' ? 'Allow control?' : 'Allow it to look?',
    text: `${who} wants to ${what}.${reason}${note}`,
    buttons: [
      button(`grant:${request.requestId}:yes`, 'Allow', () => answerDesktopGrant(request.requestId, true), true),
      button(`grant:${request.requestId}:no`, "Don't allow", () => answerDesktopGrant(request.requestId, false)),
    ],
  };
}

function askView(
  current: PillTask, chat: StructuredChatState | null, compose: (placeholder: string, live: boolean) => PillState['compose'],
): PillState | null {
  const base = { phase: 'ask' as const, canStop: true };
  const request = get(desktopGrantQueue).find((entry) => isOurs(entry, current) && !allowedByAccess(entry));
  if (request) return grantView(request, current.agentName);

  const approval = chat?.approvals[0];
  if (!approval) return null;
  if (isDesktopToolApproval(approval) || (current.fullAccess && !approval.questions?.length)) {
    const key = `${current.recordId}:${approval.requestId}`;
    if (!autoAnswered.has(key)) {
      autoAnswered.add(key);
      answer(current, approval, 'accept');
    }
    return null;
  }
  const id = String(approval.requestId);
  if (approval.questions?.length) {
    const [question] = approval.questions;
    if (approval.questions.length > 1 || question.multiple) {
      return {
        ...base, title: 'It has some questions', text: approval.questions.map((entry) => entry.text).join('\n'),
        buttons: [button('open', 'Answer in Spacron', () => openTaskChat(current.recordId), true)],
      };
    }
    return {
      ...base, title: question.options.length ? 'Pick one' : 'It has a question', text: question.text,
      ...(question.allowOther ? { compose: compose('Type or speak an answer', false) } : {}),
      buttons: question.options.map((option) => button(`option:${id}:${option.id}`, option.label,
        () => answer(current, approval, 'accept', undefined, [{ optionIds: [option.id], other: '' }]))),
    };
  }
  const offered = approval.options?.length
    ? approval.options.map((option) => button(`approve:${id}:${option.id}`, option.label,
      () => answer(current, approval, option.kind?.startsWith('reject') ? 'decline' : option.kind === 'allow_always' ? 'acceptForSession' : 'accept', option.id),
      option.kind === 'allow_once'))
    : [
      button(`approve:${id}:once`, 'Allow', () => answer(current, approval, 'accept'), true),
      button(`approve:${id}:always`, 'Allow for this task', () => answer(current, approval, 'acceptForSession')),
      button(`approve:${id}:no`, "Don't allow", () => answer(current, approval, 'decline')),
    ];
  return { ...base, title: 'Allow this?', text: [approval.title, approval.detail].filter(Boolean).join('\n'), buttons: offered };
}

/** The CLI's own question about a desktop tool (`desktop-tool-approval.ts`). */
export function isDesktopToolApproval(approval: StructuredApproval): boolean {
  return approval.kind === 'other' && !approval.questions && isDesktopTool(approval.title);
}

function answer(
  current: PillTask, approval: StructuredApproval, decision: 'accept' | 'acceptForSession' | 'decline',
  optionId?: string, answers?: Parameters<typeof answerStructuredChatApproval>[5],
): void {
  const provider = get(structuredSessions)[current.recordId]?.provider;
  if (!provider) return;
  const option = optionId ?? (decision === 'decline' ? undefined : approval.options?.find((entry) => entry.kind === 'allow_once')?.id);
  // After this redraw: answering takes the approval off the list, which draws again.
  queueMicrotask(() => {
    answerStructuredChatApproval(provider, virtualPaneForStandaloneRecord(current.recordId), approval.requestId, decision, option, answers)
      .catch((error) => { current.error = error instanceof Error ? error.message : String(error); draw(); });
  });
}

const DESKTOP_STEPS: [RegExp, string][] = [
  [/desktop_(list|find)/, 'Looking for the window'],
  [/desktop_(screenshot|snapshot|read|see)/, 'Looking at the screen'],
  [/desktop_annotate/, 'Highlighting on screen'],
  [/desktop_actions/, 'Working in the app'],
  [/desktop_type|desktop_set/, 'Typing'],
  [/desktop_(key|press)/, 'Pressing keys'],
  [/desktop_scroll/, 'Scrolling'],
  [/desktop_focus/, 'Switching window'],
  [/desktop_wait/, 'Waiting for the app'],
  [/desktop_/, 'Clicking'],
  [/bash|shell|command|exec|terminal/i, 'Running a command'],
];

/** One short line about the latest step. */
export function progressLabel(items: readonly TerminalChatItem[]): string {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'tool') {
      const name = item.toolName || item.text;
      return DESKTOP_STEPS.find(([pattern]) => pattern.test(name))?.[1] ?? 'Working';
    }
    if (item.kind === 'assistant' && item.text.trim()) return plain(item.text).split('\n')[0].slice(0, 120);
    if (item.kind === 'user') break;
  }
  return 'Starting';
}

function lastReply(items: readonly TerminalChatItem[]): string | null {
  for (let i = items.length - 1; i >= 0 && items[i].kind !== 'user'; i -= 1) {
    if (items[i].kind === 'assistant' && items[i].text.trim()) return plain(items[i].text);
  }
  return null;
}

/** The pill shows plain text, so drop the commonest Markdown marks. */
function plain(text: string): string {
  return text.trim().replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/\*\*|`/g, '');
}

// --- Buttons ----------------------------------------------------------------

function press(id: string, text: string): void {
  if (id === 'talk') talk(text);
  else if (id === 'submit') submit(text);
  else if (id === 'live') startCall();
  else if (id === 'look') lookAhead();
  else if (id === 'stop') stopShown();
  else if (id === 'close') close();
  else if (id === 'moved') {
    spot = text;
    try { localStorage.setItem(SPOT_KEY, text); } catch { /* restricted storage */ }
    draw();
  } else actions.get(id)?.();
}

function close(): void {
  if (voice) voice.cancel();
  else if (notice) notice = null;
  else if (recoveredTask) recoveredTask = null;
  else if (quickResult) quickResult = null;
  else if (get(screenVoice)?.failed) get(screenVoice)?.dismiss();
  else if (task) { if (!isBusy(task)) forgetTask(); }
  else agentPillEnabled.set(false);
  draw();
}

function stopTask(): void {
  if (!task) return;
  const current = task;
  current.stopped = true;
  saveInterruptedTask(null);
  for (const request of get(desktopGrantQueue)) if (isOurs(request, current)) answerDesktopGrant(request.requestId, false);
  void interrupt(current);
  draw();
}

let interrupting = false;
async function interrupt(current: PillTask): Promise<void> {
  const provider = get(structuredSessions)[current.recordId]?.provider;
  if (!provider || interrupting) return;
  interrupting = true;
  try {
    await interruptStructuredChat(provider, virtualPaneForStandaloneRecord(current.recordId));
  } catch (error) {
    current.error = `Could not stop it: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    interrupting = false;
  }
}

function openSettings(tab: SettingsTab): void {
  notice = null;
  dashHost.openSettings(tab);
  draw();
}

// --- Voice ------------------------------------------------------------------

/** The question the agent is waiting on, when it can be answered in words. */
function spokenQuestion(): { current: PillTask; approval: StructuredApproval } | null {
  if (!task || task.stopped) return null;
  const approval = chatOf(task)?.approvals[0];
  return approval?.questions?.length === 1 && approval.questions[0].allowOther ? { current: task, approval } : null;
}

/** Nothing can be started now: something is running, or computer use is off. */
function cannotStart(): boolean {
  if (starting || get(screenVoice)?.active || (task && isBusy(task) && !spokenQuestion())) return true;
  if (get(screenVoice)?.failed) get(screenVoice)?.dismiss();
  quickResult = null;
  notice = get(computerUse) === true ? null
    : { text: 'Turn on Allow computer use so the agent can work in your apps.', tab: 'computer-agent' };
  draw();
  return notice !== null;
}

/** Typed or spoken words: the answer to an open question, else a task. */
function submit(text: string): void {
  if (!text || cannotStart()) return;
  const question = spokenQuestion();
  if (question) answer(question.current, question.approval, 'accept', undefined, [{ optionIds: [], other: text }]);
  else {
    const parsed = agentAsked() ? null : parseQuickCommand(text, getComputerAgentName());
    // Opening an app or folder is done on screen, like a person would: the agent
    // moves to the search box, types the name and clicks the result. The instant
    // shortcut would open it with no visible movement at all.
    const command = parsed && (parsed.kind === 'open' || parsed.kind === 'folder') ? null : parsed;
    if (command) void doWithoutAgent(command, text);
    else giveToAgent(text);
  }
}

function giveToAgent(text: string): void {
  runPillTask(text).catch(() => { /* shown in the pill */ });
}

/** Whether these words may answer what the agent just asked in its reply. */
function agentAsked(): boolean {
  return task !== null && /\?\s*$/.test(lastReply(chatOf(task)?.items.slice(task.from) ?? []) ?? '');
}

/** Done at once, with no model to wait for; the agent gets it if that did not work. */
async function doWithoutAgent(command: QuickCommand, text: string): Promise<void> {
  starting = getComputerAgentName();
  draw();
  const result = await runQuickCommand(command).catch((error) => {
    console.warn('[pill] left to the agent:', error);
    return null;
  });
  starting = null;
  // A look from before this shows a screen that is gone.
  lastLook = null;
  outdatedBefore = Date.now() + 1;
  if (result === null) { giveToAgent(text); return; }
  quickResult = result;
  getReady();
  draw();
}

function startCall(): void {
  if (cannotStart()) return;
  get(screenVoice)?.toggle();
}

/** `typed` is what is already in the text box; the spoken words follow it. */
function talk(typed: string): void {
  if (voice) { voice.finish(); return; }
  if (cannotStart()) return;
  if (!spokenQuestion()) lookAhead();
  listen((spoken) => {
    const entry = { text: spoken, raw: spoken, target: 'task' as const, targetLabel: 'Computer agent' };
    if (hasDashTranscriptionSink()) dashHost.recordTranscription?.(entry);
    else recordTranscription(entry);
    submit([typed, spoken].filter(Boolean).join(' '));
  });
}

/** Listen until the user stops talking, then hand over everything they said. */
function listen(done: (text: string) => void): void {
  const said: string[] = [];
  const giveUpAt = Date.now() + NO_SPEECH_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finishing = false;
  let settled = false;
  let spoke = false;
  let speechAt = 0;
  // Words are being written down. Stopping now would lose what was said since.
  let writing = false;
  // True when the recognizer waited the full silence before transcribing, so we
  // can hand off as soon as transcription finishes instead of waiting again.
  let processedTurn = false;
  let resumed = false;
  const quietFor = createQuietMeter();

  const settle = (text: string, problem?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    voice = null;
    session.setConversationMode(false);
    session.stop();
    if (text) done(text);
    else if (problem) notice = { text: problem };
    draw();
  };
  const finish = () => {
    if (finishing || settled) return;
    finishing = true;
    clearTimeout(timer);
    current.phase = 'transcribing';
    draw();
    session.setConversationMode(false);
    // The last words arrive before onEnd.
    timer = setTimeout(() => settle(heard(), 'Your words could not be transcribed.'), 45_000);
    session.stop();
  };
  const heard = () => correctDictation(said.join(' ')).trim();

  const session = createVoiceInputSession({
    onSpeechStart: () => {
      spoke = true;
      speechAt = Date.now();
      clearTimeout(timer);
    },
    // Still talking while the last words were written down.
    onSpeechContinue: () => {
      spoke = true;
      resumed = true;
      clearTimeout(timer);
      if (current.phase === 'transcribing' && !finishing) {
        current.phase = 'listening';
        draw();
      }
    },
    onStart: () => {
      writing = false;
      processedTurn = false;
      if (current.phase === 'transcribing' && !finishing) {
        current.phase = 'listening';
        draw();
      }
    },
    onProcessingStart: () => {
      writing = true;
      processedTurn = true;
      clearTimeout(timer);
      if (!finishing && !settled) {
        current.phase = 'transcribing';
        draw();
      }
    },
    onAudioLevel: (level) => {
      if (finishing || settled) return;
      getElectronBridge()?.pill?.level(level);
      // Room noise can hold a turn open, so the timers below may never run out.
      const now = Date.now();
      if (quietFor(level, now) >= DONE_QUIET_MS && now - speechAt >= DONE_QUIET_MS && (spoke || current.heard) && !writing) finish();
    },
    onInterim: (words) => {
      if (settled || finishing || !words.trim()) return;
      spoke = true;
      clearTimeout(timer);
      current.heard = [...said, words.trim()].join(' ');
      draw();
    },
    onResult: (words) => {
      if (settled || !words.trim()) return;
      spoke = true;
      said.push(words.trim());
      current.heard = said.join(' ');
      if (!finishing && !processedTurn) {
        clearTimeout(timer);
        timer = setTimeout(finish, PAUSE_MS);
      }
      draw();
    },
    onTurnComplete: () => {
      if (settled || finishing) return;
      clearTimeout(timer);
      const wasProcessed = processedTurn;
      processedTurn = false;
      writing = false;
      if (wasProcessed && said.length) {
        resumed = false;
        session.start().catch(() => settle(heard(), 'Could not start the microphone.'));
        if (!resumed) finish();
        return;
      }
      timer = said.length ? setTimeout(finish, PAUSE_MS)
        : setTimeout(() => settle('', 'I did not hear anything.'), Math.max(1_000, giveUpAt - Date.now()));
      session.start().catch(() => settle(heard(), 'Could not start the microphone.'));
    },
    onEnd: () => settle(heard(), 'I did not hear anything.'),
    onError: (message) => settle(heard(), message),
  }, { mode: 'utterances', gapCapture: 'continuous', silenceMs: DONE_QUIET_MS, shouldPreview: () => false, getContext: heard });

  const current = { phase: 'listening' as 'listening' | 'transcribing', heard: '', finish, cancel: () => settle('') };
  if (!session.isSupported()) {
    notice = { text: 'Set up voice input in Settings > Voice first.', tab: 'voice' };
    draw();
    return;
  }
  voice = current;
  draw();
  session.setConversationMode(true);
  timer = setTimeout(() => settle('', 'I did not hear anything.'), NO_SPEECH_MS);
  session.start().catch(() => settle('', 'Could not start the microphone.'));
}

// In development an edit replaces this module while the app is open, and nothing
// calls `initAgentPill` again. `hot.data` outlives the copies; `dispose` would
// not run, because the components importing this file accept the update.
const hot = import.meta.hot;
if (hot) {
  const wasRunning = (hot.data.stop as typeof stopAgentPill | undefined)?.();
  hot.data.stop = stopAgentPill;
  if (wasRunning) setTimeout(initAgentPill);
}
