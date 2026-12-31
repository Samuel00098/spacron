import { PastedKeyList, pasteKeysPrivately, secureBeforeSend } from './PastedKeys';
import { findPastedKeys } from '$lib/services/pasted-keys';
import { useFloatingComposer } from './useFloatingComposer';
import { useThreadRef, useThreadScope, useThreadState, type ThreadScope } from '$lib/react/useThreadScope';
import { usePopoverLayout } from './usePopoverLayout';
import { stripSideChatContext, typedPrompt, type SideParentSummary } from '$lib/services/side-chat-context';
import { forkToNewChat } from '$lib/services/structured-chat/fork-chat';
import { canReference, samePlace, threadIds, threadPrompt, threadToken } from '$lib/services/structured-chat/thread-links';
import { botIds, botPrompt, botToken } from '$lib/services/bots/bot-links';
import { botHostState, bots, fetchBotLog, openBots, runsFor, visibleBots } from '$lib/services/bots/bots';
import { botChatReply } from '$lib/services/bots/botVisuals';
import { openSpacronLink } from '$lib/services/mcp-app-actions';
import { resolveReferencedTerminalThreads } from '$lib/services/structured-chat/terminal-threads';
import { structuredSessions, recordItemsSnapshot, linkThreads, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { visibleAgentPrompt } from '$lib/services/orchestrator/agent-charter';
import LiveAgentVoice from './LiveAgentVoice';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isBridgeHandledDrop } from '$lib/platform/shims/window';
import { dropPositionToCss, isTauriRuntime } from '$lib/utils/tauri';
import { revealAgentChat } from '$lib/services/reveal-agent-chat';
import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChatFileViewer from '$lib/components/workspace/ChatFileViewer';
import StandaloneChatFiles from '$lib/components/workspace/StandaloneChatFiles';
import {
  STANDALONE_CHAT_FILE_VIEWER_WIDTH_KEY,
  useChatFileViewerResize,
} from '$lib/components/workspace/chatFileViewerResize';
import { invoke } from '@tauri-apps/api/core';
import { projects } from '$lib/stores/workspace';
import { rightSidebarVisible } from '$lib/stores/layout';
import { chatDiffReview } from '$lib/stores/chatDiffReview';
import { samePath } from '$lib/utils/paths';
import { marked } from 'marked';
import { exportChat, type ChatExportFormat } from '$lib/services/chat-export';
import { savedPrompts, savePrompt } from '$lib/stores/savedPrompts';
import DOMPurify from 'dompurify';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { HolidaySnow } from '$lib/components/shared/HolidaySnow';
import { copyTextToClipboard, rgbaToPngBytes } from '$lib/utils/clipboard';
import { showToast } from '$lib/stores/notification';
import { getAgentRoster } from '$lib/stores/runs';
import { buildChatContextHandoff } from '$lib/services/chat-context-handoff';
import {
  getAgentDisplayName,
  getSessionAgentStartedAt,
  getSessionOutputProduced,
  getSessionRoot,
  sendAgentPromptDirect,
  spawnAgentPreset,
  writeToSession,
} from '$lib/stores/terminal';
import { jumpToLine, openFile } from '$lib/stores/editor';
import { chatFindRequest } from '$lib/stores/projectListChatOpen';
import { CHAT_MARKDOWN_URI_REGEXP, parseChatFileLink, resolveChatFilePath } from '$lib/services/chat-markdown-links';
import {
  bindTranscript,
  contextUsageFor,
  effortApplyFor,
  applyClaudeSwitch,
  modelApplyFor,
  readTerminalTranscript,
  sendMatchKey, unlandedSends,
  setTerminalChatView,
  transcriptAgentFor,
  permissionArgs,
  permissionDescription,
  permissionModesFor,
  applyLaunchView,
  typeSlashCommand,
  serialPaneWrite,
  clearsInputWithCtrlU,
  relaunchTerminalAgent,
  applyModelChange,
  applyPermissionChange,
  clearSessionPicks,
  setSessionPicks,
  sessionPermissionMode,
  useSessionPicks,
  PERMISSION_MODE_COPY,
  type ChatPermissionMode,
  type ContextUsage,
  type SessionOptionApply,
  type TerminalChatItem,
} from '$lib/services/terminal-chat';
import { freshLiveAgentProviderModels, loadLiveAgentProviderModels, peekLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/chat-provider-adapters';
import { REASONING_LABELS } from '$lib/services/orchestrator/reasoning-levels';
import type { ChatReasoningEffort } from '$lib/types/chat';
import { useStore } from '$lib/react/useStore';
import { usePluginMenuRows } from '$lib/services/chat-menu-plugins';
import { chatFollowUpSuggestions, findShortcutKeys } from '$lib/stores/settings';
import { useSettingsStore } from '$lib/stores/zustand/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { toggleTerminalTranscription } from '$lib/services/transcription-hotkey';
import { DictationIcon, DictationPreview, DictationWaveformBar, useComposerDictation } from '$lib/components/shared/DictationControls';
import type { WorktreeInfo } from '$lib/services/orchestrator/worktree-manager';
import ImageViewer, { persistAnnotatedPng, type ViewerImage } from '$lib/components/shared/ImageViewer';
import { requestTerminalInput, terminalInputRequest, terminalChatInputRequest } from '$lib/stores/terminal';
import { useSessionVisuals } from '$lib/services/structured-chat/visuals';
import { ChatVisual, splitReply, visualReplyText } from './ChatVisual';
import { AgentModeChip, AnswerReceipts, useApprovalReceipts, GoalPanel, SignInNotice, StoppedTurnNotice, SubagentBackButton, looksLikeAuthError } from './StructuredChatExtras';
import { SubagentSpawnReceipts } from './StructuredSubagentsPanel';
import {
  clearChatDraft, forgetInflightSend, normalizeDraft, readChatDraft, rememberInflightSend, takeInflightSend, writeChatDraft,
  type DraftOwner,
} from '$lib/services/structured-chat/drafts';
import { parseDroppedPaths } from '$lib/services/structured-chat/attachments';
import { clearStructuredChatUnread, markStructuredChatUnread } from '$lib/services/structured-chat/panes';
import PromptCard from './PromptCard';
import { answerScreenPrompt, dismissScreenPrompt, promptKey, readScreenPrompt, type ScreenPrompt } from '$lib/services/terminal-prompt';
import { codexFooterModel, startCommandCapture } from '$lib/services/terminal-command-output';
import {
  getLiveScreen,
  getSentCommands,
  nextCommandId,
  setLiveScreen,
  subscribeChatCommands,
  updateSentCommands,
  type LiveScreen,
  type SentCommand,
} from '$lib/services/terminal-chat-commands';
import { readTerminalScreen } from '$lib/services/terminal-screen';
import { opencodeFooterModel, opencodeModelFromFooter } from '$lib/services/terminal-chat-inplace';
import { get } from '$lib/stores/storeCompat';
import {
  CHAT_FONT_SIZE_RANGE,
  chatAppearance,
  chatCiLines,
  chatComposerSpellcheck,
  chatLinkPreviews,
  chatMarkNewMessages,
  chatPullRequests,
  chatQueueFollowUps,
  chatScrollToLatestOnSend,
  chatShowTimestamps,
  chatSuggestedPrompts,
  chatToolCallsVisibility,
  chatTurnDiffs,
  type ChatToolCallsVisibility,
  chatUsageAutoContinue,
} from '$lib/stores/chatViewSettings';
import {
  fileChangesFor,
  forkArgs,
  itemTime,
  latestTodos,
  shouldShowTodoDock,
  mentionAt,
  openedPullRequests,
  opensInTerminal,
  closesAfterReading,
  rollupChanges,
  runMedia,
  slashCommandsFor,
  slashQuery,
  terminalChatContextText,
  type SlashCommand,
  trailingUsageLimit,
  type FileChange,
} from '$lib/services/terminal-chat-rich';
import { turnCardFiles, turnFilesFor, usePastTurnFiles, useTurnFiles } from '$lib/services/turn-files';
import { foldUserText } from '$lib/services/chat-fold';
import { enqueue, moveQueued, removeQueued, shiftQueue, updateQueued, useQueue, type QueuedMessage } from '$lib/services/terminal-chat-queue';
import { highlightCodeElement } from '$lib/services/chat-highlight';
import {
  getStructuredChat,
  interruptStructuredChat,
  sendStructuredChat,
  setStructuredChatAccess,
  setStructuredChatEffort,
  setStructuredChatFast,
  setStructuredChatUltracode,
  setStructuredChatModel,
  subscribeStructuredChat,
} from '$lib/services/structured-chat/registry';
import { stripFollowUpItems, turnFollowUp } from '$lib/services/follow-up-suggestions';
import { modelTogglesFor, type ModelToggleId, type ModelToggleSpec } from '$lib/services/model-toggles';
import { runAgentSignIn, supportsChatSignIn } from '$lib/services/agent-signin';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { accountsState, activeAccount } from '$lib/stores/agentAccounts';
import { commandForStructuredAgent, useStructuredChatHistory, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
import { AskCard, InlineAnswerReceipt } from './AskCard';
import PermissionCard, { approvalChoices } from './PermissionCard';
import { answerDisplayLabels, type AskAnswer } from '$lib/services/structured-chat/ask';
import { formatTextAskReply, withoutPanelPrompt, trailingAssistantTextAsk } from '$lib/services/structured-chat/text-questions';
import { ownsUsageContinue } from '$lib/services/structured-chat/usage-continue';
import { answerStructuredApproval, autoNameStructuredPane, dismissAwaitingAnswer, hydrateStructuredHistory, loadSavedJournal, reconnectStructuredSession, recordForPane, recordSubagentSpawnCommand, resumeStoppedTurn, rewindStructuredSession, savedJournalPending, subagentSpawnReceipts, useStructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import { openSideChat, runStructuredCommand, STRUCTURED_COMMANDS } from '$lib/services/structured-chat/commands';
import {
  backgroundCompactByPane,
  canBackgroundCompact,
  cancelQueuedBackgroundCompact,
  maybeAutoBackgroundCompact,
  startBackgroundCompact,
} from '$lib/services/structured-chat/background-compact';
import { claudeCatalogId, modelCatalogNote, modelCatalogStatus, selectedModelIssue } from '$lib/services/structured-chat/model-catalog';
import { requestHandoffPicker } from '$lib/services/structured-chat/handoff-coordinator';
import { rememberStructuredSources } from '$lib/services/structured-chat/session-store';
import { stepReasoningEffort } from '$lib/services/structured-chat/chat-ux';
import type { StructuredAccess, StructuredChatState } from '$lib/services/structured-chat/provider';
import StructuredAgentModelPicker from './StructuredAgentModelPicker';
import RemoteControlBadge, { PhoneSwitchButton } from './RemoteControlBadge';
import { renderedVisuals } from '$lib/services/rendered-visuals';
import { mediaCandidates, mediaKind, turnMedia } from '$lib/services/chat-media';
import ChatMedia from './ChatMedia';
import {
  CommandOutput,
  CommandRow,
  ComposerMenu,
  FindBar,
  ChatLinkOpenerContext,
  LinkHoverCard,
  MessageActions,
  markPointerMessage,
  clearPointerMessage,
  MessageRail,
  NewMessagesLine,
  PullRequestCard,
  QueueCards,
  SelectionQuote,
  SuggestedPrompts,
  TodoDock,
  TurnChanges,
  UsageLimitRow,
  skillSuggestions,
  suggestionCommand,
  type ChatSkillEntry,
  type ComposerSuggestion,
} from './TerminalChatRich';
import { agentCommands, agentCommandsKey } from '$lib/services/agent-commands';
import { canProbeCommands, probeAgentCommands } from '$lib/services/agent-command-probe';
import { ToolRun, visibleToolRunItems } from './TerminalChatToolRun';
import { ChatItem, ChatScroller, ChatStatus, TurnHeader, type ChatScrollerHandle } from './ChatThread';
import { chatTurns, claimLandedSends, turnElapsed } from '$lib/services/chat-turns';
import { linkLabel, messagingStatus, sendToChannel } from '$lib/services/messaging';
import TerminalChatContextMenu, {
  ComposerContextMenu,
  openComposerContextPoint,
  type ChatMenuAgent,
  type ChatMenuPoint,
  type ComposerContextPoint,
} from './TerminalChatContextMenu';
import { estimateContext } from '$lib/services/long-chat';
import { ContextRing } from './ContextBreakdownPopover';
import { visibleSwitches } from '$lib/services/structured-chat/visible-switches';
import ChatNotice from './ChatNotice';
import './TerminalChatView.css';

export { ContextRing };
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { BackgroundTasks } from './BackgroundTasks';
import { openBackgroundTaskInTerminal } from '$lib/services/structured-chat/background-task-terminal';

/** What tool rows deep in the thread need from the view. */
export type RichContextValue = {
  /** A link in a reply was hovered (rect) or left (null). */
  onLinkHover: (url: string, rect: DOMRect | null) => void;
  cwd: string | null;
  parentSessionId: string | null;
  diffs: boolean;
  onOpenFile: (path: string, line?: number) => void;
  /** Optional override for external web links (e.g. Standalone Chat / Bot browser). */
  onOpenUrl?: (url: string) => void;
  /** Opens pictures full size. */
  onOpenImage?: (images: string[], index: number) => void;
  /** A second folder the agent's own paths may start from (a bot's home). */
  alsoIn?: string | null;
  renderNested: (items: TerminalChatItem[]) => React.ReactNode;
};
export const RichContext = createContext<RichContextValue | null>(null);

/** Usage-limit stops already continued, so a reset sends "continue" once. */
const continuedLimits = new Set<string>();

/** A path from a tool call or Markdown link, made absolute against the pane's folder. */
function resolvePath(root: string | null, path: string): string {
  return resolveChatFilePath(root, path);
}

const POLL_MS = 900;
const POLL_HIDDEN_MS = 4000;
const READ_TIMEOUT_MS = 8000;

type PendingSend = { id: number; text: string; key: string; seenBefore: number; usersBefore: number; at: number; images: string[] };

/** An image waiting in the composer: saved to disk (the CLI gets the path) with a preview to show. */
type Attachment = QueuedMessage['images'][number] & { id: number; name: string; revoke?: string };

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

function quotedPaths(paths: string[]): string {
  return paths.map((path) => (/\s/.test(path) ? `"${path}"` : path)).join(' ');
}

/** Quote a path only when it has spaces, with forward slashes, as a terminal drop does. */
function terminalPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.includes(' ') ? `"${normalized}"` : normalized;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Paste a path into the pane through xterm (bracketed, no Enter) and wait until it has gone in. */
async function pasteIntoPane(sessionId: number, text: string): Promise<void> {
  requestTerminalInput(sessionId, text);
  const started = Date.now();
  while (Date.now() - started < 3000) {
    const pending = get(terminalInputRequest);
    if (!pending || pending.sessionId !== sessionId) break;
    await sleep(50);
  }
  await sleep(250);
}

/** A send whose row never lands (no transcript found, CLI rejected it) stops counting as busy. */
const PENDING_EXPIRY_MS = 90_000;

/** Keys a TUI prompt (approval, picker, question) answers to, sent straight to the PTY. */
const PROMPT_KEYS: { label: string; title: string; data: string }[] = [
  { label: '1', title: 'Send 1 (usually “Yes”)', data: '1' },
  { label: '2', title: 'Send 2', data: '2' },
  { label: '3', title: 'Send 3', data: '3' },
  { label: '↑', title: 'Arrow up', data: '\x1b[A' },
  { label: '↓', title: 'Arrow down', data: '\x1b[B' },
  { label: 'Enter', title: 'Press Enter', data: '\r' },
  { label: 'Esc', title: 'Press Escape', data: '\x1b' },
];

// Chat-side state that must outlive the view (it unmounts while the pane shows
// its terminal) lives in `terminal-chat-commands.ts`, which also records the
// commands typed straight into the terminal.
function useChatState(sessionId: number): { sent: SentCommand[]; live: LiveScreen | null } {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeChatCommands(bump), []);
  return { sent: getSentCommands(sessionId), live: getLiveScreen(sessionId) };
}

/**
 * The transcript as a reader sees it: turns, with each run of tool calls folded
 * into one activity block under the message before it (Orca's fold units:
 * an assistant row absorbs the tool rows that follow it), so calls stay in
 * the order they ran.
 */
type Block =
  | { type: 'user'; item: TerminalChatItem }
  | { type: 'assistant'; item: TerminalChatItem }
  | { type: 'activity'; id: string; items: TerminalChatItem[] }
  | { type: 'notice'; item: TerminalChatItem }
  | { type: 'command'; item: TerminalChatItem }
  | { type: 'output'; item: TerminalChatItem };

/** `breakAfter`: rows that must end their block, so a receipt can follow them. */
function toBlocks(items: TerminalChatItem[], breakAfter?: ReadonlySet<string>): Block[] {
  const blocks: Block[] = [];
  for (const item of items) {
    if (item.kind === 'user') {
      blocks.push({ type: 'user', item });
    } else if (item.kind === 'notice') {
      blocks.push({ type: 'notice', item });
    } else if (item.kind === 'command') {
      blocks.push({ type: 'command', item });
    } else if (item.kind === 'command-output') {
      blocks.push({ type: 'output', item });
    } else if (item.kind === 'assistant') {
      blocks.push({ type: 'assistant', item });
    } else {
      const last = blocks[blocks.length - 1];
      if (last?.type === 'activity' && !breakAfter?.has(last.items[last.items.length - 1].id)) last.items.push(item);
      else blocks.push({ type: 'activity', id: item.id, items: [item] });
    }
  }
  return blocks;
}

function useStructuredRuntime(agent: StructuredChatAgent | null | undefined, sessionId: number) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const current = agent ? getStructuredChat(agent, sessionId) : null;
  const lastRef = useRef<StructuredChatState | null>(current);
  lastRef.current = current;
  useEffect(() => {
    if (!agent) return undefined;
    lastRef.current = getStructuredChat(agent, sessionId);
    return subscribeStructuredChat(agent, () => {
      const next = getStructuredChat(agent, sessionId);
      if (next === lastRef.current) return;
      lastRef.current = next;
      bump();
    });
  }, [agent, sessionId]);
  return current;
}

/**
 * The rich chat surface shared by terminal-backed and structured sessions.
 * Terminal sessions read/write the CLI transcript and PTY; structured sessions
 * read/write the provider runtime while the same pane and composer remain.
 */
const forkedChatSessions = new Set<number>();

/** The models a structured chat offers. */
function structuredModels(agent: StructuredChatAgent | null | undefined, state: Parameters<typeof modelCatalogStatus>[1]): AgentProviderModel[] {
  // Only a live, successful catalog is authoritative. When the request
  // failed, the last good list is shown (and labelled) instead of an
  // empty one that would look like "no models".
  const status = agent ? modelCatalogStatus(agent, state) : null;
  const source = status?.kind === 'loaded' || status?.kind === 'cached' ? status.models : [];
  return source.map((model) => ({
    id: model.id,
    label: model.label,
    description: model.description ?? undefined,
    reasoningEfforts: model.efforts as ChatReasoningEffort[],
    defaultReasoningEffort: model.defaultEffort as ChatReasoningEffort | undefined,
    supportsFast: model.supportsFast,
    isDefault: model.isDefault,
  }));
}

export default function TerminalChatView({
  threadKey,
  sessionId,
  agentPreset,
  arenaLabel,
  isRunning: terminalRunning,
  worktree = null,
  structuredAgent = null,
  onOpenTerminal,
  openTerminalDisabled = false,
  cwd = null,
  standalone = false,
  useWorkspaceTools = false,
  hideContextLine = false,
  newThreadBar,
  threadBar,
  agentPicker = false,
  savedThreadId,
  lazyStart = false,
  pendingModel = null,
  pendingEffort = null,
  pendingAccess = null,
  onPickAccess,
  onRevealFolder,
  standaloneFolderLabel,
  onEnsureFileWorkspace,
  onSwitchAgent,
  onSelectTerminalAgent,
  onLazySend,
  onEnsureStarted,
  onCreateProjectFromChat,
  onCloseStandalone,
  standaloneBrowserCount,
  standaloneBrowserOpen,
  onToggleStandaloneBrowser,
  filePaneHost,
  onFilesPaneOpen,
  closeFilesNonce,
  onOpenUrl,
  onPreviewFile,
  showParentBackBar = false,
}: {
  /** Set by a host that shows many threads in one view: a change starts the next thread clean without rebuilding the view. */
  threadKey?: string;
  sessionId: number;
  agentPreset: string;
  /** Arena owns identity and model controls. Keep the provider intact for chat actions. */
  arenaLabel?: string;
  isRunning: boolean;
  worktree?: WorktreeInfo | null;
  /** When set, the same chat UI is backed by the structured provider, not the PTY. */
  structuredAgent?: StructuredChatAgent | null;
  onOpenTerminal?: () => void;
  /** The host cannot move this chat to a terminal right now, e.g. mid-reply. */
  openTerminalDisabled?: boolean;
  /** Explicit working directory for `@` mentions & skills when there is no PTY (standalone/side chats). */
  cwd?: string | null;
  /** True when rendering an outside-of-project standalone structured chat. */
  standalone?: boolean;
  /** Route Files, Editor and Browser to the shared workspace sidebar instead of standalone-only panes. */
  useWorkspaceTools?: boolean;
  /** Hide the folder/chat naming strip under the composer (when shown in the top header instead). */
  hideContextLine?: boolean;
  /** Drawn under the composer of a new thread (the workspace and worktree pickers). */
  newThreadBar?: React.ReactNode;
  /** Drawn in the same place once the thread has started. */
  threadBar?: React.ReactNode;
  /**
   * A project list chat: no terminal, and the Agent → Model → Reasoning picker
   * and `/agent` as in a standalone chat, without the standalone header.
   */
  agentPicker?: boolean;
  /** True when the chosen standalone agent hasn't been booted yet (starts on first send). */
  savedThreadId?: string;
  lazyStart?: boolean;
  pendingModel?: string | null;
  pendingEffort?: string | null;
  /** The access an unstarted standalone chat will start with, and how to change it. */
  pendingAccess?: StructuredAccess | null;
  onPickAccess?: (access: StructuredAccess) => void;
  /** Show a standalone chat's folder in the file manager. */
  onRevealFolder?: () => void;
  standaloneFolderLabel?: string;
  onEnsureFileWorkspace?: () => Promise<void>;
  onSwitchAgent?: (agent: StructuredChatAgent, model: string | null, effort: string | null) => Promise<void>;
  /** Open a terminal-only CLI (or chat-capable CLI in native terminal mode) inside this thread. */
  onSelectTerminalAgent?: (command: string, model: string | null, effort: string | null) => Promise<void> | void;
  onLazySend?: (text: string, images: string[]) => Promise<void>;
  onEnsureStarted?: () => Promise<number | null>;
  onCreateProjectFromChat?: () => void;
  onCloseStandalone?: () => void;
  standaloneBrowserCount?: number;
  standaloneBrowserOpen?: boolean;
  onToggleStandaloneBrowser?: () => void;
  /** Optional sibling host element to portal the Files / file viewer into as a right sidebar bento card. */
  filePaneHost?: HTMLElement | null;
  /** Called when the Files pane or a file preview opens (e.g. so the Browser pane can close). */
  onFilesPaneOpen?: () => void;
  /** Increment to close the Files pane from outside (e.g. when Browser opens). */
  closeFilesNonce?: number;
  /** Keep file links inside the owning view when it covers the editor. */
  onPreviewFile?: (path: string) => void;
  /** Optional override for external web links (e.g. Standalone Chat browser). */
  onOpenUrl?: (url: string) => void;
  /** Render the back-to-parent bar inside the chat header when no pane titlebar wraps it. */
  showParentBackBar?: boolean;
}) {
  const thread = useThreadScope(threadKey);
  // Names a part that starts over with each thread while the view around it stays.
  const threadPart = (name: string) => `${name}:${threadKey ?? ''}`;
  const structuredMode = Boolean(structuredAgent);
  const rightSidebarOpen = useStore(rightSidebarVisible);
  const chatReview = useStore(chatDiffReview);
  const standaloneTurnReview = chatReview?.kind === 'turn' && chatReview.standalone;
  const canSwitchAgent = standalone || agentPicker;
  const structuredState = useStructuredRuntime(structuredAgent, sessionId);
  const structuredHistory = useStructuredChatHistory(sessionId);
  const structuredRecord = useStructuredSessionRecord(sessionId);
  const loginCommand = structuredAgent ? commandForStructuredAgent(structuredAgent) : '';
  const loginAccount = structuredRecord?.accountId ?? 'default';
  const canSignIn = supportsChatSignIn(loginCommand, Boolean(useStore(remoteTarget)), loginAccount,
    activeAccount(useStore(accountsState), 'codex')?.id ?? 'default');
  // Whose unsent text this is: the chat's own id, which outlives the pane number.
  // Kept while the pane lets go of its record (a chat closing or resting).
  const lastRecordRef = useThreadRef<{ sessionId: number; id: string } | null>(thread, null);
  const recordId = savedThreadId ?? structuredRecord?.id;
  if (recordId) lastRecordRef.current = { sessionId, id: recordId };
  const draftOwner: DraftOwner = recordId
    ?? (lastRecordRef.current?.sessionId === sessionId ? lastRecordRef.current.id : sessionId);
  // The journal is the durable copy of the conversation: a view mounting with
  // no history picks up whatever the live provider no longer holds.
  // Before paint, like the other effects that fill a chat in: opening one must
  // not show an empty frame first.
  useLayoutEffect(() => {
    if (structuredAgent) hydrateStructuredHistory(sessionId);
  }, [thread, structuredAgent, sessionId]);
  // Messages still being read from disk: not loaded, and not an empty chat.
  const journalPending = structuredMode && recordId ? savedJournalPending(recordId) : false;
  const [, journalArrived] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!journalPending || !recordId) return undefined;
    let cancelled = false;
    void loadSavedJournal(recordId).then(() => { if (!cancelled) journalArrived(); });
    return () => { cancelled = true; };
  }, [thread, journalPending, recordId]);
  // A send that was in flight when the app closed may never have arrived. Once
  // the journal is read back, a message the transcript does not show is offered
  // again instead of vanishing.
  const restoredInflightRef = useThreadRef<DraftOwner | null>(thread, null);
  useEffect(() => {
    if (!structuredMode || restoredInflightRef.current === draftOwner) return undefined;
    restoredInflightRef.current = draftOwner;
    const saved = takeInflightSend(draftOwner);
    if (!saved || Date.now() - saved.at < 1500) return undefined;
    const text = saved.text;
    const timer = setTimeout(() => {
      const shown = [...structuredHistory, ...(structuredState?.items ?? [])]
        .some((item) => item.kind === 'user' && typedPrompt(item.text).trim() === typedPrompt(text).trim());
      if (!shown) setUncertainSend(text);
    }, 800);
    return () => clearTimeout(timer);
  }, [thread, structuredMode, draftOwner]);
  const agent = transcriptAgentFor(agentPreset) ?? (structuredAgent as NonNullable<ReturnType<typeof transcriptAgentFor>> | null);
  const agentLabel = arenaLabel ?? getAgentDisplayName(agentPreset) ?? agentPreset;
  const isRunning = structuredMode
    ? lazyStart || structuredState?.status === 'ready' || structuredState?.status === 'working'
    : terminalRunning;
  const textareaRefEarly = useThreadRef<HTMLTextAreaElement | null>(thread, null);
  const [rawItems, setItems] = useThreadState<TerminalChatItem[]>(thread, () => (
    structuredMode ? [...structuredHistory, ...(structuredState?.items ?? [])] : []
  ));
  // Keep reasoning in the underlying transcript and show tool summaries and
  // replies in structured Chat. The composer reads follow-ups from rawItems.
  // Keep the visible array reference stable when only hidden reasoning chunks
  // changed, so streaming thoughts never re-render the message list.
  const prevVisibleItemsRef = useThreadRef<TerminalChatItem[]>(thread, []);
  const items = useMemo(() => {
    const next = visibleSwitches(stripFollowUpItems(rawItems))
      .filter((item) => !structuredMode || item.kind !== 'reasoning')
      .map((item) => {
        if (item.kind !== 'user') return item;
        const clean = typedPrompt(item.text);
        return clean === item.text ? item : { ...item, text: clean };
      });
    const prev = prevVisibleItemsRef.current;
    if (
      prev.length === next.length
      && prev.every((item, index) => {
        const candidate = next[index];
        return item === candidate || (
          item.id === candidate.id
          && item.kind === candidate.kind
          && item.text === candidate.text
          && item.toolStatus === candidate.toolStatus
          && item.images === candidate.images
          && item.toolData === candidate.toolData
          && item.time === candidate.time
        );
      })
    ) {
      return prev;
    }
    prevVisibleItemsRef.current = next;
    return next;
  }, [thread, rawItems, structuredMode]);
  const [readOnce, setLoaded] = useThreadState(thread, () => structuredMode && (Boolean(lazyStart) || structuredState?.status !== 'starting'));
  const loaded = readOnce && !journalPending;
  const [error, setError] = useThreadState<string | null>(thread, null);
  const [resumingTurn, setResumingTurn] = useThreadState(thread, false);
  const [dismissedStoppedAt, setDismissedStoppedAt] = useThreadState<number | null>(thread, null);
  const reconnectChat = () => {
    setError(null);
    void reconnectStructuredSession(sessionId).then((ok) => {
      if (ok) return;
      const detail = structuredAgent ? getStructuredChat(structuredAgent, sessionId)?.error : null;
      setError(detail ?? `Couldn't reconnect ${agentLabel}. The conversation so far is kept above.`);
    });
  };
  const resumeChatTurn = async () => {
    if (resumingTurn) return;
    setResumingTurn(true);
    setError(null);
    try {
      const ok = await resumeStoppedTurn(sessionId);
      if (!ok) {
        const detail = structuredAgent ? getStructuredChat(structuredAgent, sessionId)?.error : null;
        setError(detail ?? `Couldn't resume ${agentLabel}.`);
      }
    } finally {
      setResumingTurn(false);
    }
  };

  const [transcriptBusy, setTranscriptBusy] = useThreadState<boolean | null>(thread, null);
  const [truncated, setTruncated] = useThreadState(thread, false);
  const [pending, setPending] = useThreadState<PendingSend[]>(thread, []);
  const [draft, setDraft] = useThreadState(thread, '');
  const [historyAt, setHistoryAt] = useThreadState<number | null>(thread, null);
  // The unsent message (and its attachments) stays with its chat across a
  // reload or a restart, as Orca keeps it across a reconnect.
  const draftShownRef = useThreadRef<{ sessionId: number; owner: DraftOwner } | null>(thread, null);
  useLayoutEffect(() => {
    const shown = draftShownRef.current;
    if (shown?.owner === draftOwner) return;
    draftShownRef.current = { sessionId, owner: draftOwner };
    if (shown) {
      const typed = { text: draft, attachments };
      if (shown.sessionId === sessionId && typeof shown.owner === 'number') {
        // The same chat, which now has its record: what is typed moves to it.
        clearChatDraft(shown.owner);
        if (normalizeDraft(typed)) return;
      } else {
        // Another chat in this pane: each keeps its own unsent message.
        writeChatDraft(shown.owner, typed);
        setDraft('');
        setAttachments([]);
      }
    }
    const saved = readChatDraft(draftOwner);
    if (!saved) return;
    if (saved.text) setDraft(saved.text);
    if (!saved.attachments.length) return;
    const restored = saved.attachments.map((attachment) => ({
      id: ++attachmentIdRef.current,
      ...attachment,
      preview: null as string | null,
    }));
    setAttachments(restored);
    for (const attachment of restored) {
      if (attachment.reference || !IMAGE_EXTENSIONS.test(attachment.path)) continue;
      void invoke<string>('chat_image_preview', { path: attachment.path })
        .then((preview) => setAttachments((list) => list.map((a) => (a.id === attachment.id ? { ...a, preview } : a))))
        .catch(() => undefined);
    }
  }, [thread, draftOwner, sessionId]);

  const appearance = useStore(chatAppearance);
  const spellcheck = useStore(chatComposerSpellcheck);
  const [sending, setSending] = useThreadState(thread, false);
  // A structured send the app was still making when it closed, if it never arrived.
  const [uncertainSend, setUncertainSend] = useThreadState<string | null>(thread, null);
  const [showKeys, setShowKeys] = useThreadState(thread, false);
  const [attachments, setAttachments] = useThreadState<Attachment[]>(thread, []);
  const [viewer, setViewer] = useThreadState<{ images: ViewerImage[]; index: number } | null>(thread, null);
  // A question or approval the CLI is waiting on, read from its screen.
  const [screenPrompt, setScreenPrompt] = useThreadState<ScreenPrompt | null>(thread, null);
  const [answering, setAnswering] = useThreadState<number | null>(thread, null);
  const promptKeyRef = useThreadRef<string | null>(thread, null);
  const attachmentIdRef = useThreadRef(thread, 0);
  const unsavedDraftRef = useThreadRef<(() => void) | null>(thread, null);
  // Save the draft (and its attachment paths) with its chat, debounced.
  useEffect(() => {
    const save = () => {
      unsavedDraftRef.current = null;
      writeChatDraft(draftOwner, {
        text: draft,
        attachments: attachments.map(({ path, name, reference }) => ({ path, name, reference })),
      });
    };
    unsavedDraftRef.current = save;
    const timer = setTimeout(save, 300);
    return () => clearTimeout(timer);
  }, [thread, draft, attachments, draftOwner]);
  // Leaving the chat does not wait for the debounce: the last words go with it.
  useEffect(() => () => unsavedDraftRef.current?.(), [thread, unsavedDraftRef]);
  const picks = useSessionPicks(sessionId);
  const [relaunching, setRelaunching] = useThreadState(thread, false);
  const relaunchingRef = useThreadRef(thread, false);
  const pendingAgentPickRef = useThreadRef<{
    agent: StructuredChatAgent;
    model: string | null;
    effort: string | null;
  } | null>(thread, null);
  // Why a model/effort/permission change didn't apply, shown at the pill (Orca's
  // apply-error text) rather than as the conversation's error banner.
  const [settingError, setSettingError] = useThreadState<string | null>(thread, null);
  useEffect(() => {
    if (!settingError) return undefined;
    const timer = setTimeout(() => setSettingError(null), 8000);
    return () => clearTimeout(timer);
  }, [thread, settingError]);
  // Dictation is app-wide; this composer shows it when the words are headed here.
  const dictation = useComposerDictation(textareaRefEarly);
  const dictating = dictation !== 'idle';
  const root = cwd ?? getSessionRoot(sessionId) ?? recordForPane(sessionId)?.cwd ?? null;
  // What the transcript says the session runs on, and what was picked here
  // since (shown until a later turn records it).
  const [reported, setReported] = useThreadState<{
    model: string | null; effort: string | null; used: number | null; window: number | null; permission: ChatPermissionMode | null;
  }>(thread, { model: null, effort: null, used: null, window: null, permission: null });
  const [models, setModels] = useThreadState<AgentProviderModel[]>(thread, () => (
    structuredMode ? structuredModels(structuredAgent, structuredState) : peekLiveAgentProviderModels(agentPreset) ?? []
  ));
  const modelsRef = useThreadRef(thread, models);
  modelsRef.current = models;
  // Settings > Chat
  const queueFollowUps = useStore(chatQueueFollowUps);
  const suggestionsEnabled = useStore(chatFollowUpSuggestions);
  const [dismissedSuggestion, setDismissedSuggestion] = useThreadState<string | null>(thread, null);
  const markNew = useStore(chatMarkNewMessages);
  const showTimestamps = useStore(chatShowTimestamps);
  const linkPreviews = useStore(chatLinkPreviews);
  const turnDiffs = useStore(chatTurnDiffs);
  const toolCallsVisibility = useStore(chatToolCallsVisibility);
  const pullRequests = useStore(chatPullRequests);
  const ciLines = useStore(chatCiLines);
  const autoContinue = useStore(chatUsageAutoContinue);
  const suggestedPrompts = useStore(chatSuggestedPrompts);
  const queue = useQueue(sessionId);
  const [findOpen, setFindOpen] = useThreadState(thread, false);
  // The text a search result was opened with.
  const [findSeed, setFindSeed] = useThreadState(thread, { query: '', id: 0 });
  const [contextMenu, setContextMenu] = useThreadState<(ChatMenuPoint & { copyText: string; copyLabel: string; filePath?: string }) | null>(thread, null);
  const [composerMenu, setComposerMenu] = useThreadState<ComposerContextPoint | null>(thread, null);
  const [unread, setUnread] = useThreadState(thread, 0);
  // The first block that arrived while the reader was away ("New" line).
  const [newMarker, setNewMarker] = useThreadState<string | null>(thread, null);
  const [boundSession, setBoundSession] = useThreadState<string | null>(thread, null);
  const dockRef = useFloatingComposer(thread);
  const [scrollEl, setScrollEl] = useThreadState<HTMLDivElement | null>(thread, null);
  const [threadEl, setThreadEl] = useThreadState<HTMLDivElement | null>(thread, null);
  // Composer `/` and `@` menus.
  const [caret, setCaret] = useThreadState(thread, 0);
  const [menuIndex, setMenuIndex] = useThreadState(thread, 0);
  const [menuDismissed, setMenuDismissed] = useThreadState<string | null>(thread, null);
  const [fileMatches, setFileMatches] = useThreadState<string[]>(thread, []);
  // A command just run in the chat; if nothing lands in the conversation for a
  // few seconds, its answer is on the terminal's screen and the chat says so.
  const [commandWatch, setCommandWatch] = useThreadState<{ command: string; seen: number; at: number } | null>(thread, null);
  const [commandInTerminal, setCommandInTerminal] = useThreadState<string | null>(thread, null);
  // Commands sent from here, shown as rows until the transcript records them
  // (most TUIs never write a command to their transcript, so most stay).
  const { sent: sentCommands, live: liveScreen } = useChatState(sessionId);
  const setSentCommands = (fn: (list: SentCommand[]) => SentCommand[]) => updateSentCommands(sessionId, fn);
  // Codex's footer names the live model and effort; the transcript only does once a turn runs.
  const [screenModel, setScreenModel] = useThreadState<{ model: string; effort: string | null } | null>(thread, null);
  const itemsRef = useThreadRef<TerminalChatItem[]>(thread, []);
  // Settings > Chat > Link previews: the link the pointer rests on.
  const [hoverLink, setHoverLink] = useThreadState<{ url: string; rect: DOMRect } | null>(thread, null);
  const hoverTimerRef = useThreadRef<ReturnType<typeof setTimeout> | null>(thread, null);

  const boundRef = useThreadRef<string | null>(thread, null);
  const revisionRef = useThreadRef<string | null>(thread, null);
  const scrollerRef = useThreadRef<ChatScrollerHandle | null>(thread, null);
  // The reader has scrolled up: there is conversation below what is on screen.
  const awayRef = useThreadRef(thread, false);
  const onAway = useCallback((away: boolean) => {
    awayRef.current = away;
    if (!away) setUnread(0);
  }, [thread]);
  // Turns the reader opened or closed by hand, and when each turn seen live ended.
  const [turnOpen, setTurnOpen] = useThreadState<Record<string, boolean>>(thread, {});
  const [turnEnds, setTurnEnds] = useThreadState<Record<string, number>>(thread, {});
  // Landed message id -> the send it came from.
  const landedSendsRef = useThreadRef(thread, new Map<string, number>());
  // Sends that move to the top of the view. Emptied before steps open: the rows
  // they add push an old send down, which the scroller takes for a new one.
  const anchoredSendsRef = useThreadRef(thread, new Set<number>());
  // Find opens every turn's steps.
  const openFind = useCallback(() => { anchoredSendsRef.current.clear(); setFindOpen(true); }, [thread]);
  const textareaRef = textareaRefEarly;
  const pendingIdRef = useThreadRef(thread, 0);
  // The started-at time is fixed for this agent run; read it once per mount.
  const sinceMs = useMemo(() => getSessionAgentStartedAt(sessionId) ?? Date.now(), [thread, sessionId, agentPreset]);

  // Structured providers already own the conversation state. Feed that state
  // into the same item/reporting slots used by the terminal-backed view so the
  // rest of this component remains one UI, including its rich rows, settings,
  // slash menu and composer behavior.
  useLayoutEffect(() => {
    if (!structuredMode) return;
    const liveItems = structuredState?.items ?? [];
    // Between the old agent closing and the new one opening the messages are
    // briefly gone. Keep showing them, so the thread does not jump.
    setItems((shown) => {
      const total = structuredHistory.length + liveItems.length;
      if (relaunchingRef.current && total < shown.length) return shown;
      if (shown.length === total) {
        let same = true;
        for (let i = 0; i < structuredHistory.length; i += 1) {
          if (shown[i] !== structuredHistory[i]) { same = false; break; }
        }
        if (same) {
          for (let i = 0; i < liveItems.length; i += 1) {
            if (shown[structuredHistory.length + i] !== liveItems[i]) { same = false; break; }
          }
        }
        if (same) return shown;
      }
      return [...structuredHistory, ...liveItems];
    });
    setLoaded((was) => (was && relaunchingRef.current) || lazyStart || structuredState?.status !== 'starting');
    setTranscriptBusy(structuredState?.status === 'working');
    setError(structuredState?.error ?? null);
    if (structuredState?.threadId) {
      boundRef.current = structuredState.threadId;
      setBoundSession(structuredState.threadId);
    }
    const permission: ChatPermissionMode | null = structuredState?.access === 'ask'
      ? 'ask'
      : structuredState?.access === 'auto'
        ? 'auto'
        : structuredState?.access === 'full-access'
          ? 'full-access'
          : null;
    const nextModel = structuredState?.model ?? null;
    const nextEffort = structuredState?.effort ?? null;
    const nextUsed = structuredState?.contextUsed ?? null;
    const nextWindow = structuredState?.contextWindow ?? null;
    setReported((prev) => (
      prev.model === nextModel
      && prev.effort === nextEffort
      && prev.used === nextUsed
      && prev.window === nextWindow
      && prev.permission === permission
        ? prev
        : { model: nextModel, effort: nextEffort, used: nextUsed, window: nextWindow, permission }
    ));
  }, [thread, structuredMode, structuredHistory, structuredState, relaunching]);

  // Poll the transcript. The backend answers "unchanged" cheaply from file size
  // and mtime, so a steady poll costs a stat, not a parse.
  useEffect(() => {
    if (!agent || structuredMode) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const cwd = getSessionRoot(sessionId);
      if (!cwd) {
        setError('This terminal has no working folder, so its conversation cannot be found.');
        setLoaded(true);
      } else {
        try {
          // Bounded: a call that never settles must not stop the polling for good.
          const result = await Promise.race([
            readTerminalTranscript({
              sessionId,
              agent,
              cwd,
              sinceMs,
              boundSessionId: boundRef.current,
              knownRevision: revisionRef.current,
            }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Reading the conversation timed out.')), READ_TIMEOUT_MS)),
          ]);
          if (cancelled) return;
          setError(null);
          if (result.sessionId !== boundRef.current) {
            boundRef.current = result.sessionId;
            bindTranscript(sessionId, result.sessionId);
            setBoundSession(result.sessionId);
          }
          revisionRef.current = result.revision;
          if (!result.unchanged) {
            setItems(result.messages);
            setTranscriptBusy(result.busy);
            setTruncated(result.truncated);
            setReported({
              model: result.model,
              effort: result.effort,
              used: result.contextUsed,
              window: result.contextWindow,
              permission: isChatPermission(result.permission) ? result.permission : null,
            });
          }
        } catch (err) {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : String(err));
        }
        setLoaded(true);
      }
      // The footer is the live session; Codex and OpenCode both draw one.
      const footer = agent === 'codex'
        ? codexFooterModel(readTerminalScreen(sessionId, { maxLines: 12 }))
        : agent === 'opencode'
          ? (() => {
            const shown = opencodeFooterModel(readTerminalScreen(sessionId, { maxLines: 12 }) ?? '');
            const id = shown ? opencodeModelFromFooter(shown, modelsRef.current.map((m) => m.id)) : null;
            return id ? { model: id, effort: null } : null;
          })()
          : null;
      if (footer) {
        setScreenModel((prev) => (prev && prev.model === footer.model && prev.effort === footer.effort ? prev : footer));
      }
      setPending((list) => (list.some((p) => Date.now() - p.at > PENDING_EXPIRY_MS)
        ? list.filter((p) => Date.now() - p.at <= PENDING_EXPIRY_MS)
        : list));
      if (!cancelled) timer = setTimeout(tick, document.hidden ? POLL_HIDDEN_MS : POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [thread, agent, sessionId, sinceMs, structuredMode]);

  // The CLI's own model list (the spawn picker's catalogue), for the model menu.
  useEffect(() => {
    let cancelled = false;
    if (structuredMode) {
      setModels(structuredModels(structuredAgent, structuredState));
      return () => { cancelled = true; };
    }
    // A pane can switch CLIs under the same view; never offer the last CLI's
    // models (picking a Claude model in OpenCode then drove Claude's list).
    setModels(peekLiveAgentProviderModels(agentPreset) ?? []);
    loadLiveAgentProviderModels(agentPreset)
      .then((list) => { if (!cancelled && list.length) setModels(list); })
      .catch(() => {});
    // Then what the CLI offers now, replacing a list saved from an earlier run.
    freshLiveAgentProviderModels(agentPreset)
      .then((list) => { if (!cancelled && list.length) setModels(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [thread, agentPreset, structuredMode, structuredAgent, structuredState?.models, structuredState?.status]);

  // What the session runs on now: Codex's footer when it shows one (it is
  // the live session, set by a launch `-m` or a /model pick), else the transcript.
  const liveModel = structuredMode ? structuredState?.model ?? reported.model : screenModel?.model ?? reported.model;
  const liveEffort = structuredMode
    ? structuredState?.effort ?? reported.effort
    : screenModel ? screenModel.effort ?? reported.effort : reported.effort;

  // A pick stays shown until the CLI reports that value.
  useEffect(() => {
    const confirmed: ('model' | 'effort' | 'permission')[] = [];
    if (picks.model && liveModel && sameModel(liveModel, picks.model)) confirmed.push('model');
    if (picks.effort && liveEffort === picks.effort) confirmed.push('effort');
    if (picks.permission && reported.permission === picks.permission) confirmed.push('permission');
    if (confirmed.length) clearSessionPicks(sessionId, confirmed);
  }, [thread, liveModel, liveEffort, reported.permission, picks.model, picks.effort, picks.permission, sessionId]);

  const lastPromptCheckProducedRef = useThreadRef<number>(thread, -1);

  // Watch the terminal for a question or approval prompt while the chat is open.
  useEffect(() => {
    if (structuredMode || !isRunning) {
      setScreenPrompt(null);
      lastPromptCheckProducedRef.current = -1;
      return undefined;
    }
    lastPromptCheckProducedRef.current = -1;
    const check = (force = false) => {
      if (!force && typeof document !== 'undefined' && document.hidden) return;
      const produced = getSessionOutputProduced(sessionId);
      if (!force && produced === lastPromptCheckProducedRef.current) return;
      lastPromptCheckProducedRef.current = produced;
      const prompt = readScreenPrompt(sessionId);
      const key = prompt ? promptKey(prompt) : null;
      if (key !== promptKeyRef.current) {
        promptKeyRef.current = key;
        setScreenPrompt(prompt);
        setAnswering(null);
      }
    };
    check(true);
    const timer = setInterval(() => check(false), 450);
    return () => clearInterval(timer);
  }, [thread, sessionId, isRunning, structuredMode]);

  async function answerPrompt(index: number, text?: string) {
    if (answering !== null) return;
    setAnswering(index);
    const problem = await answerScreenPrompt(sessionId, index, text);
    revisionRef.current = null;
    lastPromptCheckProducedRef.current = -1;
    if (problem) {
      setError(problem);
      setAnswering(null);
    }
    // Success: the prompt leaves the screen and the watcher clears the card.
    setTimeout(() => setAnswering((current) => (current === index ? null : current)), 4000);
  }

  // The pane closed or the agent changed: release the transcript binding.
  useEffect(() => () => {
    if (!structuredMode) bindTranscript(sessionId, null);
  }, [thread, sessionId, structuredMode]);

  // Entering chat moves focus off the (now hidden) terminal onto the composer,
  // so typing never lands in the TUI behind it.
  useEffect(() => {
    textareaRef.current?.focus();
  }, [thread]);

  const userKeys = useMemo(() => items.filter((i) => i.kind === 'user').map((i) => sendMatchKey(i.text)), [thread, items]);

  // A pending send disappears once its own row lands in the transcript. What is
  // drawn is worked out during render, so the two are never on screen together.
  const visiblePending = unlandedSends(pending, userKeys, structuredMode);
  claimLandedSends(landedSendsRef.current, pending, visiblePending,
    items.filter((i) => i.kind === 'user').map((i, index) => ({ id: i.id, key: userKeys[index] })));
  useEffect(() => {
    if (pending.length && visiblePending.length !== pending.length) setPending(visiblePending);
  }, [thread, userKeys, pending.length]);

  const asking = structuredMode ? structuredState?.approvals.find((approval) => approval.questions?.length) : undefined;
  const [dismissedTextAskKeys, setDismissedTextAskKeys] = useThreadState<string[]>(thread, []);
  const [inlineAnswers, setInlineAnswers] = useThreadState<Record<string, string>>(thread, {});
  const textAsk = useMemo(() => {
    if (!isRunning || sending || pending.length > 0) return null;
    if (structuredMode ? structuredState?.status !== 'ready' : transcriptBusy === true) return null;
    if (asking || (structuredState?.approvals.length ?? 0) > 0) return null;
    const detected = trailingAssistantTextAsk(items);
    if (!detected || dismissedTextAskKeys.includes(detected.key)) return null;
    return detected;
  }, [thread, isRunning, transcriptBusy, structuredMode, structuredState?.status, structuredState?.approvals.length, sending, pending.length, asking, items, dismissedTextAskKeys]);

  // Answered cards sit where they were answered.
  const receipts = useApprovalReceipts(sessionId);
  const [forking, setForking] = useThreadState(thread, false);
  const records = useStore(structuredSessions);
  const source = structuredMode && !arenaLabel ? structuredRecord ?? (savedThreadId ? records[savedThreadId] : null) : null;
  // Opened from a search result: find the same text here.
  const findRequest = useStore(chatFindRequest);
  const compactEntry = useStore(backgroundCompactByPane)[sessionId] ?? null;
  useEffect(() => {
    if (!structuredMode || !structuredAgent || !structuredState) return;
    maybeAutoBackgroundCompact(structuredAgent, sessionId, structuredState);
  }, [structuredMode, structuredAgent, sessionId, structuredState?.status, structuredState?.contextUsed, structuredState?.contextWindow]);
  const sourceId = source?.id;
  useEffect(() => {
    if (!findRequest || findRequest.recordId !== sourceId) return;
    chatFindRequest.set(null);
    setFindSeed((seed) => ({ query: findRequest.query, id: seed.id + 1 }));
    openFind();
  }, [thread, findRequest, sourceId, openFind]);
  // Every chat a message here can refer to, and the ones from this place, which the menus list.
  const reachable = useMemo(() => source ? Object.values(records).filter(row => canReference(source, row))
    .sort((a, b) => b.updatedAt - a.updatedAt) : [], [thread, records, source]);
  const threads = useMemo(() => source ? reachable.filter(row => samePlace(source, row)) : [], [thread, reachable, source]);
  const allBots = useStore(bots);
  const availableBots = useMemo(() => (arenaLabel ? [] : visibleBots(allBots)), [thread, allBots, arenaLabel]);
  const projectMap = useStore(projects);
  const chatProject = projectMap.get(structuredRecord?.projectId ?? '');
  const chatRepoPath = worktree?.path
    ?? (structuredRecord?.listChat && !samePath(root, chatProject?.root_path) ? root : null);
  const spawnReceipts = useMemo(() => structuredMode && structuredRecord ? subagentSpawnReceipts(structuredRecord) : [], [thread, structuredMode, structuredRecord]);
  const anchorKey = structuredMode
    ? [...receipts.map((r) => r.afterItemId ?? ''), ...spawnReceipts.map((r) => r.messageId ?? '')].join('\n')
    : '';

  const displayItems = useMemo(() => withoutPanelPrompt(items, textAsk, asking?.questions),
    [thread, items, textAsk, asking?.questions]);

  // Sent commands sit where they were sent, between the transcript's rows.
  const blocks = useMemo(() => {
    const anchors = new Set(anchorKey.split('\n'));
    if (!sentCommands.length) return toBlocks(displayItems, anchors);
    const merged = [...displayItems];
    // A command typed in the terminal is placed by time: after the last
    // transcript row written before it.
    const positioned = sentCommands.map((c) => {
      if (c.at >= 0) return c;
      let at = 0;
      displayItems.forEach((item, index) => {
        const t = item.time ? Date.parse(item.time) : NaN;
        if (Number.isNaN(t) || t <= c.sentAt) at = index + 1;
      });
      return { ...c, at };
    });
    positioned.sort((a, b) => b.at - a.at || b.id - a.id).forEach((c) => {
      const rows: TerminalChatItem[] = [{ id: `sent-command-${c.id}`, kind: 'command', text: c.text }];
      if (c.output) rows.push({ id: `sent-command-${c.id}-output`, kind: 'command-output', text: c.output });
      merged.splice(Math.min(c.at, merged.length), 0, ...rows);
    });
    return toBlocks(merged, anchors);
  }, [thread, displayItems, sentCommands, anchorKey]);
  itemsRef.current = items;

  // A sent command's row gives way once the transcript records the same command.
  useEffect(() => {
    if (!sentCommands.length) return;
    setSentCommands((list) => {
      const next = list.filter((c) => items.filter((i) => i.kind === 'command' && i.text.trim() === c.text).length <= c.seen);
      return next.length === list.length ? list : next;
    });
  }, [thread, items, sentCommands.length]);

  useEffect(() => {
    if (!commandWatch) return undefined;
    if (items.length > commandWatch.seen) {
      setCommandWatch(null);
      setCommandInTerminal(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      setCommandInTerminal(commandWatch.command);
      setCommandWatch(null);
    }, Math.max(0, 5000 - (Date.now() - commandWatch.at)));
    return () => clearTimeout(timer);
  }, [thread, commandWatch, items.length]);
  // Busy comes from the conversation itself (a turn started and has not ended)
  // and from sends not yet in it, never from terminal output: TUIs repaint on
  // focus, resize and clicks, and the pane's output-based `isExecuting` blinked
  // "Working" on with every one of them. Orca reads the same turn records.
  const busy = isRunning && (structuredMode ? structuredState?.status === 'working' : transcriptBusy === true || pending.length > 0);
  // The agent's suggested next message, offered once its turn has finished.
  const lastResponse = [...rawItems].reverse().find((item) => item.kind === 'assistant' || item.kind === 'user');
  const followUp = suggestionsEnabled && structuredState?.status === 'ready' && !pending.length && !attachments.length
    && lastResponse?.kind === 'assistant' && dismissedSuggestion !== lastResponse.id ? turnFollowUp(rawItems) : '';
  // Up/Down in an empty draft walks back through the prompts this chat sent.
  const prompts = useMemo(() => items.filter((item) => item.kind === 'user').map((item) => item.text).filter(Boolean), [thread, items]);
  // A turn that finishes while the window is hidden leaves a dot on the chat
  // tab; focusing the composer clears it.
  const wasBusyRef = useThreadRef(thread, false);
  useEffect(() => {
    const was = wasBusyRef.current;
    wasBusyRef.current = busy;
    if (structuredMode && was && !busy && typeof document !== 'undefined' && document.hidden) {
      markStructuredChatUnread(sessionId);
    }
  }, [thread, busy, structuredMode, sessionId]);

  function jumpToLatest() {
    scrollerRef.current?.toEnd();
    setUnread(0);
  }

  /** Bring the newest row back into view if the reader had scrolled away from it. */
  function followLatest() {
    if (awayRef.current) scrollerRef.current?.toEnd();
  }

  // Blocks that arrive while the reader is scrolled up or the window is hidden
  // count as unread, and the first of them gets the "New" line above it.
  const seenBlocksRef = useThreadRef<number | null>(thread, null);
  useEffect(() => {
    const seen = seenBlocksRef.current;
    seenBlocksRef.current = blocks.length;
    if (seen == null || blocks.length <= seen) return;
    const away = awayRef.current || document.hidden;
    if (!away) return;
    const fresh = blocks.slice(seen).filter((b) => b.type !== 'user');
    if (!fresh.length) return;
    setUnread((n) => n + fresh.length);
    if (markNew) setNewMarker((current) => current ?? blockKey(fresh[0]));
  }, [thread, blocks, markNew]);

  /** Answer a structured approval, optionally with one of the agent's own options. */
  function answerStructuredCard(
    approval: { requestId: string | number },
    decision: 'accept' | 'acceptForSession' | 'decline',
    optionId?: string,
    optionLabel?: string,
  ) {
    // The label is what the answered receipt reads, not the agent's option id.
    void answerStructuredApproval(sessionId, approval.requestId, decision, optionId, optionId ? optionLabel : undefined);
  }

  function dismissTextAsk(key: string) {
    setDismissedTextAskKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  }

  function submitAnswers(approval: NonNullable<typeof asking>, answers: AskAnswer[]) {
    const summary = (approval.questions ?? []).map((q, i) => answerDisplayLabels(q, answers[i]).join(', ')).join(' · ');
    void answerStructuredApproval(sessionId, approval.requestId, 'accept', undefined, summary, answers);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function submitTextAskAnswers(detected: NonNullable<typeof textAsk>, answers: AskAnswer[]) {
    dismissTextAsk(detected.key);
    const reply = formatTextAskReply(detected.questions, answers);
    const summary = detected.questions.map((q, i) => answerDisplayLabels(q, answers[i]).join(', ')).filter(Boolean).join(' · ');
    if (summary) setInlineAnswers((prev) => ({ ...prev, [detected.id]: summary }));
    const attachedImages = answers.flatMap((answer) => (answer.attachments ?? [])
      .filter((file) => file.isImage)
      .map((file) => ({ path: file.path, name: file.name, preview: file.preview ?? null })));
    if (reply || attachedImages.length) void deliver(reply, attachedImages);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  // A numbered question card is answerable from the keyboard: 1…9 picks that
  // option, unless the user is typing in a field.
  useEffect(() => {
    if (!structuredMode) return undefined;
    const el = viewRef.current;
    if (!el) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const card = structuredState?.approvals.find((approval) => !approval.questions);
      if (!card) return;
      const choice = approvalChoices(card)[Number(event.key) - 1];
      if (!choice) return;
      event.preventDefault();
      event.stopPropagation();
      answerStructuredCard(card, choice.decision, choice.optionId, choice.label);
    };
    el.addEventListener('keydown', onKey, true);
    return () => el.removeEventListener('keydown', onKey, true);
  }, [thread, structuredMode, structuredState?.approvals]);

  /** Put text and images into the CLI's prompt and press Enter. */
  async function deliver(text: string, files: (QueuedMessage['images'][number] & { revoke?: string })[], shownKeys = userKeys) {
    const images = files.filter((file) => !file.reference);
    const references = files.filter((file) => file.reference).map((file) => file.path);
    if (references.length) text = [text, quotedPaths(references)].filter(Boolean).join('\n\n');
    const displayText = structuredMode ? stripSideChatContext(text) : text;
    const key = sendMatchKey(displayText);
    const seenBefore = shownKeys.filter((k) => k === key || k.startsWith(key.slice(0, 60))).length;
    const id = ++pendingIdRef.current;
    // Settings > Chat > "Scroll to latest when sending"; off keeps the reader's place.
    // On, the message moves to the top and its reply grows into the space below.
    const toLatest = get(chatScrollToLatestOnSend);
    const anchor = toLatest && itemsRef.current.length > 0;
    if (anchor) anchoredSendsRef.current.add(id);
    else if (toLatest) followLatest();
    setPending((list) => [...list, { id, text: displayText, key, seenBefore, usersBefore: shownKeys.length, at: Date.now(), images: images.map((a) => a.preview).filter((u): u is string => Boolean(u)) }]);
    setNewMarker(null);
    setSending(true);
    try {
      if (structuredMode && structuredAgent) {
        autoNameStructuredPane(sessionId, text);
        rememberInflightSend(draftOwner, text);
        try {
          if (lazyStart && onLazySend) {
            await onLazySend(text, images.map((image) => image.path));
          } else {
            await sendStructuredChat(structuredAgent, sessionId, text, images.map((image) => image.path));
          }
          rememberStructuredSources(sessionId, files.map((file) => file.path).filter((path) => !path.startsWith('data:')));
        } finally {
          forgetInflightSend(draftOwner);
        }
        for (const image of images) if (image.revoke) URL.revokeObjectURL(image.revoke);
        return;
      }
      // Images first, each pasted as a path the way a terminal drop delivers
      // it, so the CLI attaches it ("[Image #1]") to the prompt that follows.
      for (const image of images) await pasteIntoPane(sessionId, `${terminalPath(image.path)} `);
      for (const image of images) if (image.revoke) URL.revokeObjectURL(image.revoke);
      const ok = await serialPaneWrite(sessionId, async () => {
        if (text) return sendAgentPromptDirect(sessionId, text);
        writeToSession(sessionId, '\r');
        return true;
      });
      revisionRef.current = null;
      if (!ok) {
        // Not re-filled into the composer: the text may still have reached the
        // CLI, and a blind retry would send it twice.
        setError(`${agentLabel} did not confirm the message. Check the terminal view before sending it again.`);
        setPending((list) => list.filter((p) => p.id !== id));
      }
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  }

  /**
   * Send an edited message in place of the original: the original and everything
   * after it leave the conversation, then the new text goes out with its images.
   */
  async function reviseMessage(item: TerminalChatItem, text: string): Promise<boolean> {
    if (!isRunning || busy || sending || relaunchingRef.current) return false;
    const images = item.images ?? [];
    if (!images.length && /\[\d+ image attachments?\]\s*$/.test(text)) {
      throw new Error('The image on this message is no longer saved. Delete the "[image attachment]" line to send the text alone, or attach the image to a new message.');
    }
    const kept = items.slice(0, items.findIndex((entry) => entry.id === item.id));
    // Keeps the thread on screen while the agent restarts.
    relaunchingRef.current = true;
    setRelaunching(true);
    try {
      let ok = false;
      try {
        const pane = lazyStart ? await onEnsureStarted?.() : sessionId;
        ok = pane != null && await rewindStructuredSession(pane, { turnId: item.id });
      } finally {
        relaunchingRef.current = false;
        setRelaunching(false);
      }
      if (!ok) throw new Error('Could not go back to this message. Nothing was sent.');
      // In the same render as the pending row, so the old message is swapped for it.
      setItems(kept);
      await deliver(text, images.map((url) => ({ path: url, preview: url })),
        kept.filter((entry) => entry.kind === 'user').map((entry) => sendMatchKey(entry.text)));
      return true;
    } finally {
      applyQueuedPick();
    }
  }

  /**
   * A slash command goes in as keystrokes (a paste would land as prompt text)
   * and the chat always stays open: the command shows as a row in the
   * conversation, and whatever the CLI writes back shows under it. A command
   * that opens a TUI screen (a picker, a dialog) never yanks the pane to its
   * terminal; the chat says where the screen is, with a button to open it.
   */
  async function runSlashCommand(command: string) {
    if (!agent) return;
    setSending(true);
    try {
      const text = command.trim();
      if (structuredMode && structuredAgent) {
        // Commands that map to a session operation (model, clear, rename,
        // resume…) run in Spacron against the provider; the rest go to the
        // agent through its native prompt channel. No terminal keystrokes.
        const lastUserMessage = [...itemsRef.current].reverse().find((i) => i.kind === 'user')?.text ?? null;
        const sourceRecordId = recordForPane(sessionId)?.id;
        const sourceItemId = itemsRef.current[itemsRef.current.length - 1]?.id ?? null;
        const result = await runStructuredCommand(structuredAgent, sessionId, text, {
          lastUserMessage,
          agentCommands: (structuredState?.availableCommands ?? (root && agent ? get(agentCommands)[agentCommandsKey(agent, root)] ?? [] : [])).map((c) => c.name),
          lazyStart,
          pendingModel,
          pendingEffort,
          pendingAccess,
          onPickAccess,
          ensureStarted: onEnsureStarted,
          onSwitchAgent,
        });
        if (!result.handled) {
          autoNameStructuredPane(sessionId, text);
          if (lazyStart && onLazySend) {
            await onLazySend(text, []);
          } else {
            await sendStructuredChat(structuredAgent, sessionId, text);
          }
          return;
        }
        if (result.action === 'continue-in-terminal') onOpenTerminal?.();
        if (result.action === 'handoff') requestHandoffPicker(sessionId);
        if (result.defer === 'compact') {
          void startBackgroundCompact(structuredAgent, sessionId);
        }
        const output = result.error ?? result.output;
        if (output && result.spawnedSubagent && sourceRecordId) {
          followLatest();
          recordSubagentSpawnCommand(sourceRecordId, result.spawnedSubagent, sourceItemId, { text, output });
          return;
        }
        if (output) {
          const id = nextCommandId();
          followLatest();
          setSentCommands((list) => [...list, { id, text: result.displayText ?? text, seen: Number.MAX_SAFE_INTEGER, at: itemsRef.current.length, sentAt: Date.now(), output }]);
        }
        return;
      }
      const name = text.split(/\s+/)[0];
      const seen = itemsRef.current.filter((i) => i.kind === 'command' && i.text.trim() === text).length;
      const id = nextCommandId();
      const itemsAtSend = itemsRef.current.length;
      setSentCommands((list) => [...list, { id, text, seen, at: itemsAtSend, sentAt: Date.now() }]);
      followLatest();
      setCommandWatch(null);
      setCommandInTerminal(null);
      // Most CLIs print a command's reply only on their screen; read it from
      // there so it shows in the chat for every agent, not just Claude Code.
      // Marked and typed in the pane's queue, so nothing else lands in between.
      const capture = await serialPaneWrite(sessionId, async () => {
        const mark = startCommandCapture(sessionId, text);
        await typeSlashCommand(sessionId, text, { clearInput: clearsInputWithCtrlU(agent) });
        return mark;
      });
      revisionRef.current = null;
      const screen = agent;
      // A screen that takes keys (a picker, a dialog) opens right here in the
      // chat, live, with keys and an input box, until it closes.
      if (opensInTerminal(screen, text)) {
        setLiveScreen(sessionId, { command: text, sentId: id, capture });
        return;
      }
      void capture.finish().then((output) => {
        // Claude Code writes some replies to its transcript; never show one twice.
        const fromTranscript = (screen === 'claude' || screen === 'openclaude') && itemsRef.current.length > itemsAtSend;
        if (output && !fromTranscript) {
          followLatest();
          setSentCommands((list) => list.map((c) => (c.id === id ? { ...c, output } : c)));
        }
        // An information screen has been read into the chat: close it, so the
        // CLI is back at its prompt for the next message.
        if (output && closesAfterReading(screen, text)) {
          writeToSession(sessionId, '\x1b');
          return;
        }
        // A screen the chat cannot drive (a picker, a dialog) stays in the
        // terminal; say so rather than switching the pane away.
        if (opensInTerminal(screen, text) || (!output && !fromTranscript)) setCommandInTerminal(name);
      });
    } finally {
      setSending(false);
    }
  }

  async function dispatchQueued(message: QueuedMessage) {
    if (message.text.startsWith('/') && !message.images.length) await runSlashCommand(message.text);
    else await deliver(message.text, message.images);
  }

  // Latest functions for timers that outlive a render.
  const deliverRef = useThreadRef(thread, deliver);
  deliverRef.current = deliver;
  const dispatchRef = useThreadRef(thread, dispatchQueued);
  dispatchRef.current = dispatchQueued;

  async function send(options: { now?: boolean } = {}) {
    let text = draft.trim();
    const images = attachments;
    // A structured side chat opens its own pane, so it neither waits for this
    // turn nor joins its queue.
    const isSide = structuredMode && !images.length && /^\/(side|btw)(\s|$)/i.test(text);
    // Settings > Chat > "Queue follow-ups": while a turn runs, the message
    // waits here. Ctrl+Enter ("send now") types it into the running turn.
    const willQueue = busy && !options.now && queueFollowUps && !isSide;
    if ((!text && !images.length) || (sending && !isSide && !willQueue) || !isRunning || relaunching) return;
    const safeText = findPastedKeys(text).length ? await secureBeforeSend(text) : text;
    if (safeText === null) return;
    text = safeText;
    if (structuredMode && threadIds(text, reachable).length) {
      try {
        if (arenaLabel) throw new Error('Thread links are unavailable in Agent Arena.');
        if (!source) throw new Error('No active thread.');
        const ids = threadIds(text, reachable);
        const terminalItems = ids.length <= 5 && !text.startsWith('/')
          ? await resolveReferencedTerminalThreads(ids, reachable)
          : new Map<string, TerminalChatItem[]>();
        text = threadPrompt(text, reachable, (id) => terminalItems.get(id) ?? recordItemsSnapshot(id));
        linkThreads(source.id, ids);
      } catch (err) {
        setError(String(err));
        return;
      }
    }
    if (availableBots.length && botIds(text, availableBots).length) {
      try {
        const hostState = get(botHostState);
        text = await botPrompt(text, availableBots, async (id) => {
          const target = availableBots.find((b) => b.id === id);
          if (!target) return [];
          const recent = runsFor(hostState, target)
            .filter((r) => r.status === 'completed')
            .slice(-6);
          return Promise.all(recent.map(async (run) => {
            const reply = run.log
              ? await fetchBotLog(target, run.id).then((log) => botChatReply(log)).catch(() => '')
              : '';
            return { message: run.message, reply };
          }));
        });
      } catch (err) {
        setError(String(err));
        return;
      }
    }
    const isCommand = Boolean(agent) && text.startsWith('/') && !images.length;
    if (willQueue) {
      enqueue(sessionId, text, images.map(({ path, preview, reference }) => ({ path, preview, reference })));
      setDraft('');
      setAttachments([]);
      if (get(chatScrollToLatestOnSend)) followLatest();
      return;
    }
    setDraft('');
    setAttachments([]);
    if (isCommand) await runSlashCommand(text);
    else await deliver(text, images);
  }

  // A structured turn that failed holds the queue (Orca pauses it too): firing
  // the next message straight into the same failure helps nobody. Resume lifts
  // the hold for that error; a different error pauses again.
  const turnError = structuredMode ? structuredState?.error ?? null : null;
  const [resumedError, setResumedError] = useThreadState<string | null>(thread, null);
  const queuePaused = Boolean(turnError) && turnError !== resumedError && queue.length > 0;

  // Send the next queued message once the turn ends and nothing waits on the user.
  useEffect(() => {
    if (queuePaused || busy || sending || !isRunning || screenPrompt || liveScreen || relaunching || !queue.length) return undefined;
    const timer = setTimeout(() => {
      const next = shiftQueue(sessionId);
      if (next) void dispatchRef.current(next);
    }, 700);
    return () => clearTimeout(timer);
  }, [thread, queuePaused, busy, sending, isRunning, screenPrompt, liveScreen, relaunching, queue.length, sessionId]);

  function sendQueuedNow(id: number) {
    const message = removeQueued(sessionId, id);
    if (message) void dispatchQueued(message);
  }

  // Settings > Chat > Usage limits: continue once the limit has reset.
  const usageLimit = useMemo(() => (isRunning && !busy ? trailingUsageLimit(items) : null), [thread, items, busy, isRunning]);
  useEffect(() => {
    if (!usageLimit || !autoContinue || !usageLimit.resetsAt || continuedLimits.has(usageLimit.id)) return undefined;
    // List and standalone chats are continued by the usage-continue service, drawn or not.
    if (ownsUsageContinue(recordForPane(sessionId))) return undefined;
    const wait = Math.max(0, usageLimit.resetsAt + 60_000 - Date.now());
    const timer = setTimeout(() => {
      continuedLimits.add(usageLimit.id);
      void deliverRef.current('Continue where you left off.', []);
    }, Math.min(wait, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [thread, usageLimit?.id, usageLimit?.resetsAt, autoContinue, sessionId]);

  function stop() {
    if (structuredMode && structuredAgent) void interruptStructuredChat(structuredAgent, sessionId);
    else writeToSession(sessionId, '\x1b');
  }

  function openTerminalView() {
    if (structuredMode) onOpenTerminal?.();
    else setTerminalChatView(sessionId, false);
  }

  const otherAgents = useMemo(
    () => getAgentRoster().filter((candidate) => candidate.command !== agentPreset),
    [thread, agentPreset],
  );

  const messagingLinks = useStore(messagingStatus).links;

  function openChatContextMenu(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('textarea, input, [contenteditable="true"]')) return;
    // Nothing to find, copy or export before the first message.
    if (newThread) return;
    event.preventDefault();
    setComposerMenu(null);
    const selectedText = window.getSelection()?.toString().trim() ?? '';
    const messageEl = target.closest('.terminal-chat-md, .terminal-chat-user-text, .tcr-tool-body, .terminal-chat-msg');
    const messageText = messageEl?.textContent?.trim() ?? '';
    const link = target.closest('a');
    const href = link?.dataset.chatFilePath ?? link?.getAttribute('href') ?? '';
    const filePath = target.closest<HTMLElement>('[data-file-path]')?.dataset.filePath
      ?? (href && !/^[a-z][a-z\d+.-]+:\/\/|^mailto:/i.test(href) ? parseChatFileLink(href)?.path : undefined);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      copyText: selectedText || messageText,
      copyLabel: selectedText ? 'Copy selection' : 'Copy text',
      filePath,
    });
  }

  async function copyChatFile(path: string) {
    setContextMenu(null);
    const resolved = resolvePath(root, path);
    try {
      const found = root
        ? await invoke<string | null>('chat_find_file', { root, path: resolved }).catch(() => null)
        : null;
      await invoke('fs_copy_file_to_clipboard', { path: found || resolved });
      showToast('File copied', 'success', 1600);
    } catch (error) {
      showToast(typeof error === 'string' ? error : 'Could not copy the file', 'error', 5000);
    }
  }

  async function handOffToAgent(target: ChatMenuAgent) {
    setContextMenu(null);
    const messages = itemsRef.current
      .filter((item) => item.kind !== 'reasoning')
      .map((item) => {
        const role = item.kind === 'user' || item.kind === 'command' ? 'user' : 'assistant';
        // Tool output is left out: the new agent can read the workspace itself.
        const text = item.kind === 'tool'
          ? `${item.toolName ? `${item.toolName}: ` : ''}${item.text}`
          : item.text;
        const images = item.images?.length ? `\n[${item.images.length} image attachment${item.images.length === 1 ? '' : 's'}]` : '';
        return { id: item.id, role, text: `${text}${images}` };
      });
    const handoff = buildChatContextHandoff(
      messages,
      agentLabel,
      target.name,
      'Continue the current task from the latest state in this workspace. Inspect the repository before changing anything.',
    );
    try {
      const nextSession = await spawnAgentPreset(target.command, root ?? undefined, { activate: true });
      if (nextSession == null) {
        showToast(`Couldn't start ${target.name}.`, 'error', 6000);
        return;
      }
      applyLaunchView(nextSession, target.command, 'chat');
      await revealAgentChat(nextSession);
      const sent = await sendAgentPromptDirect(nextSession, handoff.prompt);
      if (!sent) {
        showToast(`${target.name} opened, but the handoff prompt was not sent. Copy Context is available from this menu.`, 'error', 7000);
        return;
      }
      showToast(`Conversation handed off to ${target.name}.`, 'info', 5000);
    } catch (error) {
      showToast(error instanceof Error ? error.message : `Couldn't hand off to ${target.name}.`, 'error', 7000);
    }
  }

  async function copyChatContext() {
    setContextMenu(null);
    try {
      await copyTextToClipboard(terminalChatContextText(itemsRef.current, agentLabel, root));
      showToast('Chat context copied to clipboard.', 'info', 4000);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not copy chat context.', 'error', 6000);
    }
  }

  async function exportThisChat(format: ChatExportFormat) {
    setContextMenu(null);
    try {
      const path = await exportChat({ items: itemsRef.current, agentName: agentLabel, root, truncated }, format);
      showToast(`Chat saved to ${path}`, 'success', 9000, false, {
        label: 'Show file',
        onClick: () => void invoke('reveal_document_file', { path }).catch((error) => showToast(String(error), 'error', 6000)),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : `Could not export this chat. ${String(error)}`, 'error', 6000);
    }
  }

  function saveAsPrompt(text: string) {
    try {
      showToast(`Saved. Type /${savePrompt(text).name} in any chat to use it, or rename it in Settings → Chat.`, 'success', 6000);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not save this prompt.', 'error', 6000);
    }
  }

  function runContextCommand(command: SlashCommand) {
    setContextMenu(null);
    void revealAgentChat(sessionId).then(() => {
      if (busy && queueFollowUps) enqueue(sessionId, command.name);
      else if (!busy) void runSlashCommand(command.name);
    });
  }

  // ── Composer menus: `/` commands and skills, `$` skills (Codex), `@` files ──
  const slash = agent ? slashQuery(draft) : null;
  // Codex invokes a skill by mentioning it as `$name` anywhere in the prompt.
  const dollar = !slash && agent === 'codex' ? tokenAt(draft, caret, '$') : null;
  const mention = !slash && !dollar && (root || source) ? mentionAt(draft, caret) : null;
  const menuKey = slash != null ? `/${slash}` : dollar ? `$${dollar.start}:${dollar.query}` : mention ? `@${mention.start}:${mention.query}` : null;

  // The CLI's skills and custom commands, re-read whenever the menu opens so a
  // skill added while the chat is open shows up.
  const [skills, setSkills] = useThreadState<ChatSkillEntry[]>(thread, () => (agent && root ? peekSkills(agent, root) : []));
  const pluginRows = usePluginMenuRows();
  const ownPrompts = useStore(savedPrompts);
  const skillMenuOpen = slash != null || dollar != null;
  // The agent's own slash commands, as it publishes them. A structured chat
  // reports them from its session; otherwise the agent is asked.
  const publishedCommands = useStore(agentCommands);
  const ownCommands = structuredState?.availableCommands ?? (agent && root ? publishedCommands[agentCommandsKey(agent, root)] : undefined);
  const [askingCommands, setAskingCommands] = useThreadState(thread, false);
  useEffect(() => {
    if (!agent || !root || slash == null || structuredMode || !canProbeCommands(agent)) return undefined;
    let cancelled = false;
    setAskingCommands(true);
    void probeAgentCommands(agent, root).finally(() => { if (!cancelled) setAskingCommands(false); });
    return () => { cancelled = true; };
  }, [thread, agent, root, slash != null, structuredMode]);
  useEffect(() => {
    if (!agent || !root || (!skillMenuOpen && skills.length)) return undefined;
    let cancelled = false;
    void loadSkills(agent, root).then((list) => { if (!cancelled) setSkills(list); });
    return () => { cancelled = true; };
  }, [thread, agent, root, skillMenuOpen]);

  const commandMatches = useMemo((): ComposerSuggestion[] => {
    if (!agent) return [];
    if (dollar) {
      return rankByName(skills.filter((sk) => sk.name.startsWith('$')), dollar.query, (sk) => sk.name.slice(1))
        .map((skill) => ({ kind: 'skill' as const, skill }));
    }
    if (slash == null) return [];
    const curated = slashCommandsFor(agent);
    const liveBuiltins = skills.filter((sk) => sk.kind === 'builtin');
    // Claude's own list names every built-in it has right now; the curated
    // rows add the "opens in terminal" knowledge and fill missing prose.
    // The agent's published list wins. While it is still being asked, show
    // nothing made up; the built-in catalog is only for agents that publish none.
    const live = ownCommands ?? liveBuiltins;
    const cliRows: SlashCommand[] = live.length
      ? live.map((entry) => {
        const known = curated.find((c) => c.name === entry.name);
        return { ...known, name: entry.name, description: entry.description || known?.description || '' };
      })
      : askingCommands || structuredState?.availableCommands ? [] : curated;
    // A structured chat runs these as session operations (see
    // structured-chat/commands.ts); they replace the CLI's rows of the same
    // name, and rows that only open a TUI screen have no place without one.
    // The agent's own commands come first; Spacron's chat controls (which a
    // chat without a terminal still needs) follow, without repeating a name.
    const usable = cliRows.filter((c) => !c.opensInTerminal && (!canSwitchAgent || c.name !== '/terminal'));
    const commandRows: SlashCommand[] = structuredMode
      ? [...usable, ...STRUCTURED_COMMANDS.filter((s) => s.name !== (canSwitchAgent ? '/terminal' : '/agent') && !usable.some((c) => c.name === s.name))]
      : cliRows;
    const builtins = rankByName(commandRows, slash, (c) => c.name.slice(1))
      .map((command) => ({ kind: 'command' as const, command }));
    // A skill the agent already lists as a command appears once.
    const custom = rankByName([...skills, ...pluginRows].filter((sk) => sk.kind !== 'builtin' && !commandRows.some((c) => c.name === sk.name)), slash, (sk) => sk.name.replace(/^[/$]/, ''));
    const promptRows = skillSuggestions(rankByName(ownPrompts, slash, (prompt) => prompt.name).map((prompt) => ({
      name: `/${prompt.name}`, kind: 'prompt' as const, source: '', insert: prompt.text,
      description: prompt.text.split('\n', 1)[0].slice(0, 200),
    })));
    // A bare `/` leads with the user's own; once a name is typed, Enter still means the command.
    return [
      ...(slash ? [] : promptRows),
      ...builtins,
      ...(slash ? promptRows : []),
      ...skillSuggestions(custom),
    ];
  }, [thread, ownPrompts, slash, dollar?.query, agent, skills, pluginRows, structuredMode, ownCommands, askingCommands, structuredState?.availableCommands]);

  useEffect(() => {
    if (!mention || !root) {
      setFileMatches([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<string[]>('chat_list_files', { root, query: mention.query, limit: 1000 })
        .then((list) => { if (!cancelled) setFileMatches(list); })
        .catch(() => { if (!cancelled) setFileMatches([]); });
    }, 110);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [thread, mention?.query, mention?.start, root]);

  const suggestions: ComposerSuggestion[] = menuKey && menuKey !== menuDismissed
    ? slash != null || dollar
      ? commandMatches
      : [...threads.filter(row => (row.title || row.provider).toLowerCase().includes(mention?.query.toLowerCase() ?? ''))
          .slice(0, 5).map(row => ({ kind: 'thread' as const, id: row.id, title: row.title || 'Untitled', agent: row.provider })),
        ...availableBots.filter(b => `${b.name} ${b.instructions}`.toLowerCase().includes(mention?.query.toLowerCase() ?? ''))
          .slice(0, 5).map(b => ({ kind: 'bot' as const, id: b.id, name: b.name, about: b.instructions.trim().slice(0, 60) })),
        ...fileMatches.map((path) => ({ kind: 'file' as const, path }))]
    : [];
  useEffect(() => setMenuIndex(0), [thread, menuKey]);
  const selectedSuggestion = suggestions[Math.min(menuIndex, suggestions.length - 1)];
  const selectedName = suggestionCommand(selectedSuggestion);

  /** Replace the token being typed (from `start` to the caret) with `insert`. */
  function replaceToken(start: number, insert: string) {
    const next = draft.slice(0, start) + insert + draft.slice(caret);
    setDraft(next);
    const at = start + insert.length;
    setCaret(at);
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(at, at));
  }

  /** Look inside a folder: keep the mention open with the folder as its path. */
  function openFolder(path: string) {
    if (!mention) return;
    replaceToken(mention.start, `@${/\s/.test(path) ? '"' : ''}${path}`);
    textareaRef.current?.focus();
  }

  function pickSuggestion(item: ComposerSuggestion) {
    if (item.kind === 'command') {
      setDraft(`${item.command.name} `);
      setCaret(item.command.name.length + 1);
    } else if (item.kind === 'skill') {
      if (dollar) replaceToken(dollar.start, item.skill.insert);
      else {
        setDraft(item.skill.insert);
        setCaret(item.skill.insert.length);
      }
    } else if (mention && item.kind === 'thread') {
      const target = threads.find(row => row.id === item.id);
      if (target) replaceToken(mention.start, threadToken(target, reachable) + ' ');
    } else if (mention && item.kind === 'bot') {
      const target = availableBots.find(row => row.id === item.id);
      if (target) replaceToken(mention.start, botToken(target, availableBots) + ' ');
    } else if (mention && item.kind === 'file') {
      replaceToken(mention.start, `@${/\s/.test(item.path) ? `"${item.path}"` : item.path} `);
    }
    textareaRef.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    event.stopPropagation();
    // Shift+Up / Shift+Down steps reasoning effort up or down without touching
    // multi-line text selection or an open suggestion menu.
    if (
      event.shiftKey
      && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && !event.nativeEvent.isComposing
      && !suggestions.length
      && !draft.includes('\n')
      && efforts.length > 1
      && effortApply.kind !== 'none'
      && !optionsLocked
    ) {
      const next = stepReasoningEffort(efforts, currentEffort, event.key === 'ArrowUp' ? 1 : -1);
      if (next) {
        event.preventDefault();
        void applyOption(effortApply, next, 'effort');
        showToast(`Reasoning effort: ${next}`, 'info', 2500);
        return;
      }
    }
    if (event.key === 'ArrowRight' && !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !draft && followUp) {
      event.preventDefault();
      setDraft(followUp);
      setCaret(followUp.length);
      return;
    }
    if (suggestions.length && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        setMenuIndex((i) => (i + delta + suggestions.length) % suggestions.length);
        return;
      }
      // Right arrow at the end of a mention goes into the highlighted folder.
      if (event.key === 'ArrowRight' && selectedSuggestion?.kind === 'file' && selectedSuggestion.path.endsWith('/')
        && event.currentTarget.selectionStart === draft.length) {
        event.preventDefault();
        openFolder(selectedSuggestion.path);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && selectedName !== draft.trim())) {
        event.preventDefault();
        pickSuggestion(suggestions[Math.min(menuIndex, suggestions.length - 1)]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuDismissed(menuKey);
        return;
      }
    }
    // Up/Down in an empty draft walks back through the prompts this chat sent.
    if (event.key === 'ArrowUp' && (historyAt != null || (!draft.trim() && !attachments.length)) && prompts.length) {
      event.preventDefault();
      const next = historyAt == null ? prompts.length - 1 : Math.max(0, historyAt - 1);
      setHistoryAt(next);
      setDraft(prompts[next]);
      setCaret(prompts[next].length);
      requestAnimationFrame(() => textareaRef.current?.setSelectionRange(prompts[next].length, prompts[next].length));
      return;
    }
    if (event.key === 'ArrowDown' && historyAt != null) {
      event.preventDefault();
      const next = historyAt + 1;
      if (next >= prompts.length) {
        setHistoryAt(null);
        setDraft('');
        setCaret(0);
      } else {
        setHistoryAt(next);
        setDraft(prompts[next]);
        setCaret(prompts[next].length);
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const now = event.ctrlKey || event.metaKey;
      // Orca: Ctrl+Enter with nothing typed steers the first waiting card into the running turn.
      if (now && !draft.trim() && !attachments.length && queue.length) {
        sendQueuedNow(queue[0].id);
        return;
      }
      void send({ now });
    } else if (event.key === 'Escape' && busy && !draft) {
      event.preventDefault();
      stop();
    }
  }

  // Ctrl+F finds in the conversation, wherever focus is in the view.
  const viewRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        openFind();
      } else if (event.key === 'End' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault();
        jumpToLatest();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && ['=', '+', '-', '_', '0'].includes(event.key)) {
        // Settings > Chat > Text size, from inside the chat.
        event.preventDefault();
        event.stopPropagation();
        const current = get(chatAppearance);
        const base = current.fontSize ?? appFontSize();
        const next = event.key === '0'
          ? null
          : Math.min(CHAT_FONT_SIZE_RANGE.max, Math.max(CHAT_FONT_SIZE_RANGE.min, base + (event.key === '-' || event.key === '_' ? -1 : 1)));
        chatAppearance.set({ ...current, fontSize: next });
      }
    };
    el.addEventListener('keydown', onKey, true);
    return () => el.removeEventListener('keydown', onKey, true);
  }, [thread]);

  // ── Message actions ──────────────────────────────────────────────────────
  const forkHere = async (through?: string, target?: { agent: StructuredSessionRecord['provider']; command: string }) => {
    setForking(true);
    try {
      const parent = lazyStart ? await onEnsureStarted?.() : sessionId;
      if (parent == null || recordForPane(parent)?.id !== source?.id) throw new Error('Could not open the source thread.');
      if (!await forkToNewChat(parent, { through, target })) throw new Error('Could not fork this conversation.');
    } catch (err) {
      setError(String(err));
    } finally {
      setForking(false);
    }
  };

  async function forkConversation() {
    if (!agent || !boundRef.current) return;
    const args = forkArgs(agent, boundRef.current);
    if (!args) return;
    const id = await spawnAgentPreset(agentPreset, root ?? undefined, {
      permissionArgsOverride: `${args} ${permissionArgs(agent, permissionMode)}`.trim(),
    });
    if (id == null) setError(`Couldn't start a forked ${agentLabel}.`);
    else {
      applyLaunchView(id, agentPreset, 'chat');
      // A fork continues the existing conversation, so don't show the empty
      // chat onboarding prompt cards over the inherited context.
      forkedChatSessions.add(id);
    }
  }

  function quoteIntoComposer(text: string) {
    const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
    setDraft((current) => `${current.trim() ? `${current.replace(/\s+$/, '')}\n\n` : ''}${quoted}\n\n`);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  /** Ask about the selected text in a side chat; this chat and its turn carry on. */
  async function askInSideChat(text: string, question: string) {
    if (!structuredAgent) return;
    const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
    showToast('Opening a side chat…', 'info', 2500);
    try {
      const opened = await openSideChat(structuredAgent, sessionId, `${quoted}\n\n${question || 'Explain this.'}`, onEnsureStarted);
      if (opened.error !== undefined) setError(opened.error);
    } catch (err) {
      setError(String(err));
    }
  }

  const [chatFile, setChatFile] = useThreadState<{ path: string; label: string; line?: number; resolving?: boolean } | null>(thread, null);
  const [browsingChatFiles, setBrowsingChatFiles] = useThreadState(thread, false);
  const fileViewerResize = useChatFileViewerResize(STANDALONE_CHAT_FILE_VIEWER_WIDTH_KEY);
  const useEmbeddedStandaloneFiles = standalone && !useWorkspaceTools;
  const chatFilesRoot = useEmbeddedStandaloneFiles && root !== '.' ? root : null;
  const chatFileRequest = useThreadRef(thread, 0);
  const filesPaneVisible = Boolean(useEmbeddedStandaloneFiles && (chatFile || (chatFilesRoot && browsingChatFiles)));
  useEffect(() => {
    if (filesPaneVisible) onFilesPaneOpen?.();
  }, [thread, filesPaneVisible, onFilesPaneOpen]);
  useEffect(() => {
    if (!closeFilesNonce) return;
    chatFileRequest.current++;
    setChatFile(null);
    setBrowsingChatFiles(false);
  }, [thread, closeFilesNonce]);
  const openPath = useCallback((path: string, line?: number) => {
    const resolved = resolvePath(root, path);
    const request = useEmbeddedStandaloneFiles ? ++chatFileRequest.current : 0;
    if (useEmbeddedStandaloneFiles) setChatFile({ path: resolved, label: path, line, resolving: Boolean(root) });
    void (async () => {
      if (standalone) await onEnsureFileWorkspace?.().catch(() => {});
      // A reply often names a file without its folder: find it in the project.
      const found = root
        ? await invoke<string | null>('chat_find_file', { root, path: resolved }).catch(() => null)
        : null;
      const target = found || resolved;
      if (useEmbeddedStandaloneFiles) {
        if (request === chatFileRequest.current) setChatFile({ path: target, label: path, line });
        return;
      }
      if (onPreviewFile) return onPreviewFile(target);
      if (await openFile(target) && line && line > 0) jumpToLine.set({ path: target, line });
    })();
  }, [thread, root, standalone, useEmbeddedStandaloneFiles, onEnsureFileWorkspace, onPreviewFile]);

  // Each agent turn's file changes, shown under the turn's last block.
  // Receipts by the block they follow; -1 for none of them.
  const receiptsByBlock = useMemo(() => {
    const map = new Map<number, typeof receipts>();
    if (structuredMode) {
      for (const receipt of receipts) {
        const at = blocks.findIndex((block) => (block.type === 'activity'
          ? block.items.some((item) => item.id === receipt.afterItemId)
          : block.item.id === receipt.afterItemId));
        map.set(at, [...(map.get(at) ?? []), receipt]);
      }
    }
    return map;
  }, [thread, structuredMode, receipts, blocks]);
  // Subagents by the block whose turn started them; -1 when it is not loaded.
  const spawnsByBlock = useMemo(() => {
    const map = new Map<number, typeof spawnReceipts>();
    for (const receipt of spawnReceipts) {
      const at = receipt.messageId ? blocks.findIndex((block) => (block.type === 'activity'
        ? block.items.some((item) => item.id === receipt.messageId)
        : block.item.id === receipt.messageId)) : -1;
      map.set(at, [...(map.get(at) ?? []), receipt]);
    }
    return map;
  }, [thread, spawnReceipts, blocks]);

  const turnRollups = useMemo(() => {
    const out = new Map<number, { items: TerminalChatItem[]; prompt: TerminalChatItem | null }>();
    let turn: TerminalChatItem[] = [];
    let prompt: TerminalChatItem | null = null;
    blocks.forEach((block, index) => {
      if (block.type === 'user') { turn = []; prompt = block.item; }
      else if (block.type === 'activity') turn.push(...block.items);
      const next = blocks[index + 1];
      if ((!next || next.type === 'user') && (turn.length || prompt)) out.set(index, { items: turn, prompt });
    });
    return out;
  }, [thread, blocks]);
  // Files the turn's commands changed, which the agent did not report.
  const turnFiles = useTurnFiles(savedThreadId, boundSession);
  const pastTurns = usePastTurnFiles(thread, items, root, turnFiles, turnDiffs);
  const turnCards = useMemo(() => {
    const out = new Map<number, ReturnType<typeof turnCardFiles>>();
    if (!turnDiffs) return out;
    for (const [index, rollup] of turnRollups) {
      out.set(index, turnCardFiles(
        root,
        rollupChanges(rollup.items),
        turnFilesFor(turnFiles.compared, rollup.prompt) ?? turnFilesFor(pastTurns, rollup.prompt),
      ));
    }
    return out;
  }, [thread, turnDiffs, turnRollups, root, turnFiles.compared, pastTurns]);

  // A turn's steps fold behind "Worked for …" once its answer is in.
  const turns = useMemo(() => chatTurns(blocks.map((block) => {
    if (block.type === 'activity') {
      return { id: block.id, kind: 'activity', time: itemTime(block.items[0].time), lastTime: itemTime(block.items[block.items.length - 1].time) };
    }
    const row = { id: block.item.id, time: itemTime(block.item.time) };
    if (block.type === 'assistant') return { ...row, kind: 'assistant', keep: splitReply(block.item.text).some((segment) => segment.type === 'visual') };
    return { ...row, kind: block.type === 'user' ? 'user' : block.type === 'notice' ? 'notice' : 'other' };
  })), [thread, blocks]);
  // Pictures and videos a turn made, by the block that shows them.
  const media = useMemo(() => turnMedia(blocks), [thread, blocks]);
  const lastTurnId = turns[turns.length - 1]?.id ?? null;
  // An agent can read as idle for a moment mid-turn; the turn keeps its layout until that lasts.
  const turnHeld = useLinger(thread, busy, 1500);
  const stepsShown = useFoldInPlace(thread, turnHeld, awayRef, scrollEl);
  const turnWasBusyRef = useThreadRef(thread, false);
  useEffect(() => {
    const ended = turnWasBusyRef.current && !busy;
    turnWasBusyRef.current = busy;
    if (!ended || !lastTurnId) return;
    setTurnEnds((ends) => ({ ...ends, [lastTurnId]: Date.now() }));
  }, [thread, busy, lastTurnId]);

  const todos = useMemo(() => latestTodos(items), [thread, items]);
  const showTodos = shouldShowTodoDock(todos);
  const userTurns = useMemo(() => items.filter((i) => i.kind === 'user').map((i) => ({ id: i.id, text: i.text })), [thread, items]);
  const lastAssistantIndex = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i -= 1) if (blocks[i].type === 'assistant') return i;
    return -1;
  }, [thread, blocks]);
  // A saved message is a stable fork point even while a later turn is running.
  // Never fall back to forking the entire CLI session during a message fork.
  const threadFork = Boolean(source && !forking);
  const canFork = Boolean(!source && !arenaLabel && agent && boundSession && forkArgs(agent, boundSession));

  const renderNested = useCallback((nested: TerminalChatItem[]) => (
    toBlocks(structuredMode ? nested.filter((item) => item.kind !== 'reasoning') : nested).map((block) => {
      if (block.type === 'user') return <div key={block.item.id} className="tcr-muted">{firstLine(visibleAgentPrompt(block.item.text))}</div>;
      if (block.type === 'notice') return <ChatNotice key={block.item.id} item={block.item} />;
      if (block.type === 'assistant') return <Markdown key={block.item.id} text={block.item.text} onOpenImage={() => {}} />;
      if (block.type === 'command') return <CommandRow key={block.item.id} text={block.item.text} />;
      if (block.type === 'output') return <CommandOutput key={block.item.id} text={block.item.text} />;
      return <Activity key={block.id} items={block.items} live={false} compact={structuredMode} visibility={toolCallsVisibility} />;
    })
  ), [thread, structuredMode, toolCallsVisibility]);

  const onLinkHover = useCallback((url: string, rect: DOMRect | null) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (!get(chatLinkPreviews)) return;
    hoverTimerRef.current = setTimeout(() => setHoverLink(rect ? { url, rect } : null), rect ? 380 : 220);
  }, [thread]);
  const keepHoverCard = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, [thread]);

  const openViewer = useCallback((images: string[], index: number) => {
    setViewer({ images: images.map((src, i) => ({ src, name: `Image ${i + 1}` })), index });
  }, [thread]);

  const richContext = useMemo<RichContextValue>(() => ({
    onLinkHover,
    cwd: root,
    parentSessionId: boundSession,
    diffs: turnDiffs,
    onOpenFile: openPath,
    onOpenUrl,
    onOpenImage: openViewer,
    renderNested,
  }), [thread, onLinkHover, root, boundSession, turnDiffs, openPath, onOpenUrl, openViewer, renderNested]);

  const modelApply: SessionOptionApply = structuredMode
    ? { kind: 'command', build: (value) => value }
    : agent ? modelApplyFor(agent) : { kind: 'none' };
  const effortApply: SessionOptionApply = structuredMode
    ? { kind: 'command', build: (value) => value }
    : agent ? effortApplyFor(agent) : { kind: 'none' };
  const currentModelId = structuredMode ? (lazyStart ? pendingModel : liveModel ?? pendingModel) : picks.model ?? liveModel;
  // Until the CLI answers with its own list (or if it can't), Claude Code still
  // takes its aliases, so a model can be picked before any conversation.
  // A structured chat shows only what its provider reported, never hard-coded aliases.
  const catalogModels: AgentProviderModel[] = models.length ? models : agent === 'claude' && !structuredMode ? CLAUDE_ALIAS_MODELS : [];
  const catalogModel = catalogModels.find((model) => model.id === currentModelId)
    ?? (!structuredMode ? catalogModels.find((model) => currentModelId && sameModel(currentModelId, model.id)) : undefined);
  const unlistedModel: AgentProviderModel | null = structuredMode && currentModelId && !catalogModel
    ? { id: currentModelId, label: prettyModel(currentModelId) }
    : null;
  const menuModels = unlistedModel ? [unlistedModel, ...catalogModels] : catalogModels;
  const currentModel = catalogModel ?? unlistedModel;
  const modelLabel = currentModel?.label ?? (currentModelId ? prettyModel(currentModelId) : 'Default model');
  const efforts = (currentModel?.reasoningEfforts ?? (agent === 'claude' && !structuredMode ? CLAUDE_EFFORTS : []))
    .filter((e) => e !== 'default');
  const currentEffort = structuredMode ? (lazyStart ? pendingEffort : liveEffort ?? pendingEffort) : picks.effort ?? liveEffort;
  const catalogStatus = structuredMode && structuredAgent ? modelCatalogStatus(structuredAgent, structuredState) : null;
  const catalogNote = catalogStatus
    ? modelCatalogNote(agentLabel, catalogStatus, selectedModelIssue(
        catalogStatus,
        structuredAgent === 'claude' && catalogStatus.kind === 'loaded'
          ? claudeCatalogId(catalogStatus.models, currentModelId ?? null)
          : currentModelId ?? null,
        currentEffort === 'default' ? null : currentEffort ?? null,
      ))
    : null;
  // Fast mode and Ultracode / Ultra, under the model list. A structured chat
  // knows what is on; a terminal one shows what was set from here.
  const toggleAgent = structuredMode ? structuredAgent : agent;
  const toggleStates: Record<ModelToggleId, boolean> = {
    fast: structuredMode ? structuredState?.fast === true : picks.fast === true,
    ultra: toggleAgent === 'codex' ? currentEffort === 'ultra' : structuredMode ? structuredState?.ultracode === true : picks.ultracode === true,
  };
  // Before a conversation names its model, the CLI runs its default one. A new
  // terminal Claude chat may have no list that says which: `default` covers it.
  const listedDefault = catalogModels.find((model) => model.isDefault) ?? null;
  const toggleModel = currentModel
    ?? (currentModelId
      ? { id: currentModelId }
      : listedDefault ?? (toggleAgent === 'claude' && !structuredMode ? { id: 'default', reasoningEfforts: CLAUDE_EFFORTS } : null));
  const modelToggles = modelTogglesFor(
    toggleAgent ?? null,
    toggleModel,
    efforts.length ? efforts : toggleModel && 'reasoningEfforts' in toggleModel ? toggleModel.reasoningEfforts ?? [] : [],
  )
    .map((spec) => ({ ...spec, on: toggleStates[spec.id] }));
  // Before the agent starts there is nothing to report: show what it will get.
  const permissionMode: ChatPermissionMode = lazyStart && pendingAccess
    ? pendingAccess
    : picks.permission ?? reported.permission ?? sessionPermissionMode(sessionId);
  const permissionModes = structuredState?.availableAccessModes
    ?? (structuredAgent?.startsWith('acp:') ? ['ask' as const] : agent ? permissionModesFor(agent, structuredMode) : []);
  const estimatedContextUsed = useMemo(
    () => (structuredMode && structuredState?.contextUsed == null && rawItems.length > 0 ? estimateContext(rawItems) : 0),
    [thread, structuredMode, structuredState?.contextUsed, rawItems],
  );
  const context: ContextUsage | null = structuredMode
    ? structuredState?.contextUsed != null
      ? {
          used: structuredState.contextUsed,
          window: structuredState.contextWindow,
          estimated: false,
          breakdown: structuredState.contextBreakdown ?? null,
          stats: structuredState.contextStats ?? null,
        }
      : estimatedContextUsed > 0
        ? {
            used: estimatedContextUsed,
            window: structuredState?.contextWindow ?? null,
            estimated: true,
            usedEstimated: true,
            stats: structuredState?.contextStats ?? null,
          }
        : null
    : agent ? contextUsageFor(agent, currentModelId, reported.used, reported.window) : null;
  // A slash command typed mid-turn would queue as prompt text, so options
  // change between turns.
  const optionsLocked = busy || !isRunning || relaunching;

  async function applyOption(apply: SessionOptionApply, value: string | null, which: 'model' | 'effort') {
    if (apply.kind === 'none' || optionsLocked || !agent) return;
    // The CLI's own picker (Codex): open it, here in the chat, and let the
    // person choose. Orca never drives these pickers with keys.
    if (apply.kind === 'picker') {
      setSettingError(null);
      await runSlashCommand(apply.command);
      return;
    }
    if (!value) return;
    const before = { model: picks.model, effort: picks.effort };
    setSessionPicks(sessionId, { [which]: value });
    await runSetting(async () => {
      if (structuredMode && structuredAgent) {
        if (which === 'model') setStructuredChatModel(structuredAgent, sessionId, value);
        else setStructuredChatEffort(structuredAgent, sessionId, value);
        return null;
      }
      // No mid-session route (OpenCode): restart on the same conversation.
      if (apply.kind === 'relaunch') {
        return relaunchTerminalAgent(sessionId, agentPreset, boundRef.current, which === 'model' ? { model: value } : { effort: value });
      }
      const label = which === 'model' ? menuModels.find((m) => m.id === value)?.label ?? null : currentModel?.label ?? null;
      return applyModelChange(sessionId, agent, {
        model: which === 'model' ? value : null,
        modelLabel: which === 'model' ? label : null,
        effort: which === 'effort' ? value : null,
      });
    }, () => setSessionPicks(sessionId, before));
  }

  async function applyToggle(id: ModelToggleId, on: boolean) {
    if (optionsLocked) return;
    // Codex's Ultra is its top reasoning level; off goes back to the model's own.
    const codexUltra = toggleAgent === 'codex' && id === 'ultra';
    const effort = codexUltra ? (on ? 'ultra' : currentModel?.defaultReasoningEffort ?? 'medium') : null;
    const pick = effort ? { effort } : id === 'fast' ? { fast: on } : { ultracode: on };
    const before = { effort: picks.effort, fast: picks.fast, ultracode: picks.ultracode };
    const key = Object.keys(pick)[0] as keyof typeof before;
    setSessionPicks(sessionId, pick);
    await runSetting(async () => {
      if (structuredMode && structuredAgent) {
        if (effort) setStructuredChatEffort(structuredAgent, sessionId, effort);
        else if (id === 'fast') setStructuredChatFast(structuredAgent, sessionId, on);
        else setStructuredChatUltracode(structuredAgent, sessionId, on);
        return null;
      }
      // Codex has no command for these: restart on the same conversation.
      if (toggleAgent === 'codex') return relaunchTerminalAgent(sessionId, agentPreset, boundRef.current, effort ? { effort } : { fast: on });
      return applyClaudeSwitch(sessionId, id, on);
    }, () => setSessionPicks(sessionId, { [key]: before[key] }));
  }

  async function applyPermission(mode: ChatPermissionMode) {
    if (optionsLocked) return;
    if (lazyStart && onPickAccess) {
      clearSessionPicks(sessionId, ['permission']);
      onPickAccess(mode === 'full-access' ? 'full-access' : mode === 'auto' ? 'auto' : 'ask');
      return;
    }
    const before = picks.permission;
    setSessionPicks(sessionId, { permission: mode });
    await runSetting(
      () => {
        if (structuredMode && structuredAgent) {
          const access: StructuredAccess = mode === 'full-access' ? 'full-access' : mode === 'auto' ? 'auto' : 'ask';
          setStructuredChatAccess(structuredAgent, sessionId, access);
          return Promise.resolve(null);
        }
        return applyPermissionChange(sessionId, agentPreset, boundRef.current, mode);
      },
      () => (before ? setSessionPicks(sessionId, { permission: before }) : clearSessionPicks(sessionId, ['permission'])),
    );
    revisionRef.current = null;
  }

  const applyStructuredSelection = useCallback((
    nextAgent: StructuredChatAgent,
    nextModel: string | null,
    nextEffort: string | null,
  ) => {
    if (busy || !isRunning) return;
    if (relaunchingRef.current) {
      pendingAgentPickRef.current = { agent: nextAgent, model: nextModel, effort: nextEffort };
      return;
    }
    // Nothing here waits for an agent: the pick shows at once, the change happens
    // in the background, and a message sent meanwhile waits for it.
    setSettingError(null);
    if (!lazyStart && nextAgent === structuredAgent && !onSwitchAgent) {
      if (nextModel && nextModel !== currentModelId) setStructuredChatModel(structuredAgent, sessionId, nextModel);
      if (nextEffort && nextEffort !== currentEffort) setStructuredChatEffort(structuredAgent, sessionId, nextEffort);
      return;
    }
    void Promise.resolve(onSwitchAgent?.(nextAgent, nextModel, nextEffort))
      .catch((error) => setSettingError(String(error)));
  }, [thread, busy, isRunning, lazyStart, structuredAgent, onSwitchAgent, currentModelId, currentEffort, sessionId]);

  /** Run a settings change inside the CLI; on failure, show why and undo the pick. */
  async function runSetting(apply: () => Promise<string | null>, undo: () => void) {
    if (relaunchingRef.current) return;
    relaunchingRef.current = true;
    setRelaunching(true);
    setSettingError(null);
    try {
      const problem = await serialPaneWrite(sessionId, apply);
      if (problem) {
        setSettingError(problem);
        undo();
      }
    } finally {
      relaunchingRef.current = false;
      setRelaunching(false);
      applyQueuedPick();
    }
  }

  /** An agent picked during a restart is applied once it is over. */
  function applyQueuedPick() {
    const queued = pendingAgentPickRef.current;
    if (!queued) return;
    pendingAgentPickRef.current = null;
    applyStructuredSelection(queued.agent, queued.model, queued.effort);
  }

  // The F9 dictation, aimed at this composer: focus it first so the capture's
  // field target is this textarea (it inserts React-safely, see transcription-hotkey).
  function dictate() {
    textareaRef.current?.focus();
    toggleTerminalTranscription();
  }

  // Agents read files by path; images given as a path are attached by Claude
  // Code and Codex the way a dropped file is.
  async function attachFiles() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ multiple: true, directory: false });
      const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).map(String);
      await attachDroppedPaths(paths);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      textareaRef.current?.focus();
    }
  }

  function addAttachment(attachment: Omit<Attachment, 'id'>) {
    const id = ++attachmentIdRef.current;
    setAttachments((list) => [...list, { ...attachment, id }]);
  }

  function removeAttachment(id: number) {
    setAttachments((list) => {
      const gone = list.find((a) => a.id === id);
      if (gone?.revoke) URL.revokeObjectURL(gone.revoke);
      return list.filter((a) => a.id !== id);
    });
  }

  // Receive prompts and element/drawing context from the web preview inspector or annotation overlay
  useEffect(() => {
    const unsub = terminalChatInputRequest.subscribe((req) => {
      if (req && req.sessionId === sessionId) {
        if (req.text) {
          setDraft((current) => (current.trim() ? `${current.trim()}\n\n${req.text}` : req.text));
        }
        if (req.image) {
          addAttachment({
            path: req.image.path,
            name: req.image.name,
            preview: req.image.dataUrl ?? null,
          });
        }
        terminalChatInputRequest.set(null);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          });
        });
      }
    });
    return () => unsub();
  }, [thread, sessionId]);

  // A pasted image is saved to disk (the CLI gets its path) and shown as a chip;
  // text pastes are left to the textarea.
  async function onPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    const fromItems = files.length
      ? []
      : Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => Boolean(f));
    const images = files.length ? files : fromItems;
    if (!images.length) {
      pasteKeysPrivately(event, setDraft);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    for (const file of images) {
      try {
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = file.name && IMAGE_EXTENSIONS.test(file.name) ? file.name : `pasted-image-${Date.now()}.${ext}`;
        const path = await invoke<string>('save_pasted_image', { name, data: Array.from(new Uint8Array(await file.arrayBuffer())) });
        const url = URL.createObjectURL(file);
        addAttachment({ path, name, preview: url, revoke: url });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  // Files dropped on the composer: a real path from the explorer (or a text
  // drag) becomes an attachment chip or a quoted path in the draft; an image
  // file dropped from a plain-browser session is saved and attached like a
  // pasted one.
  const [dropOver, setDropOver] = useThreadState(thread, false);

  function onComposerDragOver(event: React.DragEvent) {
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (!types.includes('Files') && !types.includes('application/x-spacron-path') && !types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropOver(true);
  }

  function onComposerDragLeave(event: React.DragEvent) {
    if (event.currentTarget === event.target) setDropOver(false);
  }

  async function attachDroppedPaths(paths: string[]) {
    if (!paths.length) return;
    const images = paths.filter((path) => IMAGE_EXTENSIONS.test(path));
    const others = paths.filter((path) => !IMAGE_EXTENSIONS.test(path));
    for (const path of images) {
      const name = path.split(/[\\/]/).pop() ?? path;
      let preview: string | null = null;
      try { preview = await invoke<string>('chat_image_preview', { path }); } catch { /* chip without a thumbnail */ }
      addAttachment({ path, name, preview });
    }
    if (!others.length) return;
    if (structuredMode) {
      for (const path of others) {
        addAttachment({ path, name: path.split(/[\\/]/).pop() ?? path, preview: null, reference: true });
      }
      return;
    }
    const quoted = quotedPaths(others);
    setDraft((current) => (current.trim() ? `${current.replace(/\s+$/, '')} ${quoted} ` : `${quoted} `));
  }

  const composerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isRunning) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let revision = 0;
    const overComposer = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest('.terminal-chat-composer') === composerRef.current;
    const overPanel = (x: number, y: number) => {
      const panel = composerRef.current?.closest('.terminal-chat-view');
      return Boolean(panel && document.elementFromPoint(x, y)?.closest('.terminal-chat-view') === panel);
    };
    const attach = (paths: string[]) => {
      void attachDroppedPaths(paths);
      textareaRef.current?.focus();
    };
    const onExplorerMove = (event: Event) => {
      const { clientX, clientY } = (event as CustomEvent<{ clientX: number; clientY: number }>).detail;
      setDropOver(overPanel(clientX, clientY));
    };
    const onExplorerEnd = (event: Event) => {
      const { path, clientX, clientY } = (event as CustomEvent<{ path?: string; clientX: number; clientY: number }>).detail;
      setDropOver(false);
      if (path && overPanel(clientX, clientY)) attach([path]);
    };
    window.addEventListener('spacron-explorer-drag-move', onExplorerMove);
    window.addEventListener('spacron-explorer-drag-end', onExplorerEnd);
    if (isTauriRuntime()) {
      void getCurrentWindow().onDragDropEvent(({ payload }) => {
        const current = ++revision;
        if (payload.type === 'leave') {
          setDropOver(false);
          return;
        }
        void dropPositionToCss(payload.position).then((point) => {
          if (disposed) return;
          const over = Boolean(point && overComposer(point.x, point.y));
          if (payload.type === 'drop') {
            if (current === revision) setDropOver(false);
            if (over && payload.paths.length) attach(payload.paths);
          } else if (current === revision) {
            setDropOver(over);
          }
        });
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      }).catch((error) => console.warn('Could not listen for desktop file drops', error));
    }
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener('spacron-explorer-drag-move', onExplorerMove);
      window.removeEventListener('spacron-explorer-drag-end', onExplorerEnd);
    };
  }, [thread, isRunning, sessionId, structuredMode]);

  async function onComposerDrop(event: React.DragEvent) {
    const files = Array.from(event.dataTransfer?.files ?? []);
    const hint = event.dataTransfer?.getData('application/x-spacron-path')?.trim()
      || event.dataTransfer?.getData('text/plain')?.trim()
      || '';
    if (!files.length && !hint) return;
    event.preventDefault();
    event.stopPropagation();
    setDropOver(false);
    if (!files.length) {
      if (source && hint.startsWith('spacron-thread://')) {
        const target = reachable.find(row => hint === 'spacron-thread://' + row.id);
        const dropCaret = textareaRef.current?.selectionStart ?? draft.length;
        if (target) replaceToken(dropCaret, (/\S$/.test(draft.slice(0, dropCaret)) ? ' ' : '') + threadToken(target, reachable) + ' ');
        else setError(hint === 'spacron-thread://' + source.id
          ? 'This is the chat you are in. Drag a different one here.'
          : 'That chat cannot be shared here.');
      }
      else await attachDroppedPaths(parseDroppedPaths(hint));
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    // The window-level drag-drop listener already attached these by path.
    if (isBridgeHandledDrop(event.nativeEvent.dataTransfer)) return;
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = file.name && IMAGE_EXTENSIONS.test(file.name) ? file.name : `dropped-image-${Date.now()}.${ext}`;
        const path = await invoke<string>('save_pasted_image', { name, data: Array.from(new Uint8Array(await file.arrayBuffer())) });
        const url = URL.createObjectURL(file);
        addAttachment({ path, name, preview: url, revoke: url });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  // Previews are blob: URLs; release them when the view goes away.
  const attachmentsRef = useThreadRef(thread, attachments);
  attachmentsRef.current = attachments;
  useEffect(() => () => {
    for (const a of attachmentsRef.current) if (a.revoke) URL.revokeObjectURL(a.revoke);
  }, [thread]);

  async function openChatSource(path: string) {
    if (!IMAGE_EXTENSIONS.test(path)) {
      openPath(path);
      return;
    }
    try {
      openViewer([await invoke<string>('chat_image_preview', { path })], 0);
    } catch {
      setError('Could not open this image attachment.');
    }
  }

  const visualsSpot = useSessionVisuals(sessionId);
  // Pages shown by `html_render`, keyed by the block that carries them.
  const rendered = useMemo(() => renderedVisuals(blocks), [thread, blocks]);

  // A visual's "send to agent" button: the request lands in the composer for
  // the user to read and send. Never sent on its own: the page is the agent's
  // own output, and auto-sending it could loop.
  function composeFromVisual(text: string) {
    setDraft((current) => (current.trim() ? `${current.replace(/\s+$/, '')}\n${text}` : text));
    requestAnimationFrame(() => textareaRef.current?.focus());
  }
  const folderName = root ? root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? null : null;
  const normalizedRoot = root ? root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '';
  const parentProject = chatProject ?? (normalizedRoot
    ? Array.from(projectMap.values()).find((proj) => {
        const projRoot = proj.root_path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        return normalizedRoot === projRoot || normalizedRoot.startsWith(`${projRoot}/`);
      })
    : undefined);
  const projectDisplayName = parentProject?.name ?? folderName;
  const sideParent = structuredRecord?.side ? structuredRecord.sideParent ?? null : null;
  const empty = loaded && items.length === 0 && pending.length === 0 && sentCommands.length === 0 && !spawnReceipts.length && !liveScreen;
  // Nothing sent yet: the composer waits in the middle. The saved conversation
  // decides, so opening a chat or changing its agent never moves the composer
  // while messages load. A chat still starting counts too, unless its agent has
  // a conversation that has yet to arrive (an unused chat keeps its auto title).
  const newThread = !arenaLabel && !structuredRecord?.side && !busy && !forkedChatSessions.has(sessionId)
    && (loaded
      ? empty
      : Boolean(source && !source.forkSourceId && (!source.nativeSessionId || source.titleAuto === true))
        && items.length === 0 && pending.length === 0 && !spawnReceipts.length)
    && (!source || recordItemsSnapshot(source.id).length === 0);
  // The mark fades in with the first prompt, not each time a chat is opened.
  const startedHereRef = useThreadRef(thread, false);
  if (newThread) startedHereRef.current = true;
  const canQueueNow = busy && queueFollowUps;
  const canSend = (Boolean(draft.trim()) || attachments.length > 0) && (!sending || canQueueNow) && isRunning && !relaunching;
  // Only a run of tool calls still at the end of the conversation is live.
  const lastBlock = blocks[blocks.length - 1];
  const lastActivity = lastBlock?.type === 'activity' ? lastBlock : null;
  const lastStep = lastActivity?.items[lastActivity.items.length - 1];
  // The live tool line already says what is running.
  const stepRunning = Boolean(lastStep && !visiblePending.length && (lastStep.kind !== 'tool' || (lastStep.toolStatus ?? 'running') === 'running'));
  // Under a reply that is being written, "Thinking" is noise.
  const replying = useGrowing(thread, busy && !visiblePending.length && lastBlock?.type === 'assistant' ? `${lastBlock.item.id}:${lastBlock.item.text.length}` : null);
  // The "New" line waits for the next row that is shown.
  const connecting = structuredMode && (structuredState?.status === 'starting' || (lazyStart && visiblePending.length > 0));
  const active = busy || connecting;
  const turnAt = useMemo(() => new Map(turns.map((turn) => [turn.start, turn])), [thread, turns]);
  const liveTurn = busy && !visiblePending.length ? turns[turns.length - 1] : undefined;
  const unfoldedTurn = stepsShown && !visiblePending.length ? turns[turns.length - 1] : undefined;
  const foldedSteps = useMemo(
    () => new Set(turns.flatMap((turn) => (turn === unfoldedTurn || findOpen || turnOpen[turn.id] ? [] : turn.steps))),
    [thread, turns, unfoldedTurn, findOpen, turnOpen],
  );
  // A sent message keeps its row when the real one replaces the pending one.
  const userRowId = (id: string) => {
    const send = landedSendsRef.current.get(id);
    return send == null ? id : `send-${send}`;
  };
  // Keep interactive row handlers in a ref so typing into the composer (`draft`
  // / `caret`) never invalidates the memoized message list.
  const threadActionsRef = useThreadRef(thread, {
    openPath,
    openViewer,
    reviseMessage,
    deliver,
    forkHere,
    forkConversation,
    saveAsPrompt,
    quoteIntoComposer,
    composeFromVisual,
    onOpenUrl,
  });
  threadActionsRef.current = {
    openPath,
    openViewer,
    reviseMessage,
    deliver,
    forkHere,
    forkConversation,
    saveAsPrompt,
    quoteIntoComposer,
    composeFromVisual,
    onOpenUrl,
  };
  const branchName = worktree?.branch ?? null;
  const threadRows = useMemo(() => {
    let markerDue = false;
    const renderBlockVisuals = (key: string) => rendered.get(key)?.map((visual) => (
      <ChatVisual
        key={visual.file}
        visual={visual}
        spot={visualsSpot}
        onPreview={arenaLabel ? (url) => threadActionsRef.current.onOpenUrl?.(url) : undefined}
        onCompose={(text) => threadActionsRef.current.composeFromVisual(text)}
        onOpenFile={(path, line) => threadActionsRef.current.openPath(path, line)}
      />
    ));
    const renderBlockMedia = (key: string) => {
      const made = media.get(key);
      return made && <ChatMedia media={made} root={root} onOpenImage={(images, idx) => threadActionsRef.current.openViewer(images, idx)} />;
    };
    return blocks.flatMap((block, index) => {
      const key = blockKey(block);
      const rollup = turnDiffs ? turnRollups.get(index) : undefined;
      const card = turnCards.get(index) ?? null;
      const changes = card && (card.files.length || card.unclear.length) ? (
        <TurnChanges
          standalone={standalone}
          repoPath={chatRepoPath}
          branch={branchName}
          key={`changes-${key}`}
          files={card.files}
          unclear={card.unclear}
          truncated={card.truncated}
          past={card.past}
          changesFor={(path) => [...rollup!.items.filter((item) => item.toolStatus !== 'running').flatMap((item) => fileChangesFor(item)).filter((c: FileChange) => c.path === path), ...card.extra(path)]}
          onOpen={(path) => threadActionsRef.current.openPath(path)}
        />
      ) : null;
      const folded = foldedSteps.has(index);
      let body: React.ReactNode;
      if (block.type === 'user') {
        body = (
          <div key={key} className="tcr-msg user" data-turn-id={block.item.id}>
            <UserTurn text={block.item.text} images={block.item.images ?? []} onOpenImage={(images, idx) => threadActionsRef.current.openViewer(images, idx)} />
            <MessageActions
              align="end"
              text={block.item.text}
              time={itemTime(block.item.time)}
              canResend={isRunning && !busy && !sending}
              resendNote={structuredMode ? 'Replaces this message and everything after it. File changes stay.' : undefined}
              onResend={async (text) => {
                if (structuredMode) return threadActionsRef.current.reviseMessage(block.item, text);
                if (!isRunning || busy || sending) return false;
                await threadActionsRef.current.deliver(text, []);
              }}
              onFork={threadFork ? () => void threadActionsRef.current.forkHere(block.item.id) : undefined}
              onSavePrompt={(text) => threadActionsRef.current.saveAsPrompt(text)}
            />
          </div>
        );
      } else if (block.type === 'notice') {
        body = folded ? null : <ChatNotice key={key} item={block.item} />;
      } else if (block.type === 'assistant' && folded) {
        body = null;
      } else if (block.type === 'assistant') {
        const segments = splitReply(block.item.text);
        const inlineAnswer = inlineAnswers[block.item.id];
        body = (
          <div key={key} className="tcr-msg">
            <div className="terminal-chat-agent">
              {renderBlockVisuals(key)}
              {renderBlockMedia(key)}
              {segments.map((segment, i) => (segment.type === 'visual'
                ? <ChatVisual key={`v-${i}`} visual={segment.visual} spot={visualsSpot} onPreview={arenaLabel ? (url) => threadActionsRef.current.onOpenUrl?.(url) : undefined} onCompose={(text) => threadActionsRef.current.composeFromVisual(text)} onOpenFile={(path, line) => threadActionsRef.current.openPath(path, line)} />
                : <Markdown key={`t-${i}`} text={segment.text} onOpenImage={(images, idx) => threadActionsRef.current.openViewer(images, idx)} />))}
              {inlineAnswer && <InlineAnswerReceipt answer={inlineAnswer} />}
            </div>
            <MessageActions
              text={visualReplyText(segments)}
              onReply={(text) => threadActionsRef.current.quoteIntoComposer(text)}
              replyId={`terminal:${sessionId}:${block.item.id}`}
              time={itemTime(block.item.time)}
              show={busy && !visiblePending.length && block === lastBlock ? 'never' : 'hover'}
              onFork={threadFork ? () => void threadActionsRef.current.forkHere(block.item.id) : canFork && index === lastAssistantIndex && !busy ? () => void threadActionsRef.current.forkConversation() : undefined}
            />
          </div>
        );
      } else if (block.type === 'command') {
        body = <CommandRow key={key} text={block.item.text} />;
      } else if (block.type === 'output') {
        body = <CommandOutput key={key} text={block.item.text} />;
      } else {
        const prs = pullRequests ? [...new Set(block.items.flatMap(openedPullRequests))] : [];
        const liveActivity = busy && block === lastActivity;
        const blockMedia = renderBlockMedia(key);
        const showActivity = !folded && (
          visibleToolRunItems(block.items, liveActivity, toolCallsVisibility).length > 0
          || runMedia(block.items).length > 0
        );
        body = !showActivity && !blockMedia && !prs.length ? null : (
          <div key={key} className="terminal-chat-agent">
            {showActivity && <Activity items={block.items} live={liveActivity} compact={structuredMode} visibility={toolCallsVisibility} />}
            {blockMedia}
            {prs.map((url) => <PullRequestCard key={url} url={url} ciLines={ciLines} />)}
          </div>
        );
      }
      const receiptsHere = receiptsByBlock.get(index);
      const spawnsHere = spawnsByBlock.get(index);
      if (newMarker === key) markerDue = true;
      // A folded step with nothing left to show takes no row.
      if (!body && !changes && !receiptsHere && !spawnsHere) return [];
      const marker = markerDue ? <NewMessagesLine key={`new-${key}`} /> : null;
      markerDue = false;
      const rowId = block.type === 'user' ? userRowId(block.item.id) : key;
      const send = landedSendsRef.current.get(key);
      // One keyed row whether or not a marker or changes row is present, so React
      // never remounts the message under the pointer when one appears or goes.
      const row = (
        <ChatItem
          key={rowId}
          rowId={rowId}
          from={block.type === 'user' ? 'user' : undefined}
          anchor={send != null && anchoredSendsRef.current.has(send)}
        >
          {marker}{body}{changes}
          {receiptsHere && <AnswerReceipts receipts={receiptsHere} />}
          {spawnsHere && (
            <SubagentSpawnReceipts
              receipts={spawnsHere}
              agent={structuredAgent ?? undefined}
              sessionId={sessionId}
              subagents={structuredRecord?.subagents}
            />
          )}
        </ChatItem>
      );
      const turn = turnAt.get(index);
      if (!turn) return [row];
      const live = turn === liveTurn;
      const endedAt = turnEnds[turn.id] ?? turn.endedAt;
      if (!live && !turn.steps.length && turnElapsed(turn.startedAt, endedAt) == null) return [row];
      return [row, (
        <ChatItem key={`turn-${rowId}`} rowId={`turn-${rowId}`}>
          <TurnHeader
            startedAt={turn.startedAt}
            endedAt={endedAt}
            live={live}
            foldable={!live && turn.steps.length > 0}
            open={findOpen || Boolean(turnOpen[turn.id])}
            onToggle={() => {
              anchoredSendsRef.current.clear();
              setTurnOpen((open) => ({ ...open, [turn.id]: !open[turn.id] }));
            }}
          />
        </ChatItem>
      )];
    }).concat(visiblePending.flatMap((p, index) => {
      const rowId = `send-${p.id}`;
      const row = (
        <ChatItem key={rowId} rowId={rowId} from="user" anchor={anchoredSendsRef.current.has(p.id)}>
          <UserTurn text={p.text} images={p.images} onOpenImage={(images, idx) => threadActionsRef.current.openViewer(images, idx)} pending />
        </ChatItem>
      );
      if (!active || index < visiblePending.length - 1) return [row];
      return [row, (
        <ChatItem key={`turn-${rowId}`} rowId={`turn-${rowId}`}>
          <TurnHeader startedAt={p.at} endedAt={null} live foldable={false} open={false} onToggle={() => {}} />
        </ChatItem>
      )];
    }));
  }, [
    thread,
    blocks,
    turnDiffs,
    turnRollups,
    turnCards,
    standalone,
    chatRepoPath,
    branchName,
    foldedSteps,
    isRunning,
    busy,
    sending,
    structuredMode,
    threadFork,
    canFork,
    lastAssistantIndex,
    lastBlock,
    lastActivity,
    visiblePending,
    sessionId,
    inlineAnswers,
    visualsSpot,
    arenaLabel,
    rendered,
    media,
    root,
    pullRequests,
    toolCallsVisibility,
    ciLines,
    receiptsByBlock,
    spawnsByBlock,
    newMarker,
    turnAt,
    liveTurn,
    turnEnds,
    findOpen,
    turnOpen,
    active,
  ]);

  return (
    <ChatLinkOpenerContext.Provider value={onOpenUrl ?? null}>
    <RichContext.Provider value={richContext}>
    <div
      ref={viewRef}
      className={`terminal-chat-view${newThread ? ' is-new-thread' : ''}${filesPaneVisible && !filePaneHost ? ' has-chat-file' : ''}${standalone && !filePaneHost && fileViewerResize.resizing ? ' is-resizing-chat-file' : ''}`}
      onMouseOver={(event) => {
        const target = event.target instanceof Element ? event.target.closest('[title]') as HTMLElement | null : null;
        if (!target || !event.currentTarget.contains(target)) return;
        target.dataset.chatTooltipTitle ??= target.getAttribute('title') ?? '';
        target.removeAttribute('title');
      }}
      onMouseOut={(event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-chat-tooltip-title]') as HTMLElement | null : null;
        if (!target || target.contains(event.relatedTarget as Node | null)) return;
        target.setAttribute('title', target.dataset.chatTooltipTitle ?? '');
        delete target.dataset.chatTooltipTitle;
      }}
      onPointerMove={markPointerMessage}
      onPointerLeave={clearPointerMessage}
      data-timestamps={showTimestamps ? '' : undefined}
      data-match-terminal={appearance.matchTerminal ? '' : undefined}
      data-contrast={appearance.contrast !== 100 ? '' : undefined}
      data-chat-font={appearance.font === 'app' ? undefined : appearance.font === 'system' || appearance.font === 'terminal' ? appearance.font : 'custom'}
      data-chat-font-size={appearance.fontSize == null ? undefined : 'set'}
      data-chat-width={appearance.width}
      style={{
        '--tc-code-size': `${appearance.codeFontSize}px`,
        // An installed family picked in Settings > Chat > Font family.
        '--tc-font-family': `"${appearance.font}", system-ui, sans-serif`,
        ...contrastVars(appearance.contrast, appearance.matchTerminal),
        ...(appearance.fontSize == null ? {} : { '--tc-font-size': `${appearance.fontSize}px` }),
        ...(standalone ? fileViewerResize.styleVars : {}),
      } as React.CSSProperties}
      onContextMenu={openChatContextMenu}
      // The terminal's own mouse handlers (middle-click paste, copy-on-select)
      // belong to xterm; keep chat clicks out of them.
      onMouseDown={(e) => { if (e.button === 1) e.stopPropagation(); }}
      onMouseUp={(e) => e.stopPropagation()}
    >
      {(() => {
        const filesNodes = (
          <>
            {chatFilesRoot && browsingChatFiles && (
              <StandaloneChatFiles
                key={chatFilesRoot}
                root={chatFilesRoot}
                prepare={onEnsureFileWorkspace}
                hidden={Boolean(chatFile)}
                resizing={fileViewerResize.resizing}
                onResizeStart={fileViewerResize.onResizeStart}
                onResizeReset={fileViewerResize.onResizeReset}
                onResizeStep={fileViewerResize.onResizeStep}
                onOpenFile={openPath}
                onClose={() => setBrowsingChatFiles(false)}
              />
            )}
            {standalone && chatFile && (
              <ChatFileViewer
                key={JSON.stringify([chatFile.path, chatFile.line])}
                {...chatFile}
                readOnly
                resizing={fileViewerResize.resizing}
                onResizeStart={fileViewerResize.onResizeStart}
                onResizeReset={fileViewerResize.onResizeReset}
                onResizeStep={fileViewerResize.onResizeStep}
                onBack={chatFilesRoot ? () => {
                  chatFileRequest.current++;
                  setChatFile(null);
                  setBrowsingChatFiles(true);
                } : undefined}
                onClose={() => { chatFileRequest.current++; setChatFile(null); }}
                onOpenFile={openPath}
                onOpenUrl={onOpenUrl}
                onSendComments={(prompt) => {
                  setDraft((current) => (current.trim() ? `${current.trim()}\n\n${prompt}` : prompt));
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              />
            )}
          </>
        );
        if (!filesPaneVisible) return null;
        if (filePaneHost) {
          return createPortal(
            <div
              className={`side-files-dock${fileViewerResize.resizing ? ' is-resizing' : ''}`}
              style={fileViewerResize.styleVars}
            >
              {filesNodes}
            </div>,
            filePaneHost,
          );
        }
        return filesNodes;
      })()}
      <HolidaySnow />
      {/* The agent's mark lives only here, large and faint behind the thread, once a prompt is sent. */}
      {!arenaLabel && !newThread && <div className={`terminal-chat-watermark${startedHereRef.current ? ' is-entering' : ''}`} aria-hidden="true">
        <AgentBrandMark command={agentPreset} name={agentLabel} className="terminal-chat-watermark-mark" />
      </div>}
      {standalone && (chatFilesRoot || (userTurns.length > 0 && onCreateProjectFromChat) || onToggleStandaloneBrowser || onCloseStandalone) && (
        <div className="standalone-structured-header">
          {chatFilesRoot && (
            <button
              type="button"
              className={`standalone-structured-browser-btn${filesPaneVisible ? ' is-open' : ''}`}
              aria-pressed={filesPaneVisible}
              onClick={() => {
                chatFileRequest.current++;
                setChatFile(null);
                setBrowsingChatFiles(chatFile ? true : !browsingChatFiles);
              }}
            >
              Files
            </button>
          )}
          {onToggleStandaloneBrowser && (
            <button
              type="button"
              className={`standalone-structured-browser-btn${standaloneBrowserOpen ? ' is-open' : ''}`}
              aria-pressed={Boolean(standaloneBrowserOpen)}
              title={standaloneBrowserOpen ? 'Hide Chat Browser' : 'Show Chat Browser'}
              onClick={onToggleStandaloneBrowser}
            >
              Browser{standaloneBrowserCount ? ` (${standaloneBrowserCount})` : ''}
            </button>
          )}
          {userTurns.length > 0 && onCreateProjectFromChat && (
            <button
              type="button"
              className="standalone-structured-promote-btn"
              disabled={busy || sending}
              onClick={onCreateProjectFromChat}
            >
              Create project from chat
            </button>
          )}
          {onCloseStandalone && (
            <button
              type="button"
              className="standalone-structured-close-btn"
              aria-label="Close chat"
              title="Back to workspace"
              onClick={onCloseStandalone}
            >
              ×
            </button>
          )}
        </div>
      )}
      {!standalone && showParentBackBar && <SubagentBackButton key={threadPart('back')} sessionId={sessionId} variant="bar" />}
      {findOpen && <FindBar key={findSeed.id} initialQuery={findSeed.query} root={threadEl} revision={items} onClose={() => { setFindOpen(false); setFindSeed((seed) => ({ query: '', id: seed.id })); textareaRef.current?.focus(); }} />}
      <TerminalChatContextMenu
        point={contextMenu}
        commands={agent ? slashCommandsFor(agent) : []}
        agents={otherAgents}
        commandDisabled={!isRunning || (busy && !queueFollowUps)}
        onClose={() => setContextMenu(null)}
        onFind={() => {
          setContextMenu(null);
          void revealAgentChat(sessionId).then(() => {
            openFind();
            requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[aria-label="Find in chat"]')?.focus());
          });
        }}
        onCommand={runContextCommand}
        onHandOff={() => {
          setContextMenu(null);
          requestHandoffPicker(sessionId);
        }}
        copyTextLabel={contextMenu?.copyLabel ?? 'Copy text'}
        canCopyText={Boolean(contextMenu?.copyText)}
        onCopyText={() => {
          const text = contextMenu?.copyText ?? '';
          setContextMenu(null);
          if (!text) return;
          void copyTextToClipboard(text).then(
            () => showToast('Copied text', 'success', 1600),
            () => showToast('Could not copy text', 'error', 3000),
          );
        }}
        onCopyFile={contextMenu?.filePath ? () => void copyChatFile(contextMenu.filePath!) : undefined}
        sendTargets={messagingLinks.map((link) => ({ id: link.id, label: linkLabel(link) }))}
        onSendTo={(id) => {
          const text = contextMenu?.copyText ?? '';
          const link = messagingLinks.find((item) => item.id === id);
          setContextMenu(null);
          if (!text || !link) return;
          void sendToChannel(id, text).then(
            () => showToast(`Sent to ${linkLabel(link)}`, 'success', 2500),
            (error) => showToast(typeof error === 'string' ? error : 'Could not send the message', 'error', 5000),
          );
        }}
        onCopyContext={() => void copyChatContext()}
        onExport={(format) => void exportThisChat(format)}
      />
      <ComposerContextMenu
        point={composerMenu}
        textareaRef={textareaRef}
        value={draft}
        disabled={!isRunning}
        onChange={(nextValue, nextCaret) => {
          if (lastResponse && dismissedSuggestion !== lastResponse.id) setDismissedSuggestion(lastResponse.id);
          setDraft(nextValue);
          const trackCaret = nextValue.includes('@') || (agent === 'codex' && nextValue.includes('$'));
          if (trackCaret) setCaret(nextCaret);
          else if (caret !== 0) setCaret(0);
          if (historyAt != null && nextValue !== prompts[historyAt]) setHistoryAt(null);
        }}
        onPasteImage={async (image) => {
          const png = await rgbaToPngBytes(image.bytes, image.width, image.height);
          if (!png) return;
          try {
            const name = `pasted-image-${Date.now()}.png`;
            const path = await invoke<string>('save_pasted_image', { name, data: Array.from(png) });
            const url = URL.createObjectURL(new Blob([new Uint8Array(png)], { type: 'image/png' }));
            addAttachment({ path, name, preview: url, revoke: url });
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
        onClose={() => setComposerMenu(null)}
      />
      {hoverLink && linkPreviews && (
        <LinkHoverCard url={hoverLink.url} rect={hoverLink.rect} onEnter={keepHoverCard} onLeave={() => onLinkHover(hoverLink.url, null)} />
      )}
      {!newThread && <SelectionQuote key={threadPart('quote')} container={scrollEl} onQuote={quoteIntoComposer} onAsk={structuredMode && !arenaLabel ? (text, question) => void askInSideChat(text, question) : undefined} />}
      <ChatScroller
        key={threadPart('timeline')}
        handle={scrollerRef}
        viewportRef={setScrollEl}
        contentRef={setThreadEl}
        onAway={onAway}
        hold={turnHeld}
        placeKey={structuredMode ? savedThreadId : undefined}
        structured={structuredMode}
        unread={unread}
        needsYou={Boolean((structuredState?.approvals.length ?? 0) > 0 || asking?.questions || textAsk || structuredRecord?.awaitingAnswer)}
        before={<MessageRail scroller={scrollEl} turns={userTurns} revision={items} onJump={(id) => scrollerRef.current?.toRow(userRowId(id))} />}
      >
          {truncated && <ChatItem rowId="truncated"><div className="terminal-chat-notice">Earlier messages are in the terminal history</div></ChatItem>}
          {sideParent && (
            <ChatItem rowId="side-parent-summary">
              <SideParentSummaryCard summary={sideParent} />
            </ChatItem>
          )}
          {structuredRecord?.side && empty && !busy && !connecting && (
            <ChatItem rowId="side-empty-hint">
              <div className="terminal-chat-notice">Ask a question about this chat. The main chat keeps working.</div>
            </ChatItem>
          )}
          {!loaded && !connecting && !newThread && <ChatItem rowId="loading"><div className="terminal-chat-loading"><Dots /></div></ChatItem>}
          {(newThread ? isRunning || structuredMode : Boolean(arenaLabel) && empty && isRunning && !forkedChatSessions.has(sessionId)) && (
            <ChatItem rowId="empty">
              <div className="tcr-empty">
                <h2 className="tcr-empty-heading">{standalone || !projectDisplayName ? 'What should we work on?' : `What should we build in ${projectDisplayName}?`}</h2>
                {suggestedPrompts && !structuredMode && <SuggestedPrompts onPick={(text) => { setDraft(text); requestAnimationFrame(() => textareaRef.current?.focus()); }} />}
              </div>
            </ChatItem>
          )}
          {/* Answered before the first row shown here (or its row is gone). */}
          {receiptsByBlock.has(-1) && <ChatItem rowId="early-answers"><AnswerReceipts receipts={receiptsByBlock.get(-1)} /></ChatItem>}
          {spawnsByBlock.has(-1) && (
            <ChatItem rowId="early-spawns">
              <SubagentSpawnReceipts
                receipts={spawnsByBlock.get(-1)}
                agent={structuredAgent ?? undefined}
                sessionId={sessionId}
                subagents={structuredRecord?.subagents}
              />
            </ChatItem>
          )}
          {threadRows}
          {liveScreen && (
            <ChatItem rowId="live-screen">
              <LiveScreenCard
                key={liveScreen.sentId}
                sessionId={sessionId}
                live={liveScreen}
                agentLabel={agentLabel}
                onClose={(output) => {
                  if (output) setSentCommands((list) => list.map((c) => (c.id === liveScreen.sentId ? { ...c, output } : c)));
                  setLiveScreen(sessionId, null);
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              />
            </ChatItem>
          )}
          {/* An agent starting in the background adds no row; one with a message waiting does. */}
          {(busy || (connecting && visiblePending.length > 0) || (turnHeld && isRunning)) && !relaunching && !screenPrompt && (
            <ChatItem rowId="status">
              <ChatStatus
                phase={structuredState?.approvals.length ? 'waiting' : connecting ? 'connecting' : 'thinking'}
                agent={agentPreset}
                agentLabel={agentLabel}
                resuming={items.length > 0}
                hidden={!active || stepRunning || replying}
              />
            </ChatItem>
          )}
      </ChatScroller>
      <div ref={dockRef} className="terminal-chat-dock">
        <Fragment key={threadPart('cards')}>
        {showTodos && todos && <TodoDock todos={todos} busy={busy} />}
        {structuredMode && structuredAgent && (
          <BackgroundTasks
            tasks={structuredState?.backgroundTasks}
            outputFor={(task) => structuredState?.items.find((item) => item.id === task.id)?.toolOutput}
            onViewInTerminal={(task) => {
              void openBackgroundTaskInTerminal({
                chatSessionId: sessionId,
                agent: structuredAgent,
                task,
                cwd: root ?? cwd,
                savedThreadId: recordId ?? null,
                standalone,
              });
            }}
          />
        )}
        {usageLimit && (
          <UsageLimitRow
            limit={usageLimit}
            autoContinue={autoContinue}
            onToggleAuto={(on) => chatUsageAutoContinue.set(on)}
            onContinue={() => { continuedLimits.add(usageLimit.id); void deliver('Continue where you left off.', []); }}
          />
        )}
        {queue.length > 0 && (
          <QueueCards
            queue={queue}
            onEdit={(id, text) => updateQueued(sessionId, id, text)}
            onDelete={(id) => removeQueued(sessionId, id)}
            onMove={(id, delta) => moveQueued(sessionId, id, delta)}
            onSendNow={sendQueuedNow}
            paused={queuePaused}
            onResume={() => setResumedError(turnError)}
          />
        )}
        {!structuredMode && commandInTerminal && !screenPrompt && (
          <div className="tcr-command-notice" role="status">
            <span><code>{commandInTerminal}</code> {opensInTerminal(agent ?? 'claude', commandInTerminal) ? 'opened a screen' : 'showed its answer'} in {agentLabel}'s terminal, not in the conversation.</span>
            <button type="button" className="tcr-link-btn" onClick={() => { setCommandInTerminal(null); openTerminalView(); }}>Open terminal</button>
            <button type="button" className="tcr-link-btn" aria-label="Dismiss" onClick={() => setCommandInTerminal(null)}>Dismiss</button>
          </div>
        )}
        {screenPrompt && !liveScreen && (
          <PromptCard
            prompt={screenPrompt}
            agentLabel={agentLabel}
            answering={answering}
            onAnswer={(index, text) => void answerPrompt(index, text)}
            onDismiss={() => dismissScreenPrompt(sessionId)}
            onOpenTerminal={openTerminalView}
          />
        )}
        {uncertainSend && (
          <div className="tcr-command-notice" role="alert">
            <span>This message may not have reached {agentLabel} when the app closed:</span>
            <span className="tcr-uncertain-text">{uncertainSend}</span>
            <button type="button" className="tcr-link-btn" onClick={() => { const text = uncertainSend; setUncertainSend(null); void deliver(text, []); }}>Send again</button>
            <button type="button" className="tcr-link-btn" onClick={() => setUncertainSend(null)}>Dismiss</button>
          </div>
        )}
        {structuredMode && error && looksLikeAuthError(error) && (
          <SignInNotice
            onSignIn={canSignIn ? () => void runAgentSignIn({
              command: loginCommand, name: agentLabel, accountId: loginAccount,
            }) : undefined}
            label={agentLabel}
            onOpenTerminal={openTerminalView}
            onRetry={reconnectChat}
          />
        )}
        {structuredMode && !busy && structuredState?.stoppedTurn && !error && structuredState.stoppedTurn.at !== dismissedStoppedAt && (
          <StoppedTurnNotice
            label={agentLabel}
            stopped={structuredState.stoppedTurn}
            resuming={resumingTurn}
            onResume={() => void resumeChatTurn()}
            onDismiss={() => setDismissedStoppedAt(structuredState.stoppedTurn?.at ?? null)}
          />
        )}
        {error && (
          <div className="terminal-chat-error" role="alert">
            <span>{error}</span>
            {structuredMode && !busy && structuredState?.stoppedTurn && !looksLikeAuthError(error) && (
              <button
                type="button"
                disabled={resumingTurn}
                onClick={() => void resumeChatTurn()}
              >
                {resumingTurn ? 'Resuming…' : 'Resume turn'}
              </button>
            )}
            {structuredMode && (structuredState?.status === 'failed' || structuredState?.status === 'closed' || !structuredState) && (
              <button
                type="button"
                onClick={reconnectChat}
              >
                Reconnect
              </button>
            )}
            <button type="button" onClick={openTerminalView}>Open terminal</button>
          </div>
        )}
        {structuredMode && <GoalPanel sessionId={sessionId} onCommand={(command) => void runSlashCommand(command)} />}
        {/* What the agent is stopped on sits right above the composer, where it
            stays in view however far the thread is scrolled. */}
        {structuredState?.approvals.filter((approval) => !approval.questions).map((approval) => (
          <PermissionCard
            key={String(approval.requestId)}
            approval={approval}
            agentLabel={agentLabel}
            cwd={root}
            onAnswer={(choice) => answerStructuredCard(approval, choice.decision, choice.optionId, choice.label)}
          />
        ))}
        {asking?.questions && (
          <AskCard
            key={String(asking.requestId)}
            questions={asking.questions}
            keysRef={viewRef}
            onSubmit={(answers) => submitAnswers(asking, answers)}
            onSkip={() => answerStructuredCard(asking, 'decline')}
            onDictate={toggleTerminalTranscription}
          />
        )}
        {!asking?.questions && textAsk && (
          <AskCard
            key={`text-ask-${textAsk.key}`}
            questions={textAsk.questions}
            keysRef={viewRef}
            onSubmit={(answers) => submitTextAskAnswers(textAsk, answers)}
            onSkip={() => {
              dismissTextAsk(textAsk.key);
              const asked = structuredMode ? recordForPane(sessionId) : null;
              if (asked) dismissAwaitingAnswer(asked.id);
              requestAnimationFrame(() => textareaRef.current?.focus());
            }}
            onDictate={toggleTerminalTranscription}
          />
        )}
        {source && threadIds(draft, reachable).map(id => {
          const row = reachable.find(entry => entry.id === id);
          const from = row && !samePlace(source, row) ? projectMap.get(row.projectId ?? '')?.name : null;
          return <small key={id}>Sharing recent messages from {row ? row.title || 'Untitled' : 'an unavailable chat'}{from ? ` in ${from}` : ''}</small>;
        })}
        {availableBots.length > 0 && botIds(draft, availableBots).map(id => {
          const target = availableBots.find(entry => entry.id === id);
          return (
            <small key={`bot-${id}`}>
              Referencing bot {target ? target.name : 'unavailable'}
              {target && (
                <>
                  {' · '}
                  <button type="button" className="terminal-chat-inline-link" onClick={() => openBots(target.id)}>Open bot</button>
                </>
              )}
            </small>
          );
        })}
        </Fragment>
        <div
          ref={composerRef}
          className={`terminal-chat-composer${isRunning ? '' : ' exited'}${dropOver ? ' drop-over' : ''}`}
          onContextMenu={(event) => {
            setContextMenu(null);
            setComposerMenu(openComposerContextPoint(event, textareaRef.current));
          }}
          onDragOver={onComposerDragOver}
          onDragLeave={onComposerDragLeave}
          onDrop={(event) => void onComposerDrop(event)}
        >
          {suggestions.length > 0 && (
            <ComposerMenu
              items={suggestions}
              active={Math.min(menuIndex, suggestions.length - 1)}
              title={slash != null ? `${agentLabel} commands and skills` : dollar ? `${agentLabel} skills` : source ? 'Threads and files' : 'Files and folders'}
              onHover={setMenuIndex}
              onPick={pickSuggestion}
              onOpenFolder={openFolder}
            />
          )}
        {!structuredMode && showKeys && (
            <div className="terminal-chat-keys" role="group" aria-label="Send keys to the terminal">
              <span className="terminal-chat-keys-hint">Answer a prompt in the terminal</span>
              <div className="terminal-chat-keys-row">
                {PROMPT_KEYS.map((k) => (
                  <button key={k.label} type="button" title={k.title} onClick={() => writeToSession(sessionId, k.data)}>
                    {k.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="terminal-chat-attachments">
              {attachments.map((a, index) => (
                <div key={a.id} className="terminal-chat-attachment" title={a.name}>
                  <button
                    type="button"
                    className="terminal-chat-attachment-thumb"
                    aria-label={`Preview ${a.name}`}
                    onClick={() => {
                      if (a.reference) {
                        openPath(a.path);
                        return;
                      }
                      const items = attachments
                        .filter((x): x is Attachment & { preview: string } => Boolean(x.preview))
                        .map((x) => ({ src: x.preview, name: x.name, path: x.path }));
                      const start = items.findIndex((item) => item.src === a.preview);
                      if (start >= 0) setViewer({ images: items, index: start });
                    }}
                  >
                    {a.preview ? <img src={a.preview} alt="" /> : <span className="terminal-chat-attachment-icon">{a.reference ? 'FILE' : 'IMG'}</span>}
                  </button>
                  <button type="button" className="terminal-chat-attachment-remove" aria-label={`Remove ${a.name}`} onClick={() => removeAttachment(a.id)}>
                    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                  </button>
                  {index === 0 && attachments.length > 1 && <span className="terminal-chat-attachment-count">{attachments.length}</span>}
                </div>
              ))}
            </div>
          )}
          <PastedKeyList draft={draft} setDraft={setDraft} />
          <DictationPreview key={threadPart('dictation')} textarea={textareaRef} />
          {/* Its own element per thread: dictation and undo belong to one draft. */}
          <textarea
            key={threadPart('draft')}
            ref={textareaRef}
            className={dictation !== 'idle' ? 'dictation-textarea-live' : undefined}
            data-chat-composer={sessionId}
            aria-label={agentLabel}
            value={draft}
            onPaste={(e) => void onPaste(e)}
            rows={1}
            spellCheck={spellcheck}
            autoCorrect={spellcheck ? 'on' : 'off'}
            placeholder={followUp && !draft ? followUp : isRunning
              ? busy && queueFollowUps ? `Queue a follow-up (${formatShortcutLabel('Ctrl+Enter')} sends it now)` : 'Ask anything. @ files, $ skills, / commands'
              : `${agentLabel} has exited`}
            disabled={!isRunning}
            onChange={(e) => {
              if (lastResponse && dismissedSuggestion !== lastResponse.id) setDismissedSuggestion(lastResponse.id);
              const nextValue = e.target.value;
              setDraft(nextValue);
              const trackCaret = nextValue.includes('@') || (agent === 'codex' && nextValue.includes('$'));
              if (trackCaret) {
                setCaret(e.target.selectionStart ?? nextValue.length);
              } else if (caret !== 0) {
                setCaret(0);
              }
              if (historyAt != null && nextValue !== prompts[historyAt]) setHistoryAt(null);
            }}
            onSelect={(e) => {
              const el = e.target as HTMLTextAreaElement;
              if (el.value.includes('@') || (agent === 'codex' && el.value.includes('$'))) {
                setCaret(el.selectionStart ?? 0);
              }
            }}
            onBlur={() => setMenuDismissed(menuKey)}
            onFocus={() => { setMenuDismissed(null); clearStructuredChatUnread(sessionId); }}
            onKeyDown={onKeyDown}
          />
          <DictationWaveformBar phase={dictation} />
          <div className="terminal-chat-composer-bar">
            <button
              type="button"
              className="terminal-chat-icon-btn"
              title="Attach files (their paths go into the message)"
              aria-label="Attach files"
              disabled={!isRunning}
              onClick={() => void attachFiles()}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m20.5 11.5-8.75 8.75a5.3 5.3 0 0 1-7.5-7.5l9.25-9.25a3.75 3.75 0 0 1 5.3 5.3l-9.25 9.25a2.15 2.15 0 0 1-3.05-3.05l8.55-8.55" /></svg>
            </button>
            {agent && permissionModes.length > 0 && (
              <AccessMenu
                key={threadPart('access')}
                agent={agent}
                modes={permissionModes}
                mode={permissionMode}
                disabled={optionsLocked}
                title={optionsLocked ? 'Change permissions between turns' : 'Permissions'}
                onPick={(mode) => void applyPermission(mode)}
              />
            )}
            {!structuredMode && (
              <button
                type="button"
                className={`terminal-chat-icon-btn user-only${showKeys ? ' active' : ''}`}
                title="Keys for terminal prompts (approvals, pickers)"
                aria-label="Keys for terminal prompts"
                aria-pressed={showKeys}
                onClick={() => setShowKeys((v) => !v)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="6" width="20" height="12" rx="2.5" />
                  <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
                </svg>
              </button>
            )}
            <span className="terminal-chat-bar-spacer" />
            {!arenaLabel && structuredMode && <RemoteControlBadge key={threadPart('remote')} agent={structuredAgent} sessionId={sessionId} state={structuredState} />}
            {!arenaLabel && structuredAgent === 'antigravity' && onOpenTerminal && (
              <PhoneSwitchButton key={threadPart('phone')} agent={structuredAgent} className="terminal-chat-pill" disabled={openTerminalDisabled} onSwitch={onOpenTerminal} />
            )}
            {!arenaLabel && structuredMode && <AgentModeChip mode={structuredState?.mode ?? null} />}
            {context && (
              <ContextRing
                key={threadPart('context')}
                usage={context}
                items={rawItems}
                agentLabel={agentLabel}
                modelLabel={arenaLabel ? null : currentModel?.label ?? currentModelId ?? null}
                compactState={compactEntry}
                canCompact={Boolean(structuredMode && structuredAgent && canBackgroundCompact(structuredAgent, structuredState))}
                working={structuredState?.status === 'working'}
                onCompact={structuredAgent ? () => void startBackgroundCompact(structuredAgent, sessionId) : undefined}
                onCancelCompact={() => cancelQueuedBackgroundCompact(sessionId)}
              />
            )}
            {/* A grid project chat stays on its own agent; standalone and project list chats pick one. */}
            {arenaLabel ? null : canSwitchAgent && structuredAgent ? (
              <StructuredAgentModelPicker
                key={threadPart('model')}
                activeAgent={structuredAgent}
                activeModel={currentModel?.id ?? currentModelId ?? null}
                activeLabel={currentModel?.label ?? null}
                activeEffort={currentEffort ?? null}
                liveState={structuredState}
                cwd={root}
                toggles={modelToggles}
                disabled={optionsLocked}
                applying={relaunching}
                error={settingError}
                onSelect={(nextAgent, nextModel, nextEffort) => {
                  applyStructuredSelection(nextAgent, nextModel, nextEffort);
                }}
                onSelectTerminal={onSelectTerminalAgent ? (command, model, effort) => {
                  void onSelectTerminalAgent(command, model, effort);
                } : undefined}
                onToggle={(id, on) => void applyToggle(id, on)}
              />
            ) : (
              <ModelMenu
                key={threadPart('model')}
                modelLabel={modelLabel}
                effortLabel={currentEffort ? shortEffort(currentEffort) : null}
                title={catalogNote ?? (modelApply.kind === 'none'
                  ? `${agentLabel} can't switch models mid-session`
                  : optionsLocked ? 'Change the model between turns'
                    : modelApply.kind === 'picker' ? `Choose the model and reasoning in ${agentLabel}'s own picker`
                      : modelApply.kind === 'relaunch' ? `${agentLabel} restarts on this conversation with the new model`
                        : 'Model and reasoning')}
                disabled={modelApply.kind === 'none' || optionsLocked}
                applying={relaunching}
                error={settingError}
                onPicker={modelApply.kind === 'picker' ? () => void applyOption(modelApply, null, 'model') : undefined}
                models={menuModels.filter((m) => m.supported !== false).map((m) => ({ value: m.id, label: m.label, hint: m.description }))}
                model={currentModel?.id ?? null}
                onModel={(value) => void applyOption(modelApply, value, 'model')}
                // Codex's Ultra has its own button below, so it is left out of this row.
                efforts={effortApply.kind !== 'none'
                  ? efforts
                    .filter((e) => String(e) !== 'ultra' || !modelToggles.some((t) => t.id === 'ultra'))
                    .map((e) => ({ value: e, label: shortEffort(e) }))
                  : []}
                effort={currentEffort}
                onEffort={(value) => void applyOption(effortApply, value, 'effort')}
                toggles={modelToggles}
                onToggle={(id, on) => void applyToggle(id, on)}
              />
            )}
            <button
              type="button"
              className={`terminal-chat-icon-btn${dictating ? ' recording' : ''}`}
              title={(() => {
                const key = formatShortcutLabel(findShortcutKeys(useSettingsStore.getState().userShortcuts, 'transcribeToTerminal'));
                return dictating ? `Stop dictation (${key})` : `Dictate (${key})`;
              })()}
              aria-label={dictating ? 'Stop dictation' : 'Dictate'}
              aria-pressed={dictating}
              disabled={!isRunning}
              onClick={dictate}
            >
              <DictationIcon phase={dictation} />
            </button>
            <LiveAgentVoice
              key={sessionId}
              disabled={!isRunning}
              historyContext={{
                projectName: standalone
                  ? (standaloneFolderLabel || 'No Project')
                  : (root?.replace(/\\/g, '/').split('/').filter(Boolean).pop() || agentLabel),
              }}
              agentState={{
                busy,
                waitingForApproval: Boolean(structuredState?.approvals.length),
                reply: [...items].reverse().find((item) => item.kind === 'assistant')?.text.slice(-60000) ?? '',
                currentActivity: (() => {
                  const runningTool = [...items].reverse().find((item) => item.kind === 'tool' && item.toolStatus === 'running');
                  if (runningTool) return `Running ${runningTool.toolName || 'tool'}: ${runningTool.text || ''}`.trim();
                  if (structuredState?.error) return `Error: ${structuredState.error}`;
                  return undefined;
                })(),
                approvalSummary: structuredState?.approvals[0]
                  ? [structuredState.approvals[0].title, structuredState.approvals[0].detail].filter(Boolean).join(' — ')
                  : undefined,
                recentContext: items
                  .filter((item) => (item.kind === 'user' || item.kind === 'assistant') && item.text.trim())
                  .slice(-6)
                  .map((item) => `${item.kind === 'user' ? 'User' : 'Agent'}: ${item.text.trim().slice(0, 400)}`)
                  .join('\n') || undefined,
              }}
              onSend={async (text) => {
                if (!isRunning) throw new Error('This agent session is unavailable.');
                if (busy || sending || structuredState?.approvals.length || queue.length) {
                  enqueue(sessionId, text, []);
                  return 'Queued in chat for the next available turn.';
                }
                await deliver(text, []);
                return 'Sent to the agent. Check agent_status for progress.';
              }}
              onApproval={structuredMode ? (decision) => {
                const card = structuredState?.approvals.find((approval) => !approval.questions);
                if (!card) return structuredState?.approvals.length
                  ? 'The agent is asking a question, not a permission. The user must answer it in chat.'
                  : 'There is no pending permission request.';
                const allow = decision === 'approve';
                const option = card.options?.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'));
                if (card.options?.length && !option) return 'This request has no one-time answer. The user must choose in chat.';
                answerStructuredCard(card, allow ? 'accept' : 'decline', option?.id, option?.label);
                return allow ? `Allowed once: ${card.title}` : `Denied: ${card.title}`;
              } : undefined}
              onStop={() => {
                if (!busy) return 'The agent is not currently running.';
                stop();
                return 'Stopped the current agent turn.';
              }}
            />
            {busy && !draft.trim() ? (
              <button type="button" className="terminal-chat-send stop" title="Stop (Esc)" aria-label="Stop" onClick={stop}>
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2.2" fill="currentColor" /></svg>
              </button>
            ) : (
              <button
                type="button"
                className="terminal-chat-send"
                title={canQueueNow ? 'Queue follow-up (Enter)' : 'Send (Enter)'}
                aria-label={canQueueNow ? 'Queue follow-up' : 'Send'}
                disabled={!canSend}
                onClick={() => void send()}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 12.5V3.5M4 7.5 8 3.5 12 7.5" />
                </svg>
              </button>
            )}
          </div>
        </div>
        {viewer && (
          <ImageViewer
            images={viewer.images}
            startIndex={viewer.index}
            projectRoot={root}
            onClose={() => setViewer(null)}
            onSaveAnnotation={
              viewer.images.some((img) => attachments.some((a) => a.preview === img.src || (img.path && a.path === img.path)))
                ? async (target, pngBytes) => {
                    const { path: savedPath, blobUrl } = await persistAnnotatedPng(pngBytes);
                    setAttachments((list) =>
                      list.map((entry) => {
                        if (entry.preview !== target.src && !(target.path && entry.path === target.path)) return entry;
                        if (entry.revoke) URL.revokeObjectURL(entry.revoke);
                        return { ...entry, path: savedPath, preview: blobUrl, revoke: blobUrl };
                      }),
                    );
                    setViewer((current) =>
                      current
                        ? {
                            ...current,
                            images: current.images.map((entry) =>
                              entry.src === target.src || (target.path && entry.path === target.path)
                                ? { ...entry, src: blobUrl, path: savedPath }
                                : entry,
                            ),
                          }
                        : null,
                    );
                  }
                : undefined
            }
          />
        )}
        <Fragment key={threadPart('bar')}>{newThread ? newThreadBar : threadBar}</Fragment>
        {!hideContextLine && (
        <div className="terminal-chat-context-line">
          {/* Outside a project there is no checkout: just the folder, to open.
              An unstarted chat has none yet. */}
          {standalone && folderName && root !== '.' && (
            <button type="button" className="terminal-chat-folder-btn" title={`Open ${root}`} onClick={onRevealFolder}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
              {/* Chats made before folders were named have only an id. */}
              <span>{standaloneFolderLabel || 'Chat files'}</span>
            </button>
          )}
          {!standalone && projectDisplayName && (
            <span title={root ?? undefined}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
              {projectDisplayName}
              <em>· {worktree ? 'Worktree' : 'Main checkout'}</em>
            </span>
          )}
          {worktree?.branch && (
            <span className="branch">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7v10M18 10c0 4-6 3-12 7" /></svg>
              {worktree.branch}
            </span>
          )}
        </div>
        )}
      </div>
    </div>
    </RichContext.Provider>
    </ChatLinkOpenerContext.Provider>
  );
}

/** The `<sigil>word` being typed at the caret, at a word start. */
export function tokenAt(draft: string, caret: number, sigil: string): { start: number; query: string } | null {
  const before = draft.slice(0, caret);
  const escaped = sigil.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|\\s)${escaped}([\\w:.-]*)$`).exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

/** Names containing `query`, those starting with it first, then in their own order. */
export function rankByName<T>(list: T[], query: string, name: (item: T) => string): T[] {
  const q = query.toLowerCase();
  return list
    .map((item) => ({ item, n: name(item).toLowerCase() }))
    .filter(({ n }) => n.includes(q))
    .sort((a, b) => Number(!a.n.startsWith(q)) - Number(!b.n.startsWith(q)))
    .map(({ item }) => item);
}

const skillCache = new Map<string, { at: number; list: ChatSkillEntry[]; live?: boolean }>();

export function peekSkills(agent: string, root: string): ChatSkillEntry[] {
  return skillCache.get(`${agent}|${root}`)?.list ?? [];
}

/**
 * The skills and custom commands an agent loads for `root`. Claude Code (and
 * OpenClaude) are asked for their live list, the way Orca does it, which also
 * carries plugin skills and built-ins; the folder scan is the fallback and the
 * source for every other agent. Claude's answer takes a few seconds, so it is
 * cached for five minutes; a folder scan for fifteen seconds.
 */
export async function loadSkills(agent: string, root: string): Promise<ChatSkillEntry[]> {
  const key = `${agent}|${root}`;
  const cached = skillCache.get(key);
  const live = agent === 'claude' || agent === 'openclaude';
  if (cached && Date.now() - cached.at < (live && cached.live ? 300_000 : 15_000)) return cached.list;
  let pending = skillLoads.get(key);
  if (!pending) {
    pending = (async () => {
      if (live) {
        try {
          const list = await invoke<ChatSkillEntry[]>('chat_claude_commands', { cwd: root, command: agent });
          if (list.length) {
            const all = await withOtherAgents(list, agent, root);
            skillCache.set(key, { at: Date.now(), list: all, live: true });
            return all;
          }
        } catch {
          // Fall back to reading the skill folders.
        }
      }
      try {
        const list = await withOtherAgents(await invoke<ChatSkillEntry[]>('chat_list_skills', { agent, cwd: root }), agent, root);
        skillCache.set(key, { at: Date.now(), list, live: false });
        return list;
      } catch {
        return cached?.list ?? [];
      }
    })().finally(() => skillLoads.delete(key));
    skillLoads.set(key, pending);
  }
  return pending;
}

/** An agent's own list, then what only other agents have. */
async function withOtherAgents(own: ChatSkillEntry[], agent: string, root: string): Promise<ChatSkillEntry[]> {
  const others = await invoke<ChatSkillEntry[]>('chat_other_agent_skills', { agent, cwd: root }).catch(() => null);
  const names = new Set(own.map((skill) => skill.name.toLowerCase()));
  return [...own, ...(others ?? []).filter((skill) => !names.has(skill.name.toLowerCase()))];
}

const skillLoads = new Map<string, Promise<ChatSkillEntry[]>>();

/** The app's UI text size, which the chat follows until its own size is set. */
function appFontSize(): number {
  if (typeof document === 'undefined') return 14;
  return Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-font-size')) || 14);
}

/**
 * Settings > Chat > Contrast. Below 100 text fades toward the background;
 * above it, toward pure white (dark themes) or black (light themes).
 */
export function contrastVars(contrast: number, matchTerminal: boolean): Record<string, string> {
  if (contrast === 100) return {};
  const isLightMode = typeof document !== 'undefined' && document.documentElement.classList.contains('light-theme');
  const lightText = matchTerminal
    ? !isLightMode
    : isLightColor(typeof document === 'undefined'
      ? '#fff'
      : getComputedStyle(document.documentElement).getPropertyValue('--text-primary'));
  const extreme = lightText ? '#ffffff' : '#000000';
  const mix = (base: string) => (contrast < 100
    ? `color-mix(in srgb, var(${base}) ${contrast}%, transparent)`
    : `color-mix(in srgb, var(${base}), ${extreme} ${Math.round((contrast - 100) * 2.6)}%)`);
  return {
    '--tc-base-ink': 'var(--text-primary)',
    '--tc-base-muted': 'var(--text-muted)',
    '--tc-ink': mix('--tc-base-ink'),
    '--tc-ink-muted': mix('--tc-base-muted'),
  };
}

function isLightColor(value: string): boolean {
  const v = value.trim();
  let r = 255;
  let g = 255;
  let b = 255;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  const rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(v);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else if (rgb) {
    [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}

/** `on`, staying true until it has been off for `ms`. */
function useLinger(thread: ThreadScope, on: boolean, ms: number): boolean {
  const [lingering, setLingering] = useThreadState(thread, on);
  useEffect(() => {
    if (on) { setLingering(true); return undefined; }
    const timer = setTimeout(() => setLingering(false), ms);
    return () => clearTimeout(timer);
  }, [thread, on, ms]);
  return on || lingering;
}

/**
 * `held`, let go one paint later so a finished turn folds in place: someone who
 * scrolled up keeps the row they were reading, or lands on the "Worked for …"
 * line when that row was one of the steps.
 */
function useFoldInPlace(thread: ThreadScope, held: boolean, away: React.RefObject<boolean>, viewport: HTMLElement | null): boolean {
  const [shown, setShown] = useThreadState(thread, held);
  const spot = useThreadRef<{ rows: HTMLElement[]; index: number; offset: number } | null>(thread, null);
  useLayoutEffect(() => {
    if (shown === held) return;
    spot.current = null;
    if (!held && away.current && viewport?.clientHeight) {
      const top = viewport.getBoundingClientRect().top;
      const rows = Array.from(viewport.querySelectorAll<HTMLElement>('.tcs-item'));
      const index = rows.findIndex((row) => row.getBoundingClientRect().bottom > top + 1);
      if (index >= 0) spot.current = { rows, index, offset: rows[index].getBoundingClientRect().top - top };
    }
    setShown(held);
  }, [thread, held, shown, away, viewport]);
  useLayoutEffect(() => {
    const from = spot.current;
    if (shown || !from || !viewport) return;
    spot.current = null;
    let index = from.index;
    while (index >= 0 && !from.rows[index].isConnected) index -= 1;
    if (index < 0) return;
    const offset = index === from.index ? from.offset : 0;
    viewport.scrollTop += from.rows[index].getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
  }, [thread, shown, viewport]);
  return held || shown;
}

/** True while `mark` keeps changing; false once it has stood still for a moment (or is null). */
function useGrowing(thread: ThreadScope, mark: string | null): boolean {
  const [settled, setSettled] = useThreadState<string | null>(thread, null);
  useEffect(() => {
    if (mark == null) return undefined;
    const timer = setTimeout(() => setSettled(mark), 1500);
    return () => clearTimeout(timer);
  }, [thread, mark]);
  return mark != null && mark !== settled;
}

function blockKey(block: Block): string {
  return block.type === 'activity' ? block.id : block.item.id;
}

const CLAUDE_EFFORTS: ChatReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Claude Code's model aliases (always the latest of each family), for when no live list is available. */
const CLAUDE_ALIAS_MODELS: AgentProviderModel[] = [
  { id: 'opus', label: 'Opus', description: 'Most capable, for complex work' },
  { id: 'sonnet', label: 'Sonnet', description: 'Fast and capable for everyday tasks' },
  { id: 'haiku', label: 'Haiku', description: 'Fastest, for quick answers' },
];

function effortLabel(value: string): string {
  return REASONING_LABELS[value as ChatReasoningEffort] ?? value.charAt(0).toUpperCase() + value.slice(1);
}

/** Transcript ids carry versions and vendor prefixes the catalogue may not ("claude-opus-5-5" vs "opus"). */
function sameModel(a: string, b: string): boolean {
  // OpenCode ids name their provider ("abacus/claude-opus-4-5"); the same
  // model under another provider is a different pick.
  if (a.includes('/') && b.includes('/')) return a.toLowerCase() === b.toLowerCase();
  const norm = (v: string) => v.toLowerCase().replace(/\[1m\]$/, '').replace(/^.*\//, '');
  const x = norm(a);
  const y = norm(b);
  if (x === y || x.startsWith(`${y}-`) || y.startsWith(`${x}-`)) return true;
  // A Claude family alias ("opus") names the latest model of that family.
  const family = (alias: string, id: string) => /^(opus|sonnet|haiku)$/.test(alias) && new RegExp(`(^|-)${alias}(-|$)`).test(id);
  return family(x, y) || family(y, x);
}

/** "claude-opus-5-5" → "Opus 5.5", "gpt-6-luna" → "Gpt 6 Luna". */
function prettyModel(id: string): string {
  const bare = id.replace(/^.*\//, '');
  // OpenAI names read as written: "gpt-6-luna" → "GPT-6-Luna".
  if (/^(gpt|o\d)/i.test(bare)) {
    return bare.split('-').map((part, i) => (i === 0 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1))).join('-');
  }
  const parts = id.replace(/^.*\//, '').replace(/^claude-/, '').replace(/\[1m\]$/i, '').split('-');
  let out = '';
  parts.forEach((part, i) => {
    const joinsVersion = /^\d+$/.test(part) && /^\d+$/.test(parts[i - 1] ?? '');
    out += joinsVersion ? `.${part}` : `${i ? ' ' : ''}${part.charAt(0).toUpperCase()}${part.slice(1)}`;
  });
  return out;
}

function isChatPermission(value: string | null): value is ChatPermissionMode {
  return value === 'ask' || value === 'accept-edits' || value === 'auto' || value === 'full-access';
}

export function shortEffort(value: string): string {
  const short: Record<string, string> = { minimal: 'Min', low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' };
  return short[value] ?? effortLabel(value);
}

type MenuOption = { value: string; label: string; hint?: string };

/** Close a popover on outside click or Escape. */
function useDismiss(open: boolean, setOpen: (v: boolean) => void, rootRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, setOpen, rootRef]);
}

function PermissionIcon({ mode }: { mode: ChatPermissionMode }) {
  const common = { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (mode === 'ask') {
    return <svg {...common}><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5V4a1.5 1.5 0 0 1 3 0v8M14 11.5V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.6-2.2L3 16.5a1.6 1.6 0 0 1 2.4-2.1L8 17" /></svg>;
  }
  if (mode === 'accept-edits') {
    return <svg {...common}><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
  }
  if (mode === 'auto') {
    return <svg {...common}><path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3z" /><path d="m9 12 2 2 4-4" /></svg>;
  }
  return <svg {...common}><path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3z" /><path d="M12 8v4M12 16h.01" /></svg>;
}

/**
 * The permission pill and its menu (Orca's modes and copy). A pick restarts the
 * CLI in its terminal with the new flags and resumes the same conversation.
 */
function AccessMenu({
  agent,
  modes,
  mode,
  disabled,
  title,
  onPick,
}: {
  agent: NonNullable<ReturnType<typeof transcriptAgentFor>>;
  modes: ChatPermissionMode[];
  mode: ChatPermissionMode;
  disabled: boolean;
  title: string;
  onPick: (mode: ChatPermissionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(open, setOpen, rootRef);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  // Keep scrolling firm: prevent wheel events from escaping and bouncing the chat behind it.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;

    const onWheel = (e: WheelEvent) => {
      e.stopPropagation();
      // Block horizontal wheel gestures completely so it never scrolls left or right
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        return;
      }
      const isAtTop = menu.scrollTop <= 0 && e.deltaY < 0;
      const isAtBottom = menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 1 && e.deltaY > 0;
      if (isAtTop || isAtBottom || menu.scrollHeight <= menu.clientHeight) {
        e.preventDefault();
      }
    };

    menu.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      menu.removeEventListener('wheel', onWheel);
    };
  }, [open]);

  return (
    <div className="terminal-chat-option" ref={rootRef}>
      <button
        type="button"
        className={`terminal-chat-pill access user-only${mode === 'full-access' ? ' full' : ''}${open ? ' open' : ''}`}
        title={title}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <PermissionIcon mode={mode} />
        <span className="terminal-chat-pill-label">{PERMISSION_MODE_COPY[mode].label}</span>
        <svg className="terminal-chat-pill-caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="terminal-chat-menu access user-only" role="menu" ref={menuRef}>
          {modes.map((value) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              aria-checked={value === mode}
              className={`terminal-chat-access-item${value === mode ? ' selected' : ''}${value === 'full-access' ? ' full' : ''}`}
              onClick={() => {
                setOpen(false);
                if (value !== mode) onPick(value);
              }}
            >
              <span className="terminal-chat-access-bullet" aria-hidden="true" />
              <span className="terminal-chat-access-icon"><PermissionIcon mode={value} /></span>
              <span className="terminal-chat-menu-text">
                <span className="terminal-chat-menu-label">{PERMISSION_MODE_COPY[value].label}</span>
                <span className="terminal-chat-access-desc">{permissionDescription(agent, value)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}


/**
 * The composer's model pill: search, the leading models, "More models (n)",
 * and the effort levels along the bottom, as Orca and T3 Code draw it.
 */
export function ModelMenu({
  modelLabel,
  effortLabel: effortText,
  title,
  disabled,
  models,
  model,
  onModel,
  efforts,
  effort,
  onEffort,
  toggles = [],
  onToggle,
  applying = false,
  error = null,
  onPicker,
}: {
  /** On/off switches under the list (Fast mode, Ultracode). */
  toggles?: (ModelToggleSpec & { on: boolean })[];
  onToggle?: (id: ModelToggleId, on: boolean) => void;
  modelLabel: string;
  effortLabel: string | null;
  title: string;
  disabled?: boolean;
  /** A change is on its way to the CLI. */
  applying?: boolean;
  /** Why the last change didn't apply. */
  error?: string | null;
  /** The CLI picks in its own picker: the pill opens that instead of a list. */
  onPicker?: () => void;
  models: MenuOption[];
  model: string | null;
  onModel: (value: string) => void;
  efforts: MenuOption[];
  effort: string | null;
  onEffort: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const popoverStyle = usePopoverLayout({
    open,
    anchorRef: rootRef,
    preferredWidth: 380,
    minWidth: 200,
    preferredHeight: 360,
    align: 'right',
    gap: 8,
    margin: 8,
  });

  useDismiss(open, setOpen, rootRef);
  useEffect(() => { if (disabled && !applying) setOpen(false); }, [disabled, applying]);
  useEffect(() => {
    if (!open) return;
    setQuery('');
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
      // Bring the current model into view inside the list without moving the window or chat history.
      const list = listRef.current;
      const selected = list?.querySelector<HTMLElement>('.terminal-chat-menu-item.selected');
      if (list && selected) {
        const itemTop = selected.offsetTop;
        const itemHeight = selected.offsetHeight;
        if (itemTop < list.scrollTop) {
          list.scrollTop = itemTop;
        } else if (itemTop + itemHeight > list.scrollTop + list.clientHeight) {
          list.scrollTop = itemTop + itemHeight - list.clientHeight;
        }
      }
    });
  }, [open]);

  // Prevent wheel events from escaping and scrolling the chat background,
  // and completely block horizontal trackpad/wheel gestures.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;

    const onWheel = (e: WheelEvent) => {
      e.stopPropagation();
      // Block horizontal wheel / trackpad gestures completely so it never scrolls left or right
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        return;
      }
      const list = listRef.current;
      if (!list) {
        e.preventDefault();
        return;
      }
      const isInsideList = list.contains(e.target as Node);
      if (!isInsideList) {
        list.scrollTop += e.deltaY;
        e.preventDefault();
        return;
      }
      const isAtTop = list.scrollTop <= 0 && e.deltaY < 0;
      const isAtBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1 && e.deltaY > 0;
      if (isAtTop || isAtBottom || list.scrollHeight <= list.clientHeight) {
        e.preventDefault();
      }
    };

    menu.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      menu.removeEventListener('wheel', onWheel);
    };
  }, [open]);

  // Picking never closes the menu, so a model and its reasoning level can be
  // set in one visit; clicking the chat closes it.
  const handlePickModel = useCallback((value: string) => {
    if (value !== model) onModel(value);
  }, [model, onModel]);

  const handlePickEffort = useCallback((value: string) => {
    if (value !== effort) onEffort(value);
  }, [effort, onEffort]);

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? models.filter((m) => `${m.label} ${m.value} ${m.hint ?? ''}`.toLowerCase().includes(needle))
    : models;
  // Firm: the list keeps the CLI's order and a fixed height, and only scrolls vertically.
  const visible = matches;
  const hasMenu = models.length > 0 || efforts.length > 0 || toggles.length > 0;
  // Codex's picker owns its model and reasoning; its switches still need this menu.
  const usesPicker = Boolean(onPicker) && toggles.length === 0;

  // Single-line models without hints are ~36px; models with hints are ~52px.
  // Sized from the whole list, not the search results, so typing never resizes or bounces the menu.
  const hasHints = useMemo(() => models.some((m) => Boolean(m.hint)), [models]);
  const rowHeight = hasHints ? 52 : 36;
  const gap = 2;
  const maxRows = hasHints ? 5 : 6;
  const visibleRows = Math.min(models.length, maxRows);
  const listHeight = visibleRows > 0 ? (visibleRows * rowHeight + Math.max(0, visibleRows - 1) * gap + 4) : 40;

  return (
    <div className="terminal-chat-option" ref={rootRef}>
      <button
        type="button"
        className={`terminal-chat-pill model${open ? ' open' : ''}${applying ? ' applying' : ''}`}
        title={error ?? title}
        disabled={disabled || applying}
        aria-haspopup={usesPicker ? 'dialog' : 'menu'}
        aria-expanded={usesPicker ? undefined : open}
        aria-busy={applying}
        onClick={() => {
          if (usesPicker) onPicker?.();
          else if (hasMenu) setOpen((v) => !v);
        }}
      >
        <span className="terminal-chat-pill-label">{modelLabel}</span>
        {effortText && <span className="terminal-chat-pill-effort">{effortText}</span>}
        {toggles.filter((t) => t.on && !(t.label === 'Ultra' && effortText)).map((t) => (
          <span key={t.id} className="terminal-chat-pill-effort">{t.label}</span>
        ))}
        <svg className="terminal-chat-pill-caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {error && !open && <span className="terminal-chat-pill-error" role="status">{error}</span>}
      {open && (
        <div className="terminal-chat-menu right model" role="menu" ref={menuRef} style={popoverStyle}>
          {onPicker && (
            <button
              type="button"
              role="menuitem"
              className="terminal-chat-menu-item"
              onClick={() => { setOpen(false); onPicker(); }}
            >
              <span className="terminal-chat-menu-text">
                <span className="terminal-chat-menu-label">Choose model and reasoning…</span>
                <span className="terminal-chat-menu-hint">Opens the CLI's own picker</span>
              </span>
            </button>
          )}
          {!onPicker && models.length > 0 && (
            <>
              <label className="terminal-chat-model-search">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <input
                  ref={searchRef}
                  value={query}
                  placeholder="Search models..."
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' && visible[0]) {
                      handlePickModel(visible[0].value);
                    }
                  }}
                />
              </label>
              <div
                className="terminal-chat-model-list"
                ref={listRef}
                style={{ height: `${listHeight}px` }}
                onScroll={(e) => {
                  if ((e.currentTarget as HTMLDivElement).scrollLeft !== 0) {
                    (e.currentTarget as HTMLDivElement).scrollLeft = 0;
                  }
                }}
              >
                {visible.map((option) => (
                  <MenuItem
                    key={option.value}
                    option={option}
                    selected={option.value === model}
                    onPick={() => handlePickModel(option.value)}
                  />
                ))}
                {!visible.length && <div className="terminal-chat-menu-empty">No models match</div>}
              </div>
            </>
          )}
          {!onPicker && efforts.length > 0 && (
            <div className="terminal-chat-effort-bar" role="group" aria-label="Reasoning effort">
              <span>Effort</span>
              <div className="terminal-chat-effort-segments">
                {efforts.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={option.value === effort}
                    className={option.value === effort ? 'selected' : ''}
                    onClick={() => handlePickEffort(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {toggles.length > 0 && (
            <div className="terminal-chat-model-toggles">
              {toggles.map((toggle) => (
                <button
                  key={toggle.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={toggle.on}
                  className={`terminal-chat-model-toggle${toggle.on ? ' on' : ''}`}
                  title={toggle.hint}
                  onClick={() => onToggle?.(toggle.id, !toggle.on)}
                >
                  {toggle.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({ option, selected, onPick }: { option: MenuOption; selected: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      className={`terminal-chat-menu-item${selected ? ' selected' : ''}`}
      onClick={onPick}
    >
      <span className="terminal-chat-menu-text">
        <span className="terminal-chat-menu-label">{option.label}</span>
        {option.hint && <span className="terminal-chat-menu-hint">{option.hint}</span>}
      </span>
      {selected && (
        <svg className="terminal-chat-menu-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}

export function Dots() {
  return <span className="terminal-chat-dots" aria-hidden="true"><i /><i /><i /></span>;
}

export function UserTurn({
  text,
  images,
  onOpenImage,
  pending = false,
  unfolded = false,
}: {
  text: string;
  images: string[];
  onOpenImage: (images: string[], index: number) => void;
  pending?: boolean;
  /** Show a long message whole, so find reaches all of it. */
  unfolded?: boolean;
}) {
  // Codex and Claude write an "[Image #1]" marker for each attachment; the
  // thumbnails stand in for it.
  const words = images.length ? text.replace(/\[Image #\d+\]\s*/g, '').trim() : text;
  const [expanded, setExpanded] = useState(false);
  const fold = useMemo(() => foldUserText(words), [words]);
  return (
    <div className={`terminal-chat-user${pending ? ' pending' : ''}`}>
      {images.length > 0 && (
        <div className="terminal-chat-user-images">
          {images.map((src, index) => (
            <button key={index} type="button" className="terminal-chat-user-image" aria-label={`Open image ${index + 1}`} onClick={() => onOpenImage(images, index)}>
              <img src={src} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {words && (
        <div className="terminal-chat-user-bubble">
          {fold.long && !expanded && !unfolded ? fold.preview : words}
          {fold.long && !unfolded && (
            <button type="button" className="terminal-chat-user-fold" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
              {expanded ? 'Show less' : fold.hiddenLines > 0 ? `Show more (${fold.hiddenLines} more lines)` : 'Show more'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim())?.trim() ?? '';
}

/** A run of tool calls and thinking, drawn as Orca's tool run (TerminalChatToolRun). */
export function Activity({ items, live, compact, visibility = 'all' }: { items: TerminalChatItem[]; live: boolean; compact?: boolean; visibility?: ChatToolCallsVisibility }) {
  const rich = useContext(RichContext);
  return <ToolRun items={items} live={live} context={rich} compact={compact} visibility={visibility} />;
}

/** Several pictures in a row share one line of small ones instead of filling the screen. */
function gatherImages(root: HTMLElement) {
  const onlyImages = (el: Element | null): el is HTMLParagraphElement => el instanceof HTMLParagraphElement
    && el.querySelector('img') !== null
    && [...el.childNodes].every((node) => node instanceof HTMLImageElement || node instanceof HTMLBRElement || !node.textContent?.trim() && node.nodeType === Node.TEXT_NODE);
  root.querySelectorAll('p').forEach((p) => {
    if (!onlyImages(p)) return;
    const before = p.previousElementSibling;
    if (onlyImages(before)) {
      before.append(...p.childNodes);
      p.remove();
    }
  });
  root.querySelectorAll('p').forEach((p) => {
    const shown = [...p.querySelectorAll('img')].filter((img) => mediaKind(img.getAttribute('src') ?? '') !== 'video');
    p.classList.toggle('terminal-chat-md-images', onlyImages(p) && shown.length > 1);
  });
}

/** An agent reply as Markdown. Links never navigate the app window. */
export function Markdown({ text, onOpenImage }: { text: string; onOpenImage: (images: string[], index: number) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rich = useContext(RichContext);
  const html = useMemo(() => {
    try {
      return DOMPurify.sanitize(
        marked.parse(text, { gfm: true, breaks: true }) as string,
        { ALLOWED_URI_REGEXP: CHAT_MARKDOWN_URI_REGEXP },
      );
    } catch {
      return DOMPurify.sanitize(text, { ALLOWED_URI_REGEXP: CHAT_MARKDOWN_URI_REGEXP });
    }
  }, [text]);
  // One object per `html`, so React doesn't rewrite the markup (and drop the copy buttons) every render.
  const innerHtml = useMemo(() => ({ __html: html }), [html]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>('pre > code').forEach((code) => {
      const pre = code.parentElement;
      if (!pre || pre.dataset.enhanced || pre.parentElement?.classList.contains('terminal-chat-code')) return;
      pre.dataset.enhanced = 'true';
      void highlightCodeElement(code);

      const wrap = document.createElement('div');
      wrap.className = 'terminal-chat-code';
      const info = /language-([\w+#.-]+)/.exec(code.className)?.[1] ?? '';

      const bar = document.createElement('div');
      bar.className = 'terminal-chat-code-bar';
      const lang = document.createElement('span');
      lang.className = 'terminal-chat-code-lang';
      lang.textContent = info || 'text';

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'terminal-chat-code-copy';
      copy.setAttribute('aria-label', 'Copy code');
      copy.title = 'Copy code';
      copy.textContent = 'Copy';
      let resetTimer: number | undefined;
      copy.addEventListener('click', () => {
        void copyTextToClipboard(code.textContent ?? '').then(() => {
          copy.textContent = 'Copied';
          copy.classList.add('copied');
          if (resetTimer !== undefined) window.clearTimeout(resetTimer);
          resetTimer = window.setTimeout(() => {
            copy.textContent = 'Copy';
            copy.classList.remove('copied');
          }, 1400);
        });
      });

      bar.append(lang, copy);
      pre.replaceWith(wrap);
      wrap.append(bar, pre);
    });
    // Images in a reply: a local path can't load directly (the asset protocol
    // is scoped to wallpapers), so it is read through the preview command.
    root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (img.dataset.enhanced) return;
      img.dataset.enhanced = 'true';
      img.classList.add('terminal-chat-md-image');
      const src = img.getAttribute('src') ?? '';
      // A video written as a picture plays above the reply instead.
      if (mediaKind(src) === 'video') { img.style.display = 'none'; return; }
      if (src && !/^(data:|blob:|https?:)/i.test(src)) {
        let path = src.replace(/^file:\/\/\/?/i, '');
        try { path = decodeURI(path); } catch { /* Keep the literal filename. */ }
        const candidates = [resolvePath(rich?.cwd ?? null, path)];
        if (rich?.cwd && !/^(?:[a-zA-Z]:[\\/]|[\\/])/.test(path) && !path.startsWith('generations/')) {
          candidates.push(resolvePath(rich.cwd, `generations/${path}`));
        }
        if (rich?.alsoIn) candidates.push(...mediaCandidates(rich.alsoIn, path));
        void (async () => {
          for (const candidate of candidates) {
            try {
              img.src = await invoke<string>('chat_image_preview', { path: candidate });
              img.dataset.localPath = candidate;
              return;
            } catch { /* Try the next location. */ }
          }
          img.alt = `${img.alt || 'Image'} (preview unavailable)`;
        })();
      }
    });
    gatherImages(root);
    root.querySelectorAll('table').forEach((table) => {
      if (table.parentElement?.classList.contains('terminal-chat-table')) return;
      const wrap = document.createElement('div');
      wrap.className = 'terminal-chat-table';
      const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
      table.setAttribute('role', 'table');
      for (const section of Array.from(table.tBodies)) {
        section.setAttribute('role', 'rowgroup');
        for (const row of Array.from(section.rows)) {
          row.setAttribute('role', 'row');
          for (const [index, cell] of Array.from(row.cells).entries()) {
            cell.setAttribute('role', 'cell');
            const label = headers[index]?.textContent?.trim();
            if (!label) continue;
            const caption = document.createElement('span');
            caption.className = 'terminal-chat-table-label';
            caption.setAttribute('aria-hidden', 'true');
            caption.textContent = label;
            cell.prepend(caption);
          }
        }
      }
      table.replaceWith(wrap);
      wrap.appendChild(table);
    });
  }, [html]);

  return (
    <div
      ref={ref}
      className="terminal-chat-md"
      onMouseOver={(event) => {
        const anchor = (event.target as HTMLElement).closest('a');
        const href = anchor?.getAttribute('href') ?? '';
        if (anchor && /^https?:/i.test(href) && !anchor.contains(event.relatedTarget as Node)) {
          rich?.onLinkHover(href, anchor.getBoundingClientRect());
        }
      }}
      onMouseOut={(event) => {
        const anchor = (event.target as HTMLElement).closest('a');
        if (anchor && !anchor.contains(event.relatedTarget as Node)) rich?.onLinkHover(anchor.getAttribute('href') ?? '', null);
      }}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target instanceof HTMLImageElement) {
          const elements = Array.from(ref.current?.querySelectorAll<HTMLImageElement>('img') ?? [])
            .filter((image) => image.complete && image.naturalWidth > 0);
          const images = elements.map((image) => image.src);
          const index = elements.indexOf(target);
          if (index >= 0) onOpenImage(images, index);
          return;
        }
        const anchor = target.closest('a');
        if (!anchor) return;
        event.preventDefault();
        const href = anchor.getAttribute('href') ?? '';
        if (/^spacron-(?:thread|bot|project|arena):\/\//i.test(href)) {
          void openSpacronLink(href);
          return;
        }
        if (/^(?:https?:|mailto:)/i.test(href)) {
          if (/^https?:/i.test(href)) {
            if (rich?.onOpenUrl) rich.onOpenUrl(href);
            else void openUrlInPreviewPanel(href);
          } else {
            void invoke('preview_open_in_browser', { url: href }).catch(() => window.open(href, '_blank', 'noopener,noreferrer'));
          }
          return;
        }
        const fileLink = parseChatFileLink(href);
        if (fileLink && rich?.onOpenFile) {
          rich.onOpenFile(fileLink.path, fileLink.line);
        }
      }}
      dangerouslySetInnerHTML={innerHtml}
    />
  );
}


/** Keys a TUI screen takes, by the browser key that sends them. */
const SCREEN_KEYS: Record<string, string> = {
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Enter: '\r',
  Escape: '\x1b',
  Tab: '\t',
  Backspace: '\x7f',
  ' ': ' ',
};

/**
 * A slash command's screen (a picker, a dialog, a question) driven from the
 * chat: what the CLI shows, live, with its keys and an input box. It closes
 * when the CLI's prompt comes back, or on Esc, and its last state stays in the
 * conversation as the command's output.
 */
function LiveScreenCard({
  sessionId,
  live,
  agentLabel,
  onClose,
}: {
  sessionId: number;
  live: LiveScreen;
  agentLabel: string;
  onClose: (output: string | null) => void;
}) {
  const [text, setText] = useState<string>(() => live.capture.peek() ?? '');
  const [input, setInput] = useState('');
  const awayRef = useRef(false);
  const lastRef = useRef<string | null>(null);
  const closedRef = useRef(false);
  const screenRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback((output: string | null) => {
    if (closedRef.current) return;
    closedRef.current = true;
    onClose(output);
  }, [onClose]);

  useEffect(() => {
    requestAnimationFrame(() => screenRef.current?.focus());
    // The picker's title row (OpenCode "Select model"), once seen.
    let title: string | null = null;
    const timer = setInterval(() => {
      const now = live.capture.peek();
      if (now) {
        lastRef.current = now;
        title ??= now.split('\n').map((l) => l.trim()).find(Boolean) ?? null;
      }
      setText(now ?? '');
      const atPrompt = live.capture.atPrompt();
      if (!atPrompt) awayRef.current = true;
      // The CLI drew its prompt again: the screen is done.
      else if (awayRef.current) close(lastRef.current);
      // A dialog drawn over the prompt (OpenCode) never hides it, so the
      // prompt test can't tell; its title leaving the screen does.
      else if (title && !live.capture.screen().includes(title)) close(lastRef.current);
    }, 250);
    return () => clearInterval(timer);
  }, [live, close]);

  function send(data: string) {
    writeToSession(sessionId, data);
  }

  function escape() {
    send('\x1b');
    // A dialog drawn over the prompt never hid it; close once Esc lands.
    setTimeout(() => {
      if (!awayRef.current || live.capture.atPrompt()) close(lastRef.current);
    }, 450);
  }

  async function submitInput() {
    const value = input;
    setInput('');
    for (const ch of value) {
      send(ch);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    send('\r');
    screenRef.current?.focus();
  }

  function onScreenKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      escape();
      return;
    }
    const data = SCREEN_KEYS[event.key] ?? (event.key.length === 1 ? event.key : null);
    if (data == null) return;
    event.preventDefault();
    event.stopPropagation();
    send(data);
  }

  return (
    <div className="tcr-live-screen" role="group" aria-label={`${live.command} in ${agentLabel}`}>
      <div className="tcr-live-screen-head">
        <code>{live.command}</code>
        <span>Use the arrow keys and Enter here, or type below. Press <kbd>Esc</kbd> to go back to the chat.</span>
      </div>
      <div
        ref={screenRef}
        className="tcr-live-screen-body"
        tabIndex={0}
        onKeyDown={onScreenKey}
        aria-live="polite"
      >
        <pre>{text || 'Waiting for ' + agentLabel + '…'}</pre>
      </div>
      <div className="tcr-live-screen-keys">
        <button type="button" onClick={() => send(SCREEN_KEYS.ArrowUp)} aria-label="Up">↑</button>
        <button type="button" onClick={() => send(SCREEN_KEYS.ArrowDown)} aria-label="Down">↓</button>
        <button type="button" onClick={() => send(SCREEN_KEYS.Tab)}>Tab</button>
        <button type="button" onClick={() => send(SCREEN_KEYS[' '])}>Space</button>
        <button type="button" onClick={() => send(SCREEN_KEYS.Enter)}>Enter</button>
        <button type="button" onClick={escape}>Esc</button>
        <input
          className="tcr-live-screen-input"
          value={input}
          placeholder="Type an answer, then Enter"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void submitInput();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              escape();
            }
          }}
        />
      </div>
    </div>
  );
}

function SideParentSummaryCard({ summary }: { summary: SideParentSummary }) {
  const [collapsed, setCollapsed] = useState(false);
  const countLabel = summary.messageCount === 1 ? '1 message' : `${summary.messageCount} messages`;
  const hasDetails = Boolean(summary.topic || summary.latest || summary.filesTouched?.length);
  return (
    <div className={`terminal-chat-side-summary${collapsed ? ' is-collapsed' : ''}`} role="region" aria-label={`Summary of ${summary.title}`}>
      <div className="terminal-chat-side-summary-head">
        <span className="terminal-chat-side-summary-title">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="4" cy="4" r="2" />
            <circle cx="4" cy="12" r="2" />
            <circle cx="12" cy="8" r="2" />
            <path d="M4 6v4M6 4h2a2 2 0 0 1 2 2v0" />
          </svg>
          <span className="terminal-chat-side-summary-label">From</span>
          <span className="terminal-chat-side-summary-name" title={summary.title}>{summary.title}</span>
        </span>
        <span className="terminal-chat-side-summary-meta">
          {summary.messageCount > 0 && <span className="terminal-chat-side-summary-count">{countLabel}</span>}
          {hasDetails && (
            <button
              type="button"
              className="terminal-chat-side-summary-toggle"
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Show parent chat summary' : 'Hide parent chat summary'}
              title={collapsed ? 'Show summary' : 'Hide summary'}
              onClick={() => setCollapsed((v) => !v)}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {collapsed ? <path d="M6 4l4 4-4 4" /> : <path d="M4 6l4 4 4-4" />}
              </svg>
            </button>
          )}
        </span>
      </div>
      {!collapsed && hasDetails && (
        <div className="terminal-chat-side-summary-body">
          {summary.topic && <p className="terminal-chat-side-summary-topic">{summary.topic}</p>}
          {summary.latest && (
            <p className="terminal-chat-side-summary-latest">
              <span className="terminal-chat-side-summary-kicker">Latest:</span> {summary.latest}
            </p>
          )}
          {summary.filesTouched && summary.filesTouched.length > 0 && (
            <div className="terminal-chat-side-summary-files" aria-label="Files touched in main chat">
              {summary.filesTouched.map((file) => (
                <code key={file} className="terminal-chat-side-summary-file" title={file}>{file}</code>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
