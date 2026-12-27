import { PastedKeyList, pasteKeysPrivately } from '$lib/components/terminal/PastedKeys';
import { secureOutgoing } from '$lib/services/pasted-keys';
import { botKeyTarget } from '$lib/services/bots/bots';
import { readBotProfile } from '$lib/services/bots/importBot';
import { openSettings } from '$lib/stores/layout';
import { hooks, startHook, stopHook } from '$lib/services/bots/hooks';
import { AskCard } from '$lib/components/terminal/AskCard';
import { formatTextAskReply, replyPrompt } from '$lib/services/structured-chat/text-questions';
import { botChatReply } from '$lib/services/bots/botVisuals';
import { GroupEditor, GroupView, useGroupsPolling } from './BotGroups';
import { openGroup } from '$lib/services/bots/groups';
import { BOT_SPEECH_ENGINES, isLocalSpeechEngine, localSpeechUrl, readAloudModelFor, readAloudSettings, type BackendReadAloudEngine, type LocalSpeechEngine } from '$lib/stores/readAloud';
import { botMediaProviders } from '$lib/services/media-generation';
import { chatFollowUpSuggestions } from '$lib/stores/settings';
import { followUpSuggestion, stripFollowUp } from '$lib/services/follow-up-suggestions';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChatFileViewer from '$lib/components/workspace/ChatFileViewer';
import StandaloneChatFiles from '$lib/components/workspace/StandaloneChatFiles';
import {
  BOT_CHAT_FILE_VIEWER_WIDTH_KEY,
  useChatFileViewerResize,
} from '$lib/components/workspace/chatFileViewerResize';
import { invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { useLocalSpeechModels } from '$lib/react/useLocalSpeechModels';
import { projects } from '$lib/stores/workspace';
import { get } from '$lib/stores/storeCompat';
import { isModalOpen } from '$lib/react/useModalFocus';
import { activeConnection, activeRemoteId, connectRemote, connectionStatus, remoteConnections, remoteTarget } from '$lib/stores/remoteWorkspace';
import { customAgents, removedPresetAgents } from '$lib/stores/customAgents';
import { usageState } from '$lib/stores/usage';
import { getAgentRoster } from '$lib/stores/runs';
import { freshLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import { computerUse as computerUseSetting, mcpServers } from '$lib/stores/settings';
import { computerUseSupported } from '$lib/stores/computerUse';
import { showToast } from '$lib/stores/notification';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { ProviderBrandMark } from '$lib/components/shared/providerBrands';
import Dropdown from '$lib/components/shared/Dropdown';
import ImageViewer, { type ViewerImage } from '$lib/components/shared/ImageViewer';
import ChatMedia from '$lib/components/terminal/ChatMedia';
import { replyMedia } from '$lib/services/chat-media';
import { ACCESS_OPTIONS } from '$lib/components/shared/BotSettingsSection';
import { boxMcpInfo, sharedSignIns } from '$lib/services/box-signins';
import {
  BOT_TEMPLATE_CATEGORIES, BOT_TEMPLATES, DEFAULT_BOT_SOUL_TEMPLATE, LOCAL_HOST, MAX_BOT_SOUL, MAX_BOT_STARTER_LENGTH, MAX_BOT_STARTER_PROMPTS, agentProgram, botAgents, botConnectorNames, botHostState, botSettings, botStarterPrompts, bots, canRunHeadless, closeBots,
  connectorChoices, deleteBotChat, fetchBotLog, latestRun, localAvailable, nextBotRun, refreshBotState, removeBot, runBotNow, runsFor,
  attachToBot, attachmentPreview, botVisualSpot, FILES_ONLY_MESSAGE, MAX_ATTACHMENTS,
  botDraftQueue, saveBot, selectedBotId, selectedGroupId, sendBotMessage, stopBotRun, suggestBotAvatar, toggleBot, visibleBots,
  type Bot, type BotAccess, type BotRun, type BotSchedule, type BotTemplate,
} from '$lib/services/bots/bots';
import { BOT_NOTIFY_MODES, botNotifyModes, setBotNotifyMode, type BotNotifyMode } from '$lib/services/bots/botNotify';
import { botAutoArchive, botChats, botTimeline, newBotChat, setBotAutoArchive, setBotChatArchived, splitChats, startNextBotChat, type BotChat as ChatThread } from '$lib/services/bots/botChats';
import {
  BOT_PARTITION_PREFIX,
  botBrowserOpen,
  botBrowserTabs,
  openOrFocusBotBrowserUrl,
  openOrShowBotBrowser,
  setBotBrowserOpen,
} from '$lib/stores/botBrowser';
import { isElectronRuntime } from '$lib/platform/bridge';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { BOT_AVATARS, DEFAULT_AVATAR, avatarUrl, resizeAvatar } from '$lib/services/bots/avatars';
import { Dots, Markdown, RichContext, UserTurn, contrastVars, type RichContextValue } from '$lib/components/terminal/TerminalChatView';
import LiveAgentVoice from '$lib/components/terminal/LiveAgentVoice';
import { ChatLinkOpenerContext, ComposerMenu, MessageActions, markPointerMessage, clearPointerMessage, type ComposerSuggestion } from '$lib/components/terminal/TerminalChatRich';
import { mentionAt } from '$lib/services/terminal-chat-rich';
import { recordItemsSnapshot, structuredSessions } from '$lib/services/structured-chat/session-store';
import { threadIds, threadPrompt, threadToken } from '$lib/services/structured-chat/thread-links';
import { resolveReferencedTerminalThreads } from '$lib/services/structured-chat/terminal-threads';
import { openSpacronLink } from '$lib/services/mcp-app-actions';
import { chatAppearance, followChatAppearance } from '$lib/stores/chatViewSettings';
import {
  botChatAppearance,
  botChatSuggestedPrompts,
  botChatTimestamps,
  botChatVisuals,
} from '$lib/stores/botChatSettings';
import { ChatVisual, ChatVisualStatus, splitReply, visualReplyText } from '$lib/components/terminal/ChatVisual';
import type { ChatVisualsSpot } from '$lib/stores/terminal';
import '$lib/components/terminal/TerminalChatRich.css';
import '$lib/components/terminal/TerminalChatView.css';
import { toggleTerminalTranscription } from '$lib/services/transcription-hotkey';
import { DictationIcon, DictationWaveformBar, useComposerDictation } from '$lib/components/shared/DictationControls';
import { HolidaySnow, PanelSnow } from '$lib/components/shared/HolidaySnow';
import './Bots.css';

/** `selectedBotId` value that opens the editor for a new bot. */
export const NEW_BOT = '__new__';

/** Agents with no per-run MCP file: kept in step with `GLOBAL_ONLY` in `remote/bot_mcp.rs`. */
const GLOBAL_MCP_ONLY = new Set(['droid']);

/**
 * Whether the bot can use connectors it was not given. Antigravity gets the
 * bot's picks but also loads its global MCP file; a limited run is refused
 * anything not picked, so only full access reaches the rest.
 */
const usesUnpickedConnectors = (program: string, access: BotAccess) =>
  GLOBAL_MCP_ONLY.has(program) || (program === 'agy' && access === 'full');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SCHEDULES: { value: BotSchedule; label: string }[] = [
  { value: 'manual', label: 'Only when I run it or chat' },
  { value: 'hourly', label: 'Every hour' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Every week' },
];

export function BotIcon({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 4v4M9 14h.01M15 14h.01M2 13v3M22 13v3" /></svg>;
}

/** A bot's picture: a built-in avatar or the one the user uploaded. */
export function BotAvatar({ avatar, size = 32, className = '' }: { avatar?: string | null; size?: number; className?: string }) {
  return <img className={`bot-avatar${avatar?.startsWith('data:image/') ? ' bot-avatar-uploaded' : ''} ${className}`} src={avatarUrl(avatar)} alt="" width={size} height={size} draggable={false}
    onError={(e) => { const img = e.currentTarget; if (!img.src.endsWith(`/${DEFAULT_AVATAR}.webp`)) img.src = avatarUrl(DEFAULT_AVATAR); }} />;
}

export function botScheduleLabel(b: Pick<Bot, 'schedule' | 'time' | 'day'>): string {
  if (b.schedule === 'manual') return 'On demand';
  if (b.schedule === 'hourly') return `Every hour at :${b.time.slice(3)}`;
  const when = b.schedule === 'weekly' ? WEEKDAYS[b.day] : b.schedule === 'weekdays' ? 'Mon to Fri' : 'Every day';
  return `${when} at ${b.time}`;
}

/** The project-folder dropdown's "Choose a folder…" entry. */
const CHOOSE_FOLDER = '__choose__';

function when(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

function clock(ms: number): string {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : when(ms);
}

function duration(run: BotRun): string {
  if (!run.finishedAt) return '';
  const s = Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const STATUS_LABEL: Record<BotRun['status'], string> = {
  running: 'Running', completed: 'Done', failed: 'Failed', stopped: 'Stopped', missed: 'Missed', interrupted: 'Interrupted',
};

/** Whether computer use works on this PC (Windows, macOS, Linux on X11), behind its Settings switch. */
function useComputerUseOnThisPc(): 'ready' | 'off' | 'unsupported' | 'unknown' {
  const enabled = useStore(computerUseSetting);
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => { void computerUseSupported().then(setSupported).catch(() => setSupported(false)); }, []);
  if (supported === null) return 'unknown';
  if (!supported) return 'unsupported';
  return enabled ? 'ready' : 'off';
}

/** "This PC" or the box's name. */
function useHostName() {
  const box = useStore(activeConnection);
  return (host: string) => (host === LOCAL_HOST ? 'This PC' : box && box.id === host ? box.name : 'a box');
}

export default function BotsPanel() {
  const list = useStore(bots);
  const selected = useStore(selectedBotId);
  const remote = useStore(remoteTarget);
  const boxId = useStore(activeRemoteId);
  const state = useStore(botHostState);
  useStore(botSettings);
  const [stateError, setStateError] = useState('');
  const groupId = useStore(selectedGroupId);
  const [newGroup, setNewGroup] = useState(false);
  useGroupsPolling();
  const mine = visibleBots(list);
  const anyRunning = Object.values(state).some((h) => h.runs.some((r) => r.status === 'running'));
  const canHost = localAvailable() || Boolean(remote);

  // Poll while the panel is open: quickly while something runs.
  useEffect(() => {
    if (!canHost) return;
    let alive = true;
    const load = () => refreshBotState().then(() => { if (alive) setStateError(''); }).catch((e) => { if (alive) setStateError(String(e)); });
    void load();
    const timer = window.setInterval(load, anyRunning ? 2_000 : 15_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [canHost, boxId, anyRunning]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isModalOpen()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      closeBots();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [filesHost, setFilesHost] = useState<HTMLDivElement | null>(null);
  if (!canHost) return <NoHost />;
  const bot = mine.find((b) => b.id === selected) ?? null;
  if (groupId) return (
    <section className="bots-panel" aria-label="Group chat">
      <GroupView id={groupId} homeRoot={state[LOCAL_HOST]?.homeRoot ?? ''} />
    </section>
  );
  if (bot) return (
    <>
      <section className="bots-panel" aria-label={`Bot ${bot.name}`}>
        <BotView key={bot.id} bot={bot} runs={runsFor(state, bot)} homeRoot={state[bot.boxId]?.homeRoot ?? ''} filesHost={filesHost} />
      </section>
      <div ref={setFilesHost} className="side-files-dock-host" />
    </>
  );
  return (
    <section className="bots-panel" aria-label="Bots">
      <header className="bots-header">
        <span className="bots-header-icon"><BotIcon size={22} /></span>
        <div>
          <h2>Bots</h2>
          <p>Chat with your bots or give them a job to run on a schedule.</p>
        </div>
        {selected !== NEW_BOT && <button type="button" onClick={() => setNewGroup(true)}>+ New group</button>}
        {selected !== NEW_BOT && <button type="button" className="bots-primary" onClick={() => selectedBotId.set(NEW_BOT)}>+ New bot</button>}
        <BotBrowserToggle />
        <CloseButton />
      </header>
      {stateError && <p role="alert" className="bots-error">Could not load runs: {stateError}</p>}
      {newGroup
        ? <GroupEditor onCancel={() => setNewGroup(false)} onDone={(id) => { setNewGroup(false); openGroup(id); }} />
        : selected === NEW_BOT
        ? <BotEditor onDone={(id) => selectedBotId.set(id)} />
        : <div className="bots-body"><BotList bots={mine} /></div>}
      <PanelSnow />
    </section>
  );
}

function BotBrowserToggle({ bot, onOpen }: { bot?: Bot; onOpen?: () => void }) {
  const tabs = useStore(botBrowserTabs);
  const open = useStore(botBrowserOpen);
  if (!isElectronRuntime()) return null;
  const isOpen = open && tabs.length > 0;
  return (
    <button
      type="button"
      className={`bots-browser-toggle${isOpen ? ' is-open' : ''}`}
      aria-pressed={isOpen}
      title={isOpen ? 'Hide Bot Browser side pane' : 'Show Bot Browser side pane'}
      onClick={() => {
        if (isOpen) {
          setBotBrowserOpen(false);
        } else {
          onOpen?.();
          const ownerId = bot?.id.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
          openOrShowBotBrowser({
            partition: `${BOT_PARTITION_PREFIX}${ownerId || 'default'}`,
            botName: bot?.name,
          });
        }
      }}
    >
      {tabs.length > 0 && <span className="bots-browser-toggle-dot" aria-hidden="true" />}
      Browser{tabs.length > 0 ? ` (${tabs.length})` : ''}
    </button>
  );
}

function CloseButton() {
  return <button type="button" className="bots-close" aria-label="Close Bots" title="Back to the workspace (Esc)" onClick={closeBots}>×</button>;
}

/** Only in a plain browser with no box: there is nowhere to run a bot. */
function NoHost() {
  const connections = useStore(remoteConnections);
  const status = useStore(connectionStatus);
  return (
    <section className="bots-panel" aria-label="Bots">
      <div className="bots-panel-close"><CloseButton /></div>
      <div className="bots-empty">
        <BotAvatar avatar="robot" size={72} className="bots-empty-avatar" />
        <h3>Bots need somewhere to run</h3>
        <p>A bot is an agent with a standing job, like a daily digest or a weekly research report. It runs on this PC in the Spacron desktop app, or on your remote box so it keeps working while the laptop is closed.</p>
        {connections.length > 0 && <div className="bots-connect-list">
          {connections.map((c) => <button key={c.id} type="button" disabled={status === 'connecting'} onClick={() => void connectRemote(c.id)}>
            {status === 'connecting' ? 'Connecting…' : `Connect to ${c.name}`}
          </button>)}
        </div>}
      </div>
      <PanelSnow />
    </section>
  );
}

function BotList({ bots: list }: { bots: Bot[] }) {
  const state = useStore(botHostState);
  const hostName = useHostName();
  const groups = [...new Set(list.map((b) => b.boxId))].sort((a, b) => (a === LOCAL_HOST ? -1 : b === LOCAL_HOST ? 1 : 0));
  return <div className="bots-library">
    {!list.length && <div className="bots-empty bots-list-empty">
      <BotAvatar avatar="robot" size={64} />
      <h3>Create your first bot</h3>
      <p>Start with a template below or create a bot with your own instructions.</p>
    </div>}
    {groups.map((host) => (
      <section key={host} className="bots-group">
        <h4>{hostName(host)}</h4>
        <div className="bots-grid">
          {list.filter((b) => b.boxId === host).sort((a, b) => a.name.localeCompare(b.name)).map((b) => {
            const run = latestRun(state, b);
            const next = nextBotRun(b);
            const tools = [b.canCreateBots && 'Creates bots', b.computerUse && 'Computer use', b.browser && 'Browser', ...botConnectorNames(b)].filter(Boolean);
            return (
              <button key={b.id} type="button" className="bots-card" onClick={() => selectedBotId.set(b.id)}>
                <div className="bots-card-top">
                  <BotAvatar avatar={b.avatar} size={40} />
                  <div className="bots-card-title">
                    <strong>{b.name}</strong>
                    {b.schedule !== 'manual' && <small>{botScheduleLabel(b)}{next ? ` · next ${when(next)}` : ''}</small>}
                  </div>
                  <StatusChip bot={b} run={run} />
                </div>
                <p>{b.instructions}</p>
                {tools.length > 0 && <small className="bots-card-tools">{tools.join(' · ')}</small>}
              </button>
            );
          })}
        </div>
      </section>
    ))}
    <TemplateGrid title="Start from a template" />
  </div>;
}

function StatusChip({ bot, run }: { bot: Bot; run?: BotRun }) {
  const settings = useStore(botSettings);
  if (run?.status === 'running') return <span className="bots-chip running">Working</span>;
  if (bot.schedule === 'manual') return <span className="bots-chip">On demand</span>;
  const on = bot.enabled && settings.enabled;
  return <span className={`bots-chip ${on ? 'scheduled' : ''}`}>{on ? 'Scheduled' : 'Paused'}</span>;
}

/** A template picked from the list, applied when the editor opens. */
let pendingTemplate: BotTemplate | null = null;

function TemplateGrid({ onPick, title = 'Or start from a template', selectedId }: { onPick?: (t: BotTemplate) => void; title?: string; selectedId?: string }) {
  return (
    <div className="bots-templates">
      {title && <h4>{title}</h4>}
      {BOT_TEMPLATE_CATEGORIES.map((category) => <section key={category} className="bots-template-category" aria-label={category}>
        <h5>{category}</h5>
        <div className="bots-template-grid">
          {BOT_TEMPLATES.filter((t) => t.category === category).map((t) => <button key={t.id} type="button" className="bots-template" aria-pressed={onPick ? t.id === selectedId : undefined} onClick={() => {
            if (onPick) onPick(t);
            else { pendingTemplate = t; selectedBotId.set(NEW_BOT); }
          }}>
            <BotAvatar avatar={t.avatar} size={36} />
            <span><strong>{t.name}</strong><small>{t.blurb}</small></span>
          </button>)}
        </div>
      </section>)}
    </div>
  );
}

// ── editor ──────────────────────────────────────────────────────────────────

function AvatarPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);
  async function upload(file: File | undefined) {
    if (!file) return;
    try { onChange(await resizeAvatar(file)); setOpen(false); } catch (e) { showToast(e instanceof Error ? e.message : String(e), 'error'); }
  }
  return (
    <div className="bots-avatar-picker" ref={pickerRef}>
      <button type="button" className={`bots-avatar-current${open ? ' open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Change the bot's picture" title="Change picture">
        <BotAvatar avatar={value} size={56} />
        <span className="bots-avatar-edit-badge" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
        </span>
      </button>
      {open && <div className="bots-avatar-popover">
        <div className="bots-avatar-popover-title">Choose avatar</div>
        <div className="bots-avatar-grid" role="listbox" aria-label="Bot pictures">
          {BOT_AVATARS.map((a) => <button key={a.id} type="button" role="option" aria-selected={value === a.id} title={a.label} onClick={() => { onChange(a.id); setOpen(false); }}>
            <BotAvatar avatar={a.id} size={44} />
          </button>)}
        </div>
        <button type="button" className="bots-avatar-upload" onClick={() => fileRef.current?.click()}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
          <span>Upload custom image</span>
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      </div>}
    </div>
  );
}

function ConnectorPicker({ host, value, onChange }: { host: string; value: string[]; onChange: (v: string[]) => void }) {
  useStore(mcpServers);
  useStore(sharedSignIns);
  useStore(botSettings);
  const choices = connectorChoices(host);
  if (!choices.length) return <p className="bots-helper">No connectors yet. Add Gmail, Google Drive, Notion and more in Settings &gt; Connections.</p>;
  return (
    <div className="bots-connectors">
      {choices.map((c) => {
        const on = value.includes(c.key) && c.usable;
        return <label key={c.key} className={`bots-connector${on ? ' on' : ''}${c.usable ? '' : ' disabled'}`} title={c.reason}>
          <input type="checkbox" checked={on} disabled={!c.usable} onChange={(e) => onChange(e.target.checked ? [...value, c.key] : value.filter((k) => k !== c.key))} />
          <span className="bots-connector-check" aria-hidden="true">
            {on && <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>}
          </span>
          {c.icon ? <img src={c.icon} alt="" width={16} height={16} /> : <span className="bots-connector-letter" aria-hidden="true">{c.name.slice(0, 1).toUpperCase()}</span>}
          <span>{c.name}</span>
        </label>;
      })}
    </div>
  );
}

/** Connector keys a template wants that are set up on `host`. */
function templateKeys(t: BotTemplate | null, host: string): string[] {
  if (!t?.connectors?.length) return [];
  return connectorChoices(host).filter((c) => c.usable && c.catalogId && t.connectors!.includes(c.catalogId)).map((c) => c.key);
}

/** Saved at once (not with "Save changes"): when this bot may notify you, how its chats are kept, and the ones put away. */
function ChatHistorySettings({ bot, runs }: { bot: Bot; runs: BotRun[] }) {
  const auto = Boolean(useStore(botAutoArchive)[bot.id]);
  const notifyMode: BotNotifyMode = useStore(botNotifyModes)[bot.id] ?? 'all';
  const chatState = useStore(botChats)[bot.id];
  const archived = useMemo(() => splitChats(chatState, runs).filter((c) => c.archived), [chatState, runs]);
  // Delete arms on the first click and deletes on a second within 3 seconds.
  const [armed, setArmed] = useState<number | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (armed === null) return undefined;
    const timer = setTimeout(() => setArmed(null), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  async function remove(chat: ChatThread) {
    if (armed !== chat.id) { setArmed(chat.id); return; }
    setArmed(null); setProblem('');
    try { await deleteBotChat(bot, chat); } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
  }
  return (
    <section className="bots-editor-card">
      <div className="bots-card-head">
        <div>
          <h4>Notifications &amp; chat history</h4>
          <p className="bots-card-subtitle">Saved immediately for this bot.</p>
        </div>
      </div>
      <div className="bots-field-group">
        <span className="bots-field-label">When a run ends</span>
        <Dropdown menuClassName="bots-dd-menu" ariaLabel="When to notify about this bot" value={notifyMode} onChange={(v) => setBotNotifyMode(bot.id, v as BotNotifyMode)}
          options={BOT_NOTIFY_MODES.map((m) => ({ value: m.value, label: m.label }))} />
        <p className="bots-helper">{BOT_NOTIFY_MODES.find((m) => m.value === notifyMode)?.detail} Notices show what the bot said and take you to its chat. You won't get one for a reply you are already reading.</p>
      </div>
      <div className="bots-options">
        <label className="bots-option">
          <span className="bots-option-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" /><path d="M10 12h4" /></svg>
          </span>
          <span className="bots-option-text">
            <span className="bots-option-title">Archive the old chat when I start a new one</span>
            <span className="bots-option-desc">Keeps the chat list short. Archived chats are only hidden, never deleted, and you can bring them back here or from the chat picker.</span>
          </span>
          <span className="bots-switch">
            <input type="checkbox" checked={auto} onChange={(e) => setBotAutoArchive(bot.id, e.target.checked)} />
            <span className="bots-switch-track" aria-hidden="true" />
          </span>
        </label>
      </div>
      <div className="bots-subsection">
        <span className="bots-field-label">Archived chats{archived.length > 0 ? ` (${archived.length})` : ''}</span>
        {archived.length === 0
          ? <p className="bots-helper bots-archived-empty">Nothing archived yet. Use Archive above a chat to put it away, or Delete to remove it for good.</p>
          : <ul className="bots-archived-list">
            {archived.map((c) => (
              <li key={c.id}>
                <span className="bots-archived-title" title={c.title}>{c.title}</span>
                <span className="bots-archived-when">{c.runs[0] ? when(c.runs[0].startedAt) : ''}</span>
                <button type="button" className="bots-section-action" onClick={() => setBotChatArchived(bot.id, c.id, false)}>Unarchive</button>
                <button type="button" className={`bots-section-action${armed === c.id ? ' bots-danger' : ''}`}
                  disabled={c.runs.some((r) => r.status === 'running')}
                  title={armed === c.id ? 'Click again to delete this chat for good' : 'Delete this chat and everything in it'}
                  onClick={() => void remove(c)}>{armed === c.id ? 'Delete chat?' : 'Delete'}</button>
              </li>
            ))}
          </ul>}
      </div>
      {problem && <p role="alert" className="bots-error">{problem}</p>}
    </section>
  );
}

function BotSpeechModelPicker({ engine, value, onChange }: { engine: LocalSpeechEngine; value: string; onChange: (value: string) => void }) {
  const settings = useStore(readAloudSettings);
  const baseUrl = localSpeechUrl(settings, engine);
  const defaultModel = readAloudModelFor(settings, engine);
  const listId = useId();
  const { models, status: catalog } = useLocalSpeechModels(engine, baseUrl);
  return <div className="bots-voice-model">
    <label className="bots-ability-label" htmlFor={`${listId}-input`}>Speech model</label>
    <input id={`${listId}-input`} list={listId} value={value} onChange={(e) => onChange(e.target.value)}
      placeholder={`Default (${defaultModel})`} autoComplete="off" maxLength={160} aria-describedby={`${listId}-help`} />
    <datalist id={listId}>
      {models.map(({ id, name }) => <option key={id} value={id} label={name === id ? undefined : name} />)}
    </datalist>
    <p id={`${listId}-help`} className="bots-option-desc bots-ability-description">
      {catalog === 'loading' ? 'Looking for speech models…'
        : catalog === 'unavailable' ? 'The model list is unavailable. You can enter a model ID.'
        : models.length ? 'Choose a model or enter its ID. Leave blank to use the default.'
        : 'The server listed no speech models. You can enter a model ID.'}
    </p>
  </div>;
}

function BotEditor({ bot, runs = [], focusSoul = false, onDone }: { bot?: Bot; runs?: BotRun[]; focusSoul?: boolean; onDone: (id: string | null) => void }) {
  useStore(customAgents);
  useStore(removedPresetAgents);
  useStore(usageState);
  useStore(mcpServers);
  useStore(sharedSignIns);
  const settings = useStore(botSettings);
  const box = useStore(activeConnection);
  const remote = useStore(remoteTarget);
  const agents = botAgents();
  const [template, setTemplate] = useState<BotTemplate | null>(() => { const t = pendingTemplate; pendingTemplate = null; return t; });
  const start = bot ?? template;
  const hosts = [...(localAvailable() ? [{ value: LOCAL_HOST, label: 'This PC' }] : []), ...(remote && box ? [{ value: box.id, label: box.name }] : [])];
  const [host, setHost] = useState(bot?.boxId ?? hosts[0]?.value ?? LOCAL_HOST);
  const [name, setName] = useState(start?.name ?? '');
  const [instructions, setInstructions] = useState(start?.instructions ?? '');
  const [soul, setSoul] = useState(start?.soul ?? '');
  // A new bot needs only a name and a job; an existing one opens with everything.
  const [moreOpen, setMoreOpen] = useState(Boolean(bot) || focusSoul || !agents.length);
  const [soulOpen, setSoulOpen] = useState(focusSoul || Boolean(start?.soul?.trim()));
  const [starterPrompts, setStarterPrompts] = useState(start?.starterPrompts ?? []);
  const [avatar, setAvatar] = useState(() => bot?.avatar ?? suggestBotAvatar(template?.avatar));
  const [agent, setAgent] = useState(bot?.agent ?? agents[0]?.command ?? '');
  const [model, setModel] = useState(bot?.model ?? '');
  const [schedule, setSchedule] = useState<BotSchedule>(start?.schedule ?? 'manual');
  const [time, setTime] = useState(start?.time ?? '09:00');
  const [day, setDay] = useState(start?.day ?? 1);
  const [access, setAccess] = useState<BotAccess>(start?.access ?? settings.defaultAccess);
  const [keys, setKeys] = useState<string[]>(() => bot ? (bot.mcpKeys ?? (bot.connectors ? connectorChoices(bot.boxId).filter((c) => c.usable).map((c) => c.key) : [])) : templateKeys(template, host));
  const [browser, setBrowser] = useState(bot?.browser ?? template?.browser ?? false);
  const [browserVisible, setBrowserVisible] = useState(bot?.browserVisible ?? false);
  const [builder, setBuilder] = useState(bot?.canCreateBots ?? template?.canCreateBots ?? false);
  const [computer, setComputer] = useState(bot?.computerUse ?? template?.computerUse ?? false);
  const [voiceOver, setVoiceOver] = useState(bot?.voiceOver ?? false);
  const [imageProvider, setImageProvider] = useState(bot?.imageProvider);
  const [videoProvider, setVideoProvider] = useState(bot?.videoProvider);
  const [voiceOverProvider, setVoiceOverProvider] = useState(bot?.voiceOverProvider);
  const [voiceOverModel, setVoiceOverModel] = useState(bot?.voiceOverModel ?? '');
  const [projectDir, setProjectDir] = useState(bot?.projectDir ?? '');
  const openProjects = useStore(projects);
  const pcComputer = useComputerUseOnThisPc();
  const boxInfo = useStore(boxMcpInfo);
  const boxOs = host === LOCAL_HOST ? null : boxInfo?.os ?? 'linux';
  const [error, setError] = useState('');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const program = agentProgram(agent);
  const modelHost = host === LOCAL_HOST ? 'local' : box?.id === host && remote ? `box:${host}` as const : null;
  const [modelCatalogue, setModelCatalogue] = useState<{ host: string; program: string; models: AgentProviderModel[] }>();
  const currentCatalogue = modelCatalogue?.host === modelHost && modelCatalogue.program === program ? modelCatalogue : undefined;
  const reportedModels = currentCatalogue?.models.filter((entry) => entry.id !== 'default' && entry.supported !== false) ?? [];
  const savedModelMissing = Boolean(model && !reportedModels.some((entry) => entry.id === model));
  useEffect(() => {
    if (!modelHost || !program || program === 'dsh') return;
    let current = true;
    const update = (models: AgentProviderModel[]) => {
      if (current) setModelCatalogue({ host: modelHost, program, models });
    };
    void freshLiveAgentProviderModels(program, false, modelHost).then(update, () => update([]));
    return () => { current = false; };
  }, [modelHost, program]);
  // Where `bot_command` (remote/bots.rs) cannot hold the agent to this level:
  // Cursor takes its own rules, and pi cannot confine edits to a folder.
  const usesAgentPermissions = program === 'cursor-agent' || (program === 'pi' && access === 'folder');
  const interactiveAgents = getAgentRoster().filter((entry) => !canRunHeadless(entry.command));
  let next = '';
  try { next = when(nextBotRun({ schedule, time, day, enabled: true })); } catch { /* incomplete time input */ }
  const connectors = connectorChoices(host);
  const missing = template?.connectors?.filter((id) => !connectors.some((c) => c.usable && c.catalogId === id)) ?? [];
  const higgsfield = connectors.find((c) => c.usable && keys.includes(c.key) && c.icon === '/mcp-icons/higgsfield.png');
  async function chooseProjectDir() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ directory: true, multiple: false, title: 'Choose a folder the bot may work in' });
      if (typeof picked === 'string') setProjectDir(picked);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function applyTemplate(t: BotTemplate) {
    setTemplate(t); setName(t.name); setInstructions(t.instructions); setSoul(t.soul ?? ''); setSoulOpen(Boolean(t.soul?.trim())); setSchedule(t.schedule); setTime(t.time); setDay(t.day);
    setStarterPrompts(t.starterPrompts);
    setVoiceOverModel('');
    setAccess(t.access); setAvatar(suggestBotAvatar(t.avatar)); setBrowser(t.browser ?? false); setBuilder(t.canCreateBots ?? false); setComputer(t.computerUse ?? false); setVoiceOver(false); setVoiceOverProvider(undefined); setImageProvider(undefined); setVideoProvider(undefined); setKeys(templateKeys(t, host));
  }
  const canGenerateVoiceOver = access !== 'research' && !GLOBAL_MCP_ONLY.has(program) && program !== 'agy';
  const voiceOverEnabled = host === LOCAL_HOST && canGenerateVoiceOver && voiceOver;
  const selectedAgent = agents.find((a) => a.command === agent);
  const selectedAgentName = selectedAgent?.name ?? (agent ? agentProgram(agent) : 'No agent');
  const scheduleSummary = schedule === 'manual' ? 'On demand' : botScheduleLabel({ schedule, time, day });
  const starterCount = starterPrompts.filter((p) => p.trim()).length;
  const activeToolCount = keys.length + (voiceOverEnabled ? 1 : 0) + (browser ? 1 : 0) + (computer ? 1 : 0) + (builder ? 1 : 0) + (imageProvider || videoProvider || higgsfield ? 1 : 0);
  function submit() {
    setError('');
    if (voiceOverEnabled && !voiceOverProvider) {
      setMoreOpen(true);
      setError('Choose a voice-over provider.');
      return;
    }
    try {
      const saved = saveBot({
        id: bot?.id, boxId: host, name, instructions, soul, starterPrompts, agent, model: model.trim() || null, schedule, time, day, access,
        connectors: keys.length > 0, mcpKeys: keys, browser, browserVisible: browser && host === LOCAL_HOST && browserVisible, canCreateBots: builder, computerUse: computer, voiceOver: voiceOverEnabled, voiceOverProvider,
        voiceOverModel: voiceOverProvider && isLocalSpeechEngine(voiceOverProvider) ? voiceOverModel.trim() || undefined : undefined,
        imageProvider: host === LOCAL_HOST && canGenerateVoiceOver ? imageProvider : undefined,
        videoProvider: host === LOCAL_HOST && canGenerateVoiceOver ? videoProvider : undefined,
        projectDir: projectDir.trim() || null, avatar, enabled: bot?.enabled ?? true,
        ...(bot?.createdBy ? { createdBy: bot.createdBy } : {}),
      });
      showToast(bot ? `Saved "${saved.name}".` : `"${saved.name}" is ready. Say hi to it.`, 'success');
      onDone(saved.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  return (
    <form className="bots-editor" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="bots-body bots-editor-scroll">
        <div className="bots-editor-content">
          <div className="bots-editor-heading">
            <div className="bots-editor-heading-left">
              <button type="button" className="bots-editor-back" aria-label="Back" title="Back" onClick={() => onDone(bot?.id ?? null)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
              </button>
              <div>
                <h3>{bot ? `Edit ${bot.name}` : 'New bot'}</h3>
                <p className="bots-editor-subtitle">{bot ? 'Update this bot’s instructions, personality, tools and schedule.' : 'Define its job, personality, tools and schedule.'}</p>
              </div>
            </div>
            <div className="bots-editor-summary-pill" title={`${selectedAgentName} · ${scheduleSummary}`}>
              {agent && <AgentBrandMark command={agent} name={selectedAgentName} className="bots-agent-mark" />}
              <span>{selectedAgentName}</span>
              <span className="bots-summary-sep" aria-hidden="true">·</span>
              <span className="bots-summary-muted">{scheduleSummary}</span>
            </div>
          </div>
          {!bot && <details className="bots-template-picker">
            <summary className="bots-template-summary">
              <span className="bots-template-summary-left">
                {template
                  ? <BotAvatar avatar={template.avatar} size={32} />
                  : <span className="bots-option-icon" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
                    </span>}
                <span className="bots-template-summary-copy">
                  <span className="bots-template-summary-title">{template ? template.name : 'Start from a template'}</span>
                  <span className="bots-template-summary-sub">{template ? template.blurb : 'Pick a preset or configure your own from scratch'}</span>
                </span>
              </span>
              <span className="bots-template-summary-right">
                <span className="bots-disclosure-pill">{template ? 'Template' : 'Browse'}</span>
                <svg className="bots-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </span>
            </summary>
            <div className="bots-template-body">
              <TemplateGrid onPick={applyTemplate} title="" selectedId={template?.id} />
            </div>
          </details>}
          {!bot && <label className="bots-template-picker bots-template-summary bots-import">
            <span className="bots-template-summary-left">
              <span className="bots-option-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 15V4" /><path d="m7.5 8.5 4.5-4.5 4.5 4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
              </span>
              <span className="bots-template-summary-copy">
                <span className="bots-template-summary-title">Import bot instructions</span>
                <span className="bots-template-summary-sub">Use a JSON, Markdown or text file</span>
              </span>
            </span>
            <span className="bots-disclosure-pill">Choose file</span>
            <input type="file" aria-label="Import bot instructions" accept=".json,.md,.txt" onChange={async e => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (!file) return;
              try {
                if (file.size > 512 * 1024) throw Error('Choose a profile under 512 KB.');
                const profile = readBotProfile(await file.text(), file.name);
                setTemplate(null); setName(profile.name); setInstructions(profile.instructions);
                setSoul(profile.soul); setSoulOpen(Boolean(profile.soul)); setStarterPrompts(profile.starters);
                setAccess('research'); setKeys([]); setProjectDir(''); setSchedule('manual');
                setBrowser(false); setBrowserVisible(false); setComputer(false); setBuilder(false);
                setVoiceOver(false); setImageProvider(undefined); setVideoProvider(undefined);
                setError('');
                showToast('Review imported instructions before saving. Permissions and schedules were reset.', 'success');
              } catch (err) { setError(String(err)); }
            }} />
          </label>}
          {error && <p role="alert" className="bots-error">{error}</p>}
          <section className="bots-editor-card bots-editor-basics">
                <div className="bots-card-head">
                  <div>
                    <h4>Name &amp; job</h4>
                    <p className="bots-card-subtitle">A name and a clear job are all it needs.</p>
                  </div>
                </div>
                <div className="bots-identity">
                  <AvatarPicker value={avatar} onChange={setAvatar} />
                  <div className="bots-identity-name">
                    <label htmlFor="bot-name">Name</label>
                    <input id="bot-name" required maxLength={80} placeholder="e.g. Morning tech digest" value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                </div>
                <div className="bots-field-group">
                  <div className="bots-label-row">
                    <label htmlFor="bot-job">Job</label>
                    <span className="bots-label-meta">Loaded on every run</span>
                  </div>
                  <textarea id="bot-job" aria-describedby="bot-job-help" required rows={7} maxLength={20_000} placeholder="What is this bot for? Say what result you want, and where to save it." value={instructions} onChange={(e) => setInstructions(e.target.value)} />
                  <p id="bot-job-help" className="bots-helper">Each run starts a fresh agent with access to the bot’s saved files and recent chat.</p>
                </div>
          </section>
          {!moreOpen && missing.length > 0 && <p className="bots-helper bots-warn">This template works best with {missing.join(', ')}. Turn {missing.length > 1 ? 'them' : 'it'} on under More options.</p>}
          <details className="bots-more" open={moreOpen} onToggle={(e) => { if (e.target === e.currentTarget) setMoreOpen(e.currentTarget.open); }}
            onInvalidCapture={() => setMoreOpen(true)}>
            <summary>
              <span className="bots-disclosure-copy">
                <span className="bots-disclosure-title">More options</span>
                <span className="bots-disclosure-sub">{[selectedAgentName, ACCESS_OPTIONS.find((o) => o.value === access)?.label, scheduleSummary, activeToolCount ? `${activeToolCount} tool${activeToolCount > 1 ? 's' : ''} on` : ''].filter(Boolean).join(' · ')}</span>
              </span>
              <svg className="bots-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
            </summary>
          <div className="bots-editor-grid">
            <div className="bots-editor-main">
              <section className="bots-editor-card">
                <div className="bots-card-head">
                  <div>
                    <h4>Personality &amp; prompts</h4>
                    <p className="bots-card-subtitle">How it sounds, and quick ways to start a chat.</p>
                  </div>
                </div>
                <div className="bots-disclosures">
                  <details className="bots-disclosure bots-soul-settings" open={soulOpen} onToggle={(e) => setSoulOpen(e.currentTarget.open)}>
                    <summary>
                      <span className="bots-disclosure-left">
                        <span className="bots-option-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4Z" /><path d="M5 18l.9 2.1L8 21l-2.1.9L5 24l-.9-2.1L2 21l2.1-.9Z" /><path d="M19 15l.7 1.7L21.4 17l-1.7.7L19 19.4l-.7-1.7L16.6 17l1.7-.3Z" /></svg>
                        </span>
                        <span className="bots-disclosure-copy">
                          <span className="bots-disclosure-title">
                            <span>Soul</span>
                            <code className="bots-file-badge">SOUL.md</code>
                          </span>
                          <span className="bots-disclosure-sub">Identity, voice, principles and boundaries saved in its home folder</span>
                        </span>
                      </span>
                      <span className="bots-disclosure-right">
                        <span className={`bots-disclosure-pill${soul.trim() ? ' is-set' : ''}`}>{soul.trim() ? 'Configured' : 'Optional'}</span>
                        <svg className="bots-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </summary>
                    <div className="bots-disclosure-body">
                      <p id="bot-soul-help" className="bots-helper">Optional Markdown defining this bot’s identity, voice, principles and boundaries. Saved as <code>SOUL.md</code> in its home folder and loaded on every run.</p>
                      <textarea id="bot-soul" aria-label="SOUL.md" aria-describedby="bot-soul-help" rows={7} maxLength={MAX_BOT_SOUL} placeholder={DEFAULT_BOT_SOUL_TEMPLATE} value={soul} onChange={(e) => setSoul(e.target.value)} />
                      <div className="bots-soul-toolbar">
                        <span className="bots-char-count">{soul.length.toLocaleString()} / {MAX_BOT_SOUL.toLocaleString()}</span>
                        <div className="bots-soul-actions">
                          {!soul.trim()
                            ? <button type="button" className="bots-section-action" onClick={() => setSoul(DEFAULT_BOT_SOUL_TEMPLATE)}>Insert starter SOUL.md</button>
                            : <button type="button" className="bots-subtle" onClick={() => setSoul('')}>Clear</button>}
                        </div>
                      </div>
                    </div>
                  </details>
                  <details className="bots-disclosure bots-starter-settings">
                    <summary>
                      <span className="bots-disclosure-left">
                        <span className="bots-option-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M8 9h8" /><path d="M8 13h5" /></svg>
                        </span>
                        <span className="bots-disclosure-copy">
                          <span className="bots-disclosure-title">Suggested prompts</span>
                          <span className="bots-disclosure-sub">Up to three quick starters people can click in an empty chat</span>
                        </span>
                      </span>
                      <span className="bots-disclosure-right">
                        <span className={`bots-disclosure-pill${starterCount > 0 ? ' is-set' : ''}`}>{starterCount > 0 ? `${starterCount} custom` : 'Auto'}</span>
                        <svg className="bots-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </summary>
                    <div className="bots-disclosure-body">
                      <p className="bots-helper">Leave all fields blank to generate suggestions automatically from the bot’s job.</p>
                      <div className="bots-starter-list">
                        {botStarterPrompts({ name, instructions }).slice(0, MAX_BOT_STARTER_PROMPTS).map((prompt, index) => (
                          <input key={index} type="text" aria-label={`Suggested prompt ${index + 1}`} maxLength={MAX_BOT_STARTER_LENGTH}
                            placeholder={prompt} value={starterPrompts[index] ?? ''}
                            onChange={(event) => {
                              const value = event.currentTarget.value;
                              setStarterPrompts((previous) => {
                                const next = [...previous];
                                next[index] = value;
                                return next;
                              });
                            }} />
                        ))}
                      </div>
                    </div>
                  </details>
                </div>
              </section>
              <section className="bots-editor-card">
                <div className="bots-card-head">
                  <div>
                    <h4>Tools &amp; capabilities</h4>
                    <p className="bots-card-subtitle">Choose which apps, media providers and system actions this bot can use.</p>
                  </div>
                  {activeToolCount > 0 && <span className="bots-count-pill is-accent">{activeToolCount} active</span>}
                </div>
                <div className="bots-subsection">
                  <div className="bots-connectors-head">
                    <span className="bots-field-label">Connectors</span>
                    <button type="button" className="bots-section-action" onClick={() => openSettings('mcp')}>Manage in Settings</button>
                  </div>
                  <ConnectorPicker host={host} value={keys} onChange={setKeys} />
                  {missing.length > 0 && <p className="bots-helper bots-warn">This template works best with {missing.join(', ')}. Add it in Settings &gt; Connections{host === LOCAL_HOST ? '' : ', then share the sign-in with this box in Settings > Automations & bots'}.</p>}
                  {usesUnpickedConnectors(program, access) && <p className="bots-helper bots-warn">{program === 'agy'
                    ? 'With full access, this bot can also use every connector in Antigravity’s own settings, selected here or not.'
                    : 'This agent can use all globally configured connectors even when none are selected here.'}</p>}
                </div>
                <div className="bots-subsection">
                  <span className="bots-field-label">Abilities</span>
                  <div className="bots-options">
                    {host === LOCAL_HOST && <div className={`bots-ability-card${voiceOverEnabled ? ' is-active' : ''}`}>
                      <label className="bots-option bots-ability-toggle">
                        <span className="bots-option-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" x2="12" y1="19" y2="22" /></svg>
                        </span>
                        <span className="bots-option-text">
                          <span className="bots-option-title">Generate voice-overs</span>
                          <span className="bots-option-desc">{GLOBAL_MCP_ONLY.has(program)
                            ? 'This agent does not load per-bot tools.'
                            : program === 'agy'
                            ? 'Not available for Antigravity bots yet.'
                            : access === 'research'
                            ? 'Choose an access level that lets the bot write audio files.'
                            : 'Choose a voice in chat, request a playable sample, or let the bot pick for your script.'}</span>
                        </span>
                        <span className="bots-switch">
                          <input type="checkbox" checked={voiceOverEnabled} disabled={!canGenerateVoiceOver} onChange={(e) => setVoiceOver(e.target.checked)} />
                          <span className="bots-switch-track" aria-hidden="true" />
                        </span>
                      </label>
                      {voiceOverEnabled && <div className="bots-ability-controls">
                        <span className="bots-ability-label">Voice engine</span>
                        <Dropdown menuClassName="bots-dd-menu" ariaLabel="Voice-over provider" value={voiceOverProvider ?? ''}
                          onChange={(value) => {
                            if (value !== voiceOverProvider) setVoiceOverModel('');
                            setVoiceOverProvider(value as BackendReadAloudEngine);
                          }}
                          placeholder="Choose a TTS provider"
                          options={BOT_SPEECH_ENGINES.map(({ id, label }) => ({
                            value: id, label, icon: <ProviderBrandMark id={id} label={label} />,
                          }))} />
                        {voiceOverProvider && isLocalSpeechEngine(voiceOverProvider) && (
                          <BotSpeechModelPicker engine={voiceOverProvider} value={voiceOverModel} onChange={setVoiceOverModel} />
                        )}
                      </div>}
                    </div>}
                    {((host === LOCAL_HOST && canGenerateVoiceOver) || higgsfield) && <div className="bots-ability-card bots-media-ability">
                      <div className="bots-media-head">
                        <span className="bots-option-icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" /></svg>
                        </span>
                        <div className="bots-option-text">
                          <span className="bots-option-title">Image and video generation</span>
                          {host === LOCAL_HOST && canGenerateVoiceOver && <p className="bots-option-desc bots-ability-description">Choose backup providers for when the selected model can't generate media. Keys are managed in Settings &gt; Connections.</p>}
                        </div>
                      </div>
                      {higgsfield && <div className="bots-ability-connector">
                        <img src={higgsfield.icon} alt="" />
                        <div>
                          <strong>Higgsfield enabled</strong>
                          <span>Ask the bot to use Higgsfield for an image or video.</span>
                        </div>
                      </div>}
                      {host === LOCAL_HOST && canGenerateVoiceOver && <div className="bots-media-providers">
                        {(['image', 'video'] as const).map((kind) => {
                          const value = kind === 'image' ? imageProvider : videoProvider;
                          const setProvider = kind === 'image' ? setImageProvider : setVideoProvider;
                          const label = kind === 'image' ? 'Image fallback provider' : 'Video fallback provider';
                          const providers = botMediaProviders(kind);
                          return <div key={kind}>
                            <span className="bots-ability-label">{label}</span>
                            <Dropdown menuClassName="bots-dd-menu" ariaLabel={label} value={value ?? 'model'}
                              onChange={(id) => setProvider(providers.find((provider) => provider.id === id)?.id)}
                              options={[{ value: 'model', label: 'No fallback' }, ...providers.map(({ id, label }) => ({
                                value: id, label, icon: <ProviderBrandMark id={id} label={label} />,
                              }))]} />
                          </div>;
                        })}
                      </div>}
                    </div>}
                    <label className="bots-option">
                      <span className="bots-option-icon" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></svg>
                      </span>
                      <span className="bots-option-text">
                        <span className="bots-option-title">Use a web browser</span>
                        <span className="bots-option-desc">{host === LOCAL_HOST
                          ? 'Opens and uses real pages (sign-ups, forms, sites without an API) in Spacron’s built-in browser, isolated and hidden in the background. Web search works without it.'
                          : `Opens and uses real pages in a hidden browser on the box. The box needs Node, and a browser installed once with "${boxOs === 'linux' ? 'npx playwright install --with-deps chromium' : 'npx playwright install chromium'}".`}</span>
                      </span>
                      <span className="bots-switch">
                        <input type="checkbox" checked={browser} onChange={(e) => setBrowser(e.target.checked)} />
                        <span className="bots-switch-track" aria-hidden="true" />
                      </span>
                    </label>
                    {browser && host === LOCAL_HOST && <label className="bots-option nested">
                      <span className="bots-option-icon" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
                      </span>
                      <span className="bots-option-text">
                        <span className="bots-option-title">Show the browser while it works</span>
                        <span className="bots-option-desc">Opens a dedicated live browser beside Bots (separate from your project tabs) so you can watch the bot click and type. Leave it off to run hidden in the background.</span>
                      </span>
                      <span className="bots-switch">
                        <input type="checkbox" checked={browserVisible} onChange={(e) => setBrowserVisible(e.target.checked)} />
                        <span className="bots-switch-track" aria-hidden="true" />
                      </span>
                    </label>}
                    <label className="bots-option">
                      <span className="bots-option-icon" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" /></svg>
                      </span>
                      <span className="bots-option-text">
                        <span className="bots-option-title">Use the computer</span>
                        <span className={`bots-option-desc${computer && host === LOCAL_HOST && pcComputer !== 'ready' ? ' bots-warn' : ''}`}>{host === LOCAL_HOST
                    ? pcComputer === 'unsupported'
                      ? 'Sees and operates apps on this PC\'s screen, but this session does not allow it. On Linux, sign in with an X11 (Xorg) session instead of Wayland.'
                      : pcComputer === 'off'
                        ? 'Sees and operates apps on this PC\'s screen. Turn on Settings > Agents > Computer use first. Spacron asks you to allow each window it may control, unless Full access is on there too, so be there.'
                        : 'Sees and operates apps on this PC\'s screen. Spacron asks you to allow each window it may control, unless Settings > Agents > Computer use has Full access on, so be there when it runs.'
                    : boxOs === 'macos'
                      ? `Operates this Mac box's own screen: screenshots, clicks, typing. ${access === 'full' ? 'It can start programs.' : 'It can start programs only with Full access.'} Allow spacron-server under Screen Recording and Accessibility in System Settings once, and keep a user logged in.`
                      : boxOs === 'windows'
                        ? `Operates this Windows box's own desktop: screenshots, clicks, typing. ${access === 'full' ? 'It can start programs.' : 'It can start programs only with Full access.'} spacron-server must run in a logged-in desktop session (started at sign-in), not as a service.`
                        : `Gets its own virtual desktop on the box to open and operate apps, with no one watching. ${access === 'full' ? 'It can start programs there.' : 'It can start programs there only with Full access.'} The box needs this once: "sudo apt-get install -y xvfb xdotool imagemagick".`}</span>
                      </span>
                      <span className="bots-switch">
                        <input type="checkbox" checked={computer} onChange={(e) => setComputer(e.target.checked)} />
                        <span className="bots-switch-track" aria-hidden="true" />
                      </span>
                    </label>
                    <label className="bots-option">
                      <span className="bots-option-icon" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 4v4M9 14h.01M15 14h.01" /></svg>
                      </span>
                      <span className="bots-option-text">
                        <span className="bots-option-title">Can create other bots</span>
                        <span className="bots-option-desc">Bots it creates get no more access than it has, can't create bots themselves, and start with their schedule off until you turn it on.</span>
                      </span>
                      <span className="bots-switch">
                        <input type="checkbox" checked={builder} onChange={(e) => setBuilder(e.target.checked)} />
                        <span className="bots-switch-track" aria-hidden="true" />
                      </span>
                    </label>
                  </div>
                </div>
              </section>
              {bot && <ChatHistorySettings bot={bot} runs={runs} />}
            </div>
            <aside className="bots-editor-side">
              <section className="bots-editor-card">
                <div className="bots-card-head">
                  <div>
                    <h4>Runtime &amp; access</h4>
                    <p className="bots-card-subtitle">Where this bot runs and what it can touch.</p>
                  </div>
                </div>
                <div className="bots-field-group">
                  <span className="bots-field-label">Runs on</span>
                  <Dropdown menuClassName="bots-dd-menu" ariaLabel="Where the bot runs" value={host} onChange={(v) => { setHost(v); setModel(''); setKeys(templateKeys(template, v)); }} disabled={Boolean(bot)} options={hosts.length ? hosts : [{ value: host, label: host === LOCAL_HOST ? 'This PC' : 'Box (not connected)' }]} />
                  <p className="bots-helper">{host === LOCAL_HOST ? 'Runs while Spacron is open on this PC.' : 'Runs on the box, even while this laptop is closed.'}</p>
                </div>
                <div className="bots-field-group">
                  <span className="bots-field-label">Run with</span>
                  <Dropdown menuClassName="bots-dd-menu" ariaLabel="Bot agent" value={agent} onChange={(value) => { setAgent(value); setModel(''); }} placeholder="Choose an agent"
                    options={[...agents.map((a) => ({ value: a.command, label: a.name, icon: <AgentBrandMark command={a.command} name={a.name} className="bots-agent-mark" /> })),
                      ...interactiveAgents.map((a) => ({ value: a.command, label: `${a.name} (unavailable for bots)`, disabled: true })),
                      ...(agent && !agents.some((a) => a.command === agent) && !interactiveAgents.some((a) => a.command === agent)
                        ? [{ value: agent, label: `${agent} (not installed here)`, disabled: true }] : [])]} />
                  {agents.length ? <p className="bots-helper">Uses the agent CLI installed where the bot runs.</p>
                    : <p className="bots-error">Install an agent that supports unattended bot runs.</p>}
                </div>
                <div className="bots-field-group">
                  {program === 'dsh' ? <p className="bots-helper">DeepSeek Harness uses the model configured in its headless profile.</p> : <>
                    <span className="bots-field-label">Model</span>
                    <Dropdown menuClassName="bots-dd-menu" ariaLabel="Bot model" value={model} onChange={setModel} disabled={!reportedModels.length && !model}
                      options={[
                        { value: '', label: 'Agent default' },
                        ...reportedModels.map((entry) => ({ value: entry.id, label: entry.label, tooltip: entry.id })),
                        ...(savedModelMissing ? [{ value: model, label: `${model} (saved model)`, disabled: true }] : []),
                      ]} />
                    {modelHost && program && !currentCatalogue
                      ? <p className="bots-helper" role="status">Loading models from the agent…</p>
                      : !reportedModels.length && <p className="bots-helper">No model list reported. The agent can use its configured default.</p>}
                  </>}
                </div>
                <div className="bots-field-group user-only" role="group" aria-label="Permissions">
                  <span className="bots-field-label">Permissions</span>
                  <Dropdown menuClassName="bots-dd-menu user-only" ariaLabel="What the bot may do" value={access} onChange={(v) => setAccess(v as BotAccess)} options={ACCESS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
                  <p className={`bots-helper${access === 'full' ? ' bots-warn' : ''}`}>{usesAgentPermissions
                    ? 'This guides the bot’s instructions. The agent CLI enforces its own permissions.'
                    : ACCESS_OPTIONS.find((o) => o.value === access)?.detail}</p>
                </div>
                <div className="bots-field-group">
                  <span className="bots-field-label">Project folder</span>
                  {host === LOCAL_HOST
                    ? <Dropdown menuClassName="bots-dd-menu" ariaLabel="Project folder the bot may work in" value={projectDir}
                      onChange={(v) => { if (v === CHOOSE_FOLDER) void chooseProjectDir(); else setProjectDir(v); }}
                      options={[
                        { value: '', label: 'None' },
                        ...[...openProjects.values()].map((p) => ({ value: p.root_path, label: p.name, tooltip: p.root_path })),
                        ...(projectDir && ![...openProjects.values()].some((p) => p.root_path === projectDir) ? [{ value: projectDir, label: projectDir, tooltip: projectDir }] : []),
                        { value: CHOOSE_FOLDER, label: 'Choose a folder…' },
                      ]} />
                    : <input aria-label="Project folder on the box" placeholder="Full path on the box, or leave empty" value={projectDir} onChange={(e) => setProjectDir(e.target.value)} />}
                  <p className="bots-helper">{projectDir.trim()
                    ? access === 'research'
                      ? 'The bot can read this folder. Choose "Work in its folder" under Permissions to let it save results there too.'
                      : access === 'folder'
                        ? 'The bot can also save files here, besides its own folder, without full access. It is told to change only what you ask for.'
                        : 'With full access the bot can already write anywhere; this tells it where your project is.'
                    : 'Optional. A project the bot may also work in, so it can save results straight into it.'}</p>
                </div>
              </section>
              <section className="bots-editor-card">
                <div className="bots-card-head">
                  <div>
                    <h4>Schedule</h4>
                    <p className="bots-card-subtitle">Run manually or on a recurring cadence.</p>
                  </div>
                  <span className={`bots-disclosure-pill${schedule !== 'manual' && settings.enabled ? ' is-set' : ''}`}>
                    {schedule === 'manual' ? 'On demand' : settings.enabled ? 'Active' : 'Paused'}
                  </span>
                </div>
                <div className="bots-field-group">
                  <span className="bots-field-label">Cadence</span>
                  <Dropdown menuClassName="bots-dd-menu" ariaLabel="Bot schedule" value={schedule} onChange={(v) => setSchedule(v as BotSchedule)} options={SCHEDULES} />
                </div>
                {schedule !== 'manual' && <div className="bots-time-row">
                  <div>
                    <label htmlFor="bot-time">{schedule === 'hourly' ? 'Minute past the hour' : 'Time'}</label>
                    {schedule === 'hourly'
                      ? <input id="bot-time" type="number" min={0} max={59} value={Number(time.slice(3))} onChange={(e) => setTime(`09:${String(Math.min(59, Math.max(0, Number(e.target.value) || 0))).padStart(2, '0')}`)} />
                      : <input id="bot-time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />}
                  </div>
                  {schedule === 'weekly' && <div><span className="bots-field-label">Day</span>
                    <Dropdown menuClassName="bots-dd-menu" ariaLabel="Bot weekday" value={String(day)} onChange={(v) => setDay(Number(v))} options={WEEKDAYS.map((label, i) => ({ value: String(i), label }))} /></div>}
                </div>}
                {schedule !== 'manual' && <div className="bots-next-run-pill">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                  <span>Next run <strong>{next || 'choose a time'}</strong> ({timezone}){settings.enabled ? '' : '. Schedules are paused in Settings > Automations & bots.'}</span>
                </div>}
              </section>
            </aside>
          </div>
          </details>
        </div>
      </div>
      <footer className="bots-editor-footer">
        <div className="bots-editor-content">
          <p className="bots-footer-note">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
            <span>Bots run unattended. Each run stops after {settings.maxRunMinutes >= 60 ? `${settings.maxRunMinutes / 60} hour${settings.maxRunMinutes === 60 ? '' : 's'}` : `${settings.maxRunMinutes} minutes`} (Settings &gt; Automations &amp; bots), and you can stop it any time.</span>
          </p>
          <div className="bots-editor-actions">
            <button type="button" className="bots-action-btn" onClick={() => onDone(bot?.id ?? null)}>Cancel</button>
            <button type="submit" className="bots-primary bots-action-btn" disabled={!agents.some((a) => a.command === agent)}>{bot ? 'Save changes' : 'Create bot'}</button>
          </div>
        </div>
      </footer>
    </form>
  );
}

// ── a bot: chat and details ─────────────────────────────────────────────────

function BotView({ bot, runs, homeRoot, filesHost }: { bot: Bot; runs: BotRun[]; homeRoot: string; filesHost: HTMLDivElement | null }) {
  const hostName = useHostName();
  const [tab, setTab] = useState<'chat' | 'about'>('chat');
  const [editing, setEditing] = useState<false | 'details' | 'soul'>(false);
  const [browsingFiles, setBrowsingFiles] = useState(false);
  const [filesPaneActive, setFilesPaneActive] = useState(false);
  const [closeFilesNonce, setCloseFilesNonce] = useState(0);
  const botHomeDir = homeRoot ? `${homeRoot.replace(/[\\/]+$/, '')}/${bot.id}` : '';
  const botFilesRoot = bot.boxId === LOCAL_HOST ? (bot.projectDir || botHomeDir || '') : '';
  const active = runs.find((r) => r.status === 'running');
  const next = nextBotRun(bot);
  const chatState = useStore(botChats)[bot.id];
  const chats = useMemo(() => splitChats(chatState, runs), [chatState, runs]);
  function startChat() {
    startNextBotChat(bot.id, runs);
    setTab('chat');
  }
  function archive(target: ChatThread, archived: boolean) {
    setBotChatArchived(bot.id, target.id, archived);
    // Archiving the chat you are in starts the next one.
    if (archived && target.current) newBotChat(bot.id, runs);
  }
  /** Delete a whole chat from the timeline. Throws with a message for the chat to show. */
  async function removeChat(target: ChatThread) {
    await deleteBotChat(bot, target);
  }
  if (editing) return <><BotEditor bot={bot} runs={runs} focusSoul={editing === 'soul'} onDone={() => setEditing(false)} /><PanelSnow /></>;
  return (
    <div className="bots-view">
      <header className="bots-view-header">
        <button type="button" className="bots-back" onClick={() => selectedBotId.set(null)} aria-label="All bots">←</button>
        <BotAvatar avatar={bot.avatar} size={40} />
        <div className="bots-view-title">
          <h3><span title={bot.name}>{bot.name}</span> <StatusChip bot={bot} run={runs[0]} /></h3>
          <p>{hostName(bot.boxId)}{bot.schedule !== 'manual' ? ` · ${botScheduleLabel(bot)}` : ''}{next ? ` · next ${when(next)}` : ''}{bot.createdBy ? ` · made by ${bot.createdBy}` : ''}</p>
        </div>
        <div className="bots-tabs" role="tablist" aria-label="Bot views">
          <button type="button" role="tab" aria-selected={tab === 'chat'} onClick={() => setTab('chat')}>Chat</button>
          <button type="button" role="tab" aria-selected={tab === 'about'} onClick={() => setTab('about')}>About</button>
        </div>
        {botFilesRoot && (
          <button
            type="button"
            className={`bots-browser-toggle${filesPaneActive ? ' is-open' : ''}`}
            aria-pressed={filesPaneActive}
            title={filesPaneActive ? 'Hide Bot Files side pane' : 'Show Bot Files side pane'}
            onClick={() => {
              if (filesPaneActive) {
                setBrowsingFiles(false);
                setCloseFilesNonce((n) => n + 1);
              } else {
                setBotBrowserOpen(false);
                setTab('chat');
                setBrowsingFiles(true);
              }
            }}
          >
            Files
          </button>
        )}
        <BotBrowserToggle
          bot={bot}
          onOpen={() => {
            setBrowsingFiles(false);
            setCloseFilesNonce((n) => n + 1);
          }}
        />
        <CloseButton />
      </header>
      {tab === 'chat'
        ? (
          <BotChat
            key={bot.id}
            bot={bot}
            homeRoot={homeRoot}
            botFilesRoot={botFilesRoot}
            filesHost={filesHost}
            browsingFiles={browsingFiles}
            onBrowsingFilesChange={setBrowsingFiles}
            onFilesPaneActiveChange={setFilesPaneActive}
            closeFilesNonce={closeFilesNonce}
            active={active}
            chats={chats}
            onNewChat={startChat}
            onArchive={archive}
            onDelete={removeChat}
          />
        )
        : <><BotAbout bot={bot} runs={runs} homeRoot={homeRoot} active={active} onEdit={(section) => setEditing(section === 'soul' ? 'soul' : 'details')} /><PanelSnow /></>}
    </div>
  );
}

/**
 * A bot's chat, drawn with the structured chat's own pieces (UserTurn,
 * Markdown, Dots, the composer markup and TerminalChatView.css) so it looks
 * and reads exactly like a chat with an agent, and follows the same chat
 * appearance settings. No avatars beside the messages.
 */
function BotWebhook({ bot }: { bot: Bot }) {
  const hook = useStore(hooks)[bot.id];
  const [event, setEvent] = useState('issue.created');
  const [file, setFile] = useState(false);
  const [busy, setBusy] = useState(false);
  return <details className="bots-tools">
    <summary>Local event trigger{hook ? ' · On' : ''}</summary>
    <div className="bots-tools-body">
      <p>Run the saved job on this PC up to once a minute. Editing the bot or restarting Spacron disconnects the trigger.</p>
      {!hook && <select aria-label="Trigger type" value={file ? 'file' : 'webhook'} onChange={e => setFile(e.target.value === 'file')}>
        <option value="webhook">Local webhook</option><option value="file">File changed</option>
      </select>}
      {(hook ? !hook.token : file)
        ? <p>Choose a file the bot does not write to. Watching it does not grant the bot file access.</p>
        : <p>Send a POST request with the private header. Request bodies are ignored.</p>}
      {hook ? <>
        <code>{hook.url}</code>
        {hook.token && <button type="button" className="bots-primary" onClick={() => void navigator.clipboard.writeText('Authorization: Bearer ' + hook.token)
          .then(() => showToast('Private authorization header copied.', 'success'), () => showToast('Clipboard unavailable.', 'error'))}>Copy private header</button>}
        <p role="status">{hook.status}</p>
      </> : !file && <label>Event name <input value={event} maxLength={64} onChange={e => setEvent(e.target.value)} /></label>}
      <button type="button" className="bots-primary" disabled={busy} onClick={async () => {
        setBusy(true);
        try { if (hook) await stopHook(bot.id); else if (file || event) await startHook(bot.id, file ? '' : event); }
        catch (err) { showToast(String(err), 'error'); }
        finally { setBusy(false); }
      }}>{hook ? 'Disconnect' : file ? 'Choose file and start' : 'Start listening'}</button>
    </div>
  </details>;
}

function BotChat({
  bot,
  homeRoot,
  botFilesRoot,
  filesHost,
  browsingFiles,
  onBrowsingFilesChange,
  onFilesPaneActiveChange,
  closeFilesNonce,
  active,
  chats,
  onNewChat,
  onArchive,
  onDelete,
}: {
  bot: Bot; homeRoot: string; botFilesRoot: string; filesHost: HTMLDivElement | null;
  browsingFiles: boolean;
  onBrowsingFilesChange: (open: boolean) => void;
  onFilesPaneActiveChange: (active: boolean) => void;
  closeFilesNonce: number;
  active?: BotRun;
  chats: ChatThread[];
  onNewChat: () => void; onArchive: (chat: ChatThread, archived: boolean) => void;
  onDelete: (chat: ChatThread) => Promise<void>;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [deleting, setDeleting] = useState(false);
  async function deleteChat(target: ChatThread) {
    if (deleting) return;
    setDeleting(true); setError('');
    try { await onDelete(target); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setDeleting(false); }
  }
  // One timeline: every chat in order, with a divider where each one starts.
  // Messages always go to the newest chat, which is all the bot remembers.
  const current = chats.find((c) => c.current)!;
  const readOnly = current.archived;
  const [limit, setLimit] = useState(30);
  const { sections, hidden } = useMemo(() => botTimeline(chats, showArchived, limit), [chats, showArchived, limit]);
  const archivedCount = chats.filter((c) => c.archived).length;
  // Bot chats read like agent chats: anything left at its default under
  // Settings > Bots follows Settings > Chat.
  const appearance = followChatAppearance(useStore(botChatAppearance), useStore(chatAppearance));
  const visualsOn = useStore(botChatVisuals);
  const showTimes = useStore(botChatTimestamps);
  const showStarters = useStore(botChatSuggestedPrompts);
  const [draft, setDraft] = useState('');
  const [caret, setCaret] = useState(0);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState<string | null>(null);
  const allProjects = useStore(projects);
  const structuredRecords = useStore(structuredSessions);
  const projectThreads = useMemo(
    () => Object.values(structuredRecords)
      .filter((row) => !row.hidden && !row.archived && !row.arenaMetrics)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [structuredRecords],
  );
  const mention = !readOnly && !active ? mentionAt(draft, caret) : null;
  const menuKey = mention ? `@${mention.start}:${mention.query}` : null;
  const threadSuggestions: ComposerSuggestion[] = useMemo(() => {
    if (!mention || !menuKey || menuKey === menuDismissed) return [];
    const q = mention.query.toLowerCase();
    return projectThreads
      .filter((row) => {
        const proj = row.projectId ? allProjects.get(row.projectId)?.name ?? '' : 'No Project';
        return `${row.title || 'Untitled'} ${proj} ${row.provider}`.toLowerCase().includes(q);
      })
      .slice(0, 8)
      .map((row) => {
        const proj = row.projectId ? allProjects.get(row.projectId)?.name : 'No Project';
        return {
          kind: 'thread' as const,
          id: row.id,
          title: row.title || 'Untitled',
          agent: proj ? `${proj} · ${row.provider}` : row.provider,
        };
      });
  }, [mention, menuKey, menuDismissed, projectThreads, allProjects]);
  useEffect(() => setMenuIndex(0), [menuKey]);
  function pickThreadSuggestion(item: ComposerSuggestion) {
    if (!mention || item.kind !== 'thread') return;
    const target = projectThreads.find((row) => row.id === item.id);
    if (!target) return;
    const insert = threadToken(target, projectThreads) + ' ';
    const next = draft.slice(0, mention.start) + insert + draft.slice(caret);
    setDraft(next);
    const at = mention.start + insert.length;
    setCaret(at);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(at, at);
    });
  }
  const [busy, setBusy] = useState<'send' | 'stop' | null>(null);
  const [error, setError] = useState('');
  const [replies, setReplies] = useState<Record<string, { text: string; toolCount?: number }>>({});
  const [now, setNow] = useState(Date.now());
  const [pending, setPending] = useState<{ id: string; file: File; preview: string | null }[]>([]);
  const [imageViewer, setImageViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  function addFiles(files: Iterable<File>) {
    const list = [...files].filter((f) => f.size > 0 || f.type);
    if (!list.length) return;
    setPending((cur) => {
      const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
      if (list.length > room) setError(`Attach at most ${MAX_ATTACHMENTS} files to one message.`);
      return [...cur, ...list.slice(0, room).map((file) => ({ id: crypto.randomUUID(), file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null }))];
    });
  }
  function removePending(id: string) {
    setPending((cur) => { const gone = cur.find((p) => p.id === id); if (gone?.preview) URL.revokeObjectURL(gone.preview); return cur.filter((p) => p.id !== id); });
  }
  const scroller = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const dictation = useComposerDictation(textarea);
  const shown = useMemo(() => sections.flatMap((s) => s.runs), [sections]);
  // Follow the newest message unless the reader has scrolled up to older ones.
  const following = useRef(true);
  const suggestionsEnabled = useStore(chatFollowUpSuggestions);
  const latestRun = shown.filter((run) => run.startedAt >= current.id).at(-1);
  const [dismissedSuggestion, setDismissedSuggestion] = useState<string | null>(null);
  const [skippedPrompt, setSkippedPrompt] = useState('');
  const detected = !readOnly && !active && latestRun?.status === 'completed'
    ? replyPrompt(latestRun.id, stripFollowUp(replies[latestRun.id]?.text ?? '').trim()) : null;
  const promptCard = detected && detected.key !== skippedPrompt ? detected : null;
  const followUp = suggestionsEnabled && !active && !pending.length && latestRun?.status === 'completed' && dismissedSuggestion !== latestRun.id
    ? followUpSuggestion(replies[latestRun.id]?.text ?? '') : '';
  const finishedKey = shown.map((r) => `${r.id}:${r.status}`).join('|');
  const openImages = useCallback((images: string[], index: number) => {
    setImageViewer({ images: images.map((src, i) => ({ src, name: `Image ${i + 1}` })), index });
  }, []);

  // Fetch each run's reply, and again whenever its status changes: a reply
  // read while the run was still going may be empty or partial.
  // No "alive" guard: the list changing (a new message sent) must not throw
  // away a reply already on its way, which is then marked as fetched. This
  // chat is keyed per bot, so a late reply always belongs here.
  const fetchedAt = useRef<Record<string, BotRun['status']>>({});
  useEffect(() => {
    for (const run of shown) {
      if (!run.log || fetchedAt.current[run.id] === run.status) continue;
      fetchedAt.current[run.id] = run.status;
      void fetchBotLog(bot, run.id).then((log) => setReplies((r) => ({ ...r, [run.id]: { text: botChatReply(log), toolCount: log.toolCount } })))
        .catch(() => { delete fetchedAt.current[run.id]; });
    }
  }, [finishedKey]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void fetchBotLog(bot, active.id).then((log) => setReplies((r) => ({ ...r, [active.id]: { text: botChatReply(log), toolCount: log.toolCount } }))).catch(() => {});
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [active?.id]);
  const toBottom = () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  // A new message or a new chat always comes into view.
  useEffect(() => { following.current = true; toBottom(); }, [shown[shown.length - 1]?.id, current.id]);
  // Replies arrive after their messages are drawn; stay at the bottom for them.
  useEffect(() => { if (following.current) toBottom(); }, [replies]);
  // Grow the composer with its text, like the structured chat.
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [draft]);

  async function send(revision?: { text: string; paths: string[] }) {
    let text = revision?.text ?? draft.trim();
    if ((!text && !pending.length) || active || busy !== null || readOnly) return false;
    setBusy('send'); setError('');
    try {
      text = await secureOutgoing(text, botKeyTarget([bot]));
      const referencedThreads = threadIds(text, projectThreads);
      if (referencedThreads.length) {
        const terminalItems = referencedThreads.length <= 5 && !text.startsWith('/')
          ? await resolveReferencedTerminalThreads(referencedThreads, projectThreads)
          : new Map();
        text = threadPrompt(text, projectThreads, (id) => terminalItems.get(id) ?? recordItemsSnapshot(id));
      }
      // Upload first: the bot is told where each file landed in its folder.
      const paths = revision?.paths ?? [];
      if (!revision) for (const p of pending) paths.push(await attachToBot(bot, p.file));
      await sendBotMessage(bot.id, text, paths, current.id);
      if (!revision) {
        setDraft('');
        pending.forEach((p) => p.preview && URL.revokeObjectURL(p.preview));
        setPending([]);
      }
      await refreshBotState().catch((error) => setError(`Message sent. Could not refresh runs: ${String(error)}`));
    } catch (e) {
      if (revision) throw e;
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }
  // A visual's "send to this bot" button queues text for this bot (by id or name).
  const queued = useStore(botDraftQueue);
  useEffect(() => {
    const keys = [bot.id.toLowerCase(), bot.name.trim().toLowerCase()].filter((k) => queued[k]);
    if (!keys.length) return;
    const text = keys.map((k) => queued[k]).join('\n');
    botDraftQueue.update((q) => { const next = { ...q }; keys.forEach((k) => delete next[k]); return next; });
    setDraft((cur) => (cur.trim() ? `${cur.trim()}\n${text}` : text));
    requestAnimationFrame(() => textarea.current?.focus());
  }, [queued, bot.id, bot.name]);
  // A visual's "send to the bot" button fills the message box for review.
  function composeFromVisual(text: string) {
    setDraft((cur) => (cur.trim() ? `${cur.trim()}\n${text}` : text));
    requestAnimationFrame(() => textarea.current?.focus());
  }
  const [file, setFile] = useState<{ path: string; label: string; line?: number; resolving?: boolean } | null>(null);
  const fileRequest = useRef(0);
  const currentChatId = chats.find((chat) => chat.current)?.id;
  useLayoutEffect(() => {
    setFile(null);
    return () => { fileRequest.current++; };
  }, [currentChatId]);
  const botHomeDir = homeRoot ? `${homeRoot.replace(/[\\/]+$/, '')}/${bot.id}` : '';
  const openBotFile = useCallback(async (rawPath: string, line?: number) => {
    if (bot.boxId !== LOCAL_HOST) {
      showToast('File preview is available for bots running on this PC.', 'info');
      return;
    }
    let cleaned = rawPath.trim();
    if (/^file:\/\//i.test(cleaned)) {
      cleaned = cleaned.replace(/^file:\/\/\/?/i, '');
      if (!/^[A-Za-z]:/.test(cleaned) && !cleaned.startsWith('/')) cleaned = `/${cleaned}`;
      try { cleaned = decodeURIComponent(cleaned); } catch { /* keep raw */ }
    }
    if (!cleaned) return;
    const request = ++fileRequest.current;
    let target = cleaned;
    if (!/^([A-Za-z]:[\\/]|\/)/.test(cleaned)) {
      const rel = cleaned.replace(/^\.[\\/]+/, '');
      const homeCandidate = botHomeDir ? `${botHomeDir}/${rel}` : '';
      const projectCandidate = bot.projectDir ? `${bot.projectDir.replace(/[\\/]+$/, '')}/${rel}` : '';
      if (homeCandidate && projectCandidate) {
        setFile({ path: homeCandidate, label: cleaned, line, resolving: true });
        const inHome = await invoke('fs_get_file_info', { path: homeCandidate }).then(() => true, () => false);
        target = inHome ? homeCandidate : projectCandidate;
      } else {
        target = homeCandidate || projectCandidate;
      }
    }
    if (target && request === fileRequest.current) {
      setFile({ path: target, label: cleaned, line });
    } else if (!target) {
      showToast('This bot has no folder to resolve the file link.', 'error');
    }
  }, [bot.boxId, bot.projectDir, botHomeDir]);
  const openBotUrl = useCallback((url: string) => {
    if (isElectronRuntime()) {
      const ownerId = bot.id.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
      openOrFocusBotBrowserUrl(url, {
        partition: `${BOT_PARTITION_PREFIX}${ownerId || 'default'}`,
        botName: bot.name,
      });
      return;
    }
    void openUrlInPreviewPanel(url);
  }, [bot.id, bot.name]);
  const richContext = useMemo<RichContextValue>(() => ({
    onLinkHover: () => {},
    cwd: bot.projectDir || botHomeDir || null,
    parentSessionId: null,
    diffs: false,
    onOpenFile: (path, line) => { void openBotFile(path, line); },
    onOpenUrl: openBotUrl,
    onOpenImage: openImages,
    alsoIn: botHomeDir || null,
    renderNested: () => null,
  }), [bot.projectDir, botHomeDir, openBotFile, openBotUrl, openImages]);
  async function stop() {
    if (!active) return;
    setBusy('stop'); setError('');
    try { await stopBotRun(bot, active.id); await refreshBotState(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const fileViewerResize = useChatFileViewerResize(BOT_CHAT_FILE_VIEWER_WIDTH_KEY);
  const filesPaneVisible = Boolean(file || (botFilesRoot && browsingFiles));
  useEffect(() => {
    onFilesPaneActiveChange(filesPaneVisible);
    if (filesPaneVisible) setBotBrowserOpen(false);
  }, [filesPaneVisible, onFilesPaneActiveChange]);
  useEffect(() => {
    if (!closeFilesNonce) return;
    fileRequest.current++;
    setFile(null);
    onBrowsingFilesChange(false);
  }, [closeFilesNonce, onBrowsingFilesChange]);
  const suggestions = botStarterPrompts(bot);
  const agentName = getAgentRoster().find((agent) => agent.command === bot.agent)?.name ?? agentProgram(bot.agent);
  const filesNodes = filesPaneVisible ? (
    <>
      {botFilesRoot && browsingFiles && (
        <StandaloneChatFiles
          key={botFilesRoot}
          root={botFilesRoot}
          title="Bot files"
          hidden={Boolean(file)}
          resizing={fileViewerResize.resizing}
          onResizeStart={fileViewerResize.onResizeStart}
          onResizeReset={fileViewerResize.onResizeReset}
          onResizeStep={fileViewerResize.onResizeStep}
          onOpenFile={(path) => void openBotFile(path)}
          onClose={() => onBrowsingFilesChange(false)}
        />
      )}
      {file && (
        <ChatFileViewer
          key={JSON.stringify([file.path, file.line])}
          {...file}
          readOnly
          resizing={fileViewerResize.resizing}
          onResizeStart={fileViewerResize.onResizeStart}
          onResizeReset={fileViewerResize.onResizeReset}
          onResizeStep={fileViewerResize.onResizeStep}
          onBack={botFilesRoot ? () => {
            fileRequest.current++;
            setFile(null);
            onBrowsingFilesChange(true);
          } : undefined}
          onClose={() => { fileRequest.current++; setFile(null); }}
          onOpenFile={(path) => void openBotFile(path)}
          onOpenUrl={openBotUrl}
          onSendComments={(prompt) => {
            setDraft((current) => (current.trim() ? `${current.trim()}\n\n${prompt}` : prompt));
            requestAnimationFrame(() => textarea.current?.focus());
          }}
        />
      )}
    </>
  ) : null;
  return (
    <ChatLinkOpenerContext.Provider value={openBotUrl}>
    <RichContext.Provider value={richContext}>
    <div
      className={`terminal-chat-view structured-chat-view bots-structured-chat${filesPaneVisible && !filesHost ? ' has-chat-file' : ''}${!filesHost && fileViewerResize.resizing ? ' is-resizing-chat-file' : ''}${dragging ? ' bots-dropping' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
      data-chat-font={appearance.font === 'app' ? undefined : appearance.font === 'system' || appearance.font === 'terminal' ? appearance.font : 'custom'}
      data-chat-font-size={appearance.fontSize == null ? undefined : 'set'}
      data-chat-width={appearance.width}
      onPointerMove={markPointerMessage}
      onPointerLeave={clearPointerMessage}
      data-timestamps={showTimes ? '' : undefined}
      data-contrast={appearance.contrast !== 100 ? '' : undefined}
      data-match-terminal={appearance.matchTerminal ? '' : undefined}
      style={{
        '--tc-code-size': `${appearance.codeFontSize}px`,
        '--tc-font-family': `"${appearance.font}", system-ui, sans-serif`,
        ...contrastVars(appearance.contrast, appearance.matchTerminal),
        ...(appearance.fontSize == null ? {} : { '--tc-font-size': `${appearance.fontSize}px` }),
        ...fileViewerResize.styleVars,
      } as React.CSSProperties}
    >
      {filesNodes && (filesHost
        ? createPortal(
          <div
            className={`side-files-dock${fileViewerResize.resizing ? ' is-resizing' : ''}`}
            style={fileViewerResize.styleVars}
          >
            {filesNodes}
            <PanelSnow />
          </div>,
          filesHost,
        )
        : filesNodes)}
      <HolidaySnow />
      <div className="bots-chat-bar">
        {archivedCount > 0 && <button type="button" className="bots-chat-bar-btn" aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? 'Hide archived' : `Archived (${archivedCount})`}
        </button>}
        <span className="bots-chat-bar-spacer" />
        <button type="button" className="bots-chat-bar-btn primary" disabled={Boolean(active)} title="Start a new conversation with this bot" onClick={onNewChat}>New chat</button>
      </div>
      <div className="terminal-chat-transcript">
        <div className="terminal-chat-scroll" ref={scroller} onScroll={(e) => { const el = e.currentTarget; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
          <div className="terminal-chat-thread">
            {hidden > 0 && <button type="button" className="bots-chat-bar-btn bots-chat-earlier" onClick={() => { following.current = false; setLimit((n) => n + 30); }}>Show earlier messages</button>}
            {!shown.length && sections.length <= 1 && !hidden && <div className="bots-chat-empty">
              <BotAvatar avatar={bot.avatar} size={64} />
              <h3>{bot.name}</h3>
              <p>{bot.canCreateBots
                ? 'Describe a recurring task, a schedule, or a workflow you want a bot to handle.'
                : 'Ask this bot what it can do, or give it a task to start.'}</p>
              {showStarters && <div className="bots-chat-suggestions" role="group" aria-label="Starter prompts">
                {suggestions.map((prompt) => (
                  <button key={prompt} type="button" disabled={Boolean(active) || busy !== null} onClick={() => { setDraft(prompt); textarea.current?.focus(); }}>
                    <span>{prompt}</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
                  </button>
                ))}
              </div>}
            </div>}
            {sections.map(({ chat, runs }) => <section key={chat.id} className="bots-chat-section">
              {(sections.length > 1 || runs.length > 0 || hidden > 0) && <ChatDivider
                chat={chat}
                deleting={deleting}
                onArchive={onArchive}
                onDelete={deleteChat}
              />}
              {chat.current && !runs.length && sections.length > 1 && <div className="terminal-chat-notice">{bot.name} starts fresh from here.</div>}
              {runs.map((run) => {
              const response = replies[run.id];
              const fullReply = response && stripFollowUp(response.text).trim();
              const reply = promptCard && run.id === latestRun?.id ? promptCard.intro : fullReply;
              const toolCount = response?.toolCount ?? 0;
              const segments = reply ? splitReply(reply) : [];
              const replyText = visualReplyText(segments);
              const replyTime = run.finishedAt ?? run.startedAt;
              // A bot on a server keeps its files there; only links can be shown from it.
              const media = replyMedia(replyText).filter((ref) => bot.boxId === LOCAL_HOST || /^https:/i.test(ref.path));
              return <div key={run.id} className="bots-exchange">
                {run.message
                  ? <div className="tcr-msg user">
                    <SentTurn bot={bot} run={run} />
                    {run.message !== FILES_ONLY_MESSAGE && stripFollowUp(run.message) && <MessageActions
                      align="end"
                      text={stripFollowUp(run.message)}
                      time={run.startedAt}
                      canResend={chat.current && !active && busy === null}
                      onResend={(text) => send({ text, paths: run.attachments ?? [] })}
                    />}
                  </div>
                  : <div className="terminal-chat-notice">{run.trigger === 'schedule' ? 'Scheduled run' : 'Run started'} · {clock(run.startedAt)}</div>}
                {toolCount > 0 && <div className="terminal-chat-notice">Used {toolCount} {toolCount === 1 ? 'tool' : 'tools'}</div>}
                {reply && <div className="tcr-msg">
                  <div className="terminal-chat-agent">
                    {media.length > 0 && <ChatMedia media={media} root={bot.projectDir || botHomeDir || null} alsoIn={botHomeDir || null} onOpenImage={openImages} />}
                    {segments.map((segment, i) => segment.type === 'text'
                      ? <Markdown key={`t${i}`} text={segment.text} onOpenImage={openImages} />
                      : visualsOn && <BotVisual key={`v${i}-${segment.visual.file}`} bot={bot} visual={segment.visual} status={run.status} onCompose={composeFromVisual} onOpenFile={(path, line) => void openBotFile(path, line)} />)}
                  </div>
                  <MessageActions text={replyText} time={replyTime} replyId={replyText ? `bot:${bot.id}:${run.id}` : undefined} />
                </div>}
                {run.status === 'running' && <div className="terminal-chat-working"><Dots /><span>{bot.name} is working · {Math.max(0, Math.round((now - run.startedAt) / 1000))}s</span></div>}
                {run.status === 'missed' && <div className="terminal-chat-notice">Missed its scheduled time.</div>}
                {run.status === 'completed' && !fullReply && replies[run.id] !== undefined && <div className="terminal-chat-notice">No reply.</div>}
                {(run.status === 'failed' || run.status === 'stopped' || run.status === 'interrupted') && (
                  <div className={run.status === 'failed' ? 'terminal-chat-error' : 'terminal-chat-notice'} role={run.status === 'failed' ? 'alert' : undefined}>
                    <span>{STATUS_LABEL[run.status]}{run.detail ? `: ${run.detail}` : ''}</span>
                  </div>
                )}
              </div>;
              })}
            </section>)}
          </div>
        </div>
      </div>
      <div className="terminal-chat-dock">
        {error && <div className="terminal-chat-error" role="alert"><span>{error}</span></div>}
        {promptCard && <AskCard key={promptCard.key} questions={promptCard.questions}
          onSkip={() => setSkippedPrompt(promptCard.key)}
          onSubmit={answers => {
            const text = formatTextAskReply(promptCard.questions, answers);
            void send({ text, paths: [] }).catch(e => setError(String(e)));
          }} />}
        {threadIds(draft, projectThreads).map((id) => {
          const row = projectThreads.find((entry) => entry.id === id);
          const proj = row?.projectId ? allProjects.get(row.projectId)?.name : row?.standalone ? 'No Project' : null;
          return (
            <small key={`thread-${id}`}>
              Sharing recent messages from {row ? row.title || 'Untitled' : 'an unavailable chat'}{proj ? ` in ${proj}` : ''}
              {row && (
                <>
                  {' · '}
                  <button type="button" className="terminal-chat-inline-link" onClick={() => void openSpacronLink(`spacron-thread://${row.id}`)}>Open thread</button>
                </>
              )}
            </small>
          );
        })}
        <div className="terminal-chat-composer">
          {threadSuggestions.length > 0 && (
            <ComposerMenu
              items={threadSuggestions}
              active={Math.min(menuIndex, threadSuggestions.length - 1)}
              title="Project chats"
              onHover={setMenuIndex}
              onPick={pickThreadSuggestion}
            />
          )}
          {pending.length > 0 && (
            <div className="terminal-chat-attachments">
              {pending.map((p, index) => (
                <div key={p.id} className="terminal-chat-attachment" title={p.file.name}>
                  {p.preview ? (
                    <button
                      type="button"
                      className="terminal-chat-attachment-thumb"
                      aria-label={`Preview ${p.file.name}`}
                      onClick={() => {
                        const items = pending
                          .filter((item): item is { id: string; file: File; preview: string } => Boolean(item.preview))
                          .map((item) => ({ src: item.preview, name: item.file.name }));
                        const start = items.findIndex((item) => item.src === p.preview);
                        if (start >= 0) setImageViewer({ images: items, index: start });
                      }}
                    >
                      <img src={p.preview} alt="" />
                    </button>
                  ) : (
                    <span className="terminal-chat-attachment-thumb">
                      <span className="terminal-chat-attachment-icon">{(p.file.name.split('.').pop() || 'FILE').slice(0, 4).toUpperCase()}</span>
                    </span>
                  )}
                  <button type="button" className="terminal-chat-attachment-remove" aria-label={`Remove ${p.file.name}`} disabled={busy === 'send'} onClick={() => removePending(p.id)}>
                    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                  </button>
                  {index === 0 && pending.length > 1 && <span className="terminal-chat-attachment-count">{pending.length}</span>}
                </div>
              ))}
            </div>
          )}
          <PastedKeyList draft={draft} setDraft={setDraft} />
          <textarea
            ref={textarea}
            className={dictation !== 'idle' ? 'dictation-textarea-live' : undefined}
            onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); addFiles(files); } else pasteKeysPrivately(e, setDraft, botKeyTarget([bot])); }}
            rows={1}
            value={draft}
            placeholder={followUp && !draft && !readOnly ? followUp : readOnly ? 'This chat is archived. Unarchive it, or start a new chat.' : active ? `${bot.name} is working… (Stop to send something new)` : `Message ${bot.name} (type @ to reference a project chat)`}
            disabled={Boolean(active) || readOnly}
            onChange={(e) => {
              if (latestRun) setDismissedSuggestion(latestRun.id);
              setDraft(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setMenuDismissed(null);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={(e) => {
              if (threadSuggestions.length && !e.nativeEvent.isComposing) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const delta = e.key === 'ArrowDown' ? 1 : -1;
                  setMenuIndex((i) => (i + delta + threadSuggestions.length) % threadSuggestions.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  pickThreadSuggestion(threadSuggestions[Math.min(menuIndex, threadSuggestions.length - 1)]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMenuDismissed(menuKey);
                  return;
                }
              }
              if (e.key === 'ArrowRight' && !e.nativeEvent.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !draft && followUp) {
                e.preventDefault(); setDraft(followUp); return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
              if (e.key === 'Escape' && active) { e.preventDefault(); void stop(); }
            }}
          />
          <DictationWaveformBar phase={dictation} />
          <div className="terminal-chat-composer-bar">
            <button type="button" className="terminal-chat-icon-btn" title="Attach files (or paste or drop them here)" aria-label="Attach files" disabled={Boolean(active) || busy !== null} onClick={() => fileInput.current?.click()}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" /></svg>
            </button>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
            <span className="terminal-chat-pill bots-chat-agent" title={bot.model ? `${agentName} · ${bot.model}` : agentName}>
              <AgentBrandMark command={bot.agent} name={agentName} className="bots-agent-mark" />
              <span className="terminal-chat-pill-label">{agentName}{bot.model ? ` · ${bot.model}` : ''}</span>
            </span>
            {(() => {
              const tools = [bot.computerUse && 'Computer use', bot.browser && 'Browser', ...botConnectorNames(bot)].filter(Boolean) as string[];
              return tools.length > 0 && <span className="terminal-chat-pill" title={tools.join(', ')}><span className="terminal-chat-pill-label">{tools.length} tool{tools.length === 1 ? '' : 's'}</span></span>;
            })()}
            <span className="terminal-chat-bar-spacer" />
            <button
              type="button"
              className={`terminal-chat-icon-btn${dictation !== 'idle' ? ' recording' : ''}`}
              title={dictation !== 'idle' ? 'Stop dictation' : 'Dictate a message'}
              aria-label={dictation !== 'idle' ? 'Stop dictation' : 'Dictate a message'}
              aria-pressed={dictation !== 'idle'}
              disabled={dictation === 'idle' && (Boolean(active) || readOnly)}
              onClick={() => { textarea.current?.focus(); toggleTerminalTranscription(); }}
            >
              <DictationIcon phase={dictation} />
            </button>
            <LiveAgentVoice
              key={bot.id}
              disabled={readOnly}
              historyContext={{ projectName: bot.name }}
              agentState={{
                busy: Boolean(active) || busy !== null,
                waitingForApproval: false,
                reply: (latestRun ? replies[latestRun.id]?.text ?? '' : '').slice(-6000),
              }}
              onSend={async (text) => {
                if (readOnly) throw new Error('This bot chat is read-only.');
                if (active || busy !== null) return 'The bot is currently running. Wait for it to finish before sending another request.';
                await send({ text, paths: [] });
                return 'Sent to the bot. Check agent_status for progress.';
              }}
              onStop={async () => {
                if (!active) return 'The bot is not currently running.';
                await stop();
                return 'Stopped the current bot run.';
              }}
            />
            {active ? (
              <button type="button" className="terminal-chat-send stop" title="Stop (Esc)" aria-label="Stop" disabled={busy !== null} onClick={() => void stop()}>
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2.2" fill="currentColor" /></svg>
              </button>
            ) : (
              <button type="button" className="terminal-chat-send bots-composer-send" title="Send (Enter)" disabled={readOnly || busy !== null || (!draft.trim() && !pending.length)} onClick={() => void send()}>
                <span>{busy === 'send' && pending.length ? 'Uploading…' : busy === 'send' ? 'Sending…' : 'Send'}</span>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 12.5V3.5M4 7.5 8 3.5 12 7.5" /></svg>
              </button>
            )}
          </div>
        </div>
      </div>
      {imageViewer && (
        <ImageViewer
          images={imageViewer.images}
          startIndex={imageViewer.index}
          onClose={() => setImageViewer(null)}
          onSaveAnnotation={(target, pngBytes) => {
            const copy = new Uint8Array(pngBytes.byteLength);
            copy.set(pngBytes);
            const blob = new Blob([copy], { type: 'image/png' });
            const blobUrl = URL.createObjectURL(blob);
            const fileName = /\.png$/i.test(target.name) ? target.name : `${target.name.replace(/\.[^.]+$/, '') || 'image'}.png`;
            const nextFile = new File([blob], fileName, { type: 'image/png' });
            setPending((current) =>
              current.map((entry) => {
                if (entry.preview !== target.src) return entry;
                if (entry.preview) URL.revokeObjectURL(entry.preview);
                return { ...entry, file: nextFile, preview: blobUrl };
              }),
            );
            setImageViewer((current) =>
              current
                ? {
                    ...current,
                    images: current.images.map((entry) =>
                      entry.src === target.src ? { ...entry, src: blobUrl, name: fileName } : entry,
                    ),
                  }
                : null,
            );
          }}
        />
      )}
    </div>
    </RichContext.Provider>
    </ChatLinkOpenerContext.Provider>
  );
}

/** Where one chat starts in the timeline, with what can be done to that chat. */
function ChatDivider({ chat, deleting, onArchive, onDelete }: {
  chat: ChatThread; deleting: boolean;
  onArchive: (chat: ChatThread, archived: boolean) => void;
  onDelete: (chat: ChatThread) => void;
}) {
  // Delete arms on the first click and deletes on a second within 3 seconds.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  const first = chat.runs[chat.runs.length - 1];
  const working = chat.runs.some((r) => r.status === 'running');
  const empty = !chat.runs.length && chat.current;
  return (
    <div className="bots-chat-divider">
      <span className="bots-chat-divider-label" title={chat.title}>
        {chat.archived ? 'Archived · ' : ''}{chat.title}{first ? ` · ${when(first.startedAt)}` : ''}
      </span>
      {!empty && <>
        <button type="button" onClick={() => onArchive(chat, !chat.archived)}>{chat.archived ? 'Unarchive' : 'Archive'}</button>
        <button
          type="button"
          className={armed ? 'armed' : undefined}
          disabled={deleting || working}
          aria-label={armed ? `Confirm: delete chat ${chat.title}` : `Delete chat ${chat.title}`}
          title={working ? 'Stop the run first' : armed ? 'Click again to delete for good' : 'Delete this chat and everything in it'}
          onClick={() => {
            if (!armed) { setArmed(true); return; }
            setArmed(false);
            onDelete(chat);
          }}
        >
          {armed ? 'Delete?' : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" /></svg>
          )}
        </button>
      </>}
    </div>
  );
}

/** A message you sent, with its attachments: images as thumbnails, other files as chips. */
/**
 * One interactive visual from a bot's reply. The page lives in the bot's home
 * (here or on a box), so it is fetched first; until then, or if it never
 * arrives, the card says so rather than showing a broken frame. A page that was
 * not there yet is tried again when the run's status changes.
 */
function BotVisual({ bot, visual, status, onCompose, onOpenFile }: {
  bot: Bot;
  visual: { file: string; title: string | null };
  status: BotRun['status'];
  onCompose: (text: string) => void;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const [state, setState] = useState<{ spot: ChatVisualsSpot } | { error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void botVisualSpot(bot, visual.file)
      .then((spot) => { if (alive) setState({ spot }); })
      .catch((e) => { if (alive) setState({ error: e instanceof Error ? e.message : String(e) }); });
    return () => { alive = false; };
  }, [bot.id, bot.boxId, visual.file, status]);
  if (state && 'spot' in state) return <ChatVisual visual={visual} spot={state.spot} onCompose={onCompose} onOpenFile={onOpenFile} botMode />;
  return <ChatVisualStatus title={visual.title ?? visual.file}
    text={state ? (status === 'running' ? 'Waiting for the bot to finish this visual…' : `Could not load this visual. ${state.error}`) : 'Loading visual…'} />;
}

function SentTurn({ bot, run }: { bot: Bot; run: BotRun }) {
  const files = run.attachments ?? [];
  const [images, setImages] = useState<string[]>([]);
  const key = files.join('|');
  useEffect(() => {
    let alive = true;
    void Promise.all(files.map((f) => attachmentPreview(bot, f))).then((urls) => { if (alive) setImages(urls.filter((u): u is string => Boolean(u))); });
    return () => { alive = false; };
  }, [key]);
  const others = files.filter((f) => !/\.(png|jpe?g|gif|webp)$/i.test(f));
  const text = run.message === FILES_ONLY_MESSAGE ? '' : stripFollowUp(run.message ?? '');
  return <>
    <UserTurn text={text} images={images} onOpenImage={() => {}} />
    {others.length > 0 && <div className="bots-sent-files">{others.map((f) => <span key={f} className="terminal-chat-pill" title={f}><span className="terminal-chat-pill-label">{f.replace(/^attachments\/[0-9a-f]{8}-/, '')}</span></span>)}</div>}
  </>;
}

const preview = (text: string) => text.length > 120 ? `${text.slice(0, 120)}…` : text;

function BotAbout({ bot, runs, homeRoot, active, onEdit }: { bot: Bot; runs: BotRun[]; homeRoot: string; active?: BotRun; onEdit: (section?: 'details' | 'soul') => void }) {
  const hostName = useHostName();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openLog, setOpenLog] = useState<{ id: string; text: string } | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const access = ACCESS_OPTIONS.find((o) => o.value === bot.access);
  const connectors = botConnectorNames(bot);
  const agentName = getAgentRoster().find((agent) => agent.command === bot.agent)?.name ?? agentProgram(bot.agent);
  const next = nextBotRun(bot);
  const latest = runs[0];
  const homePath = homeRoot ? `${homeRoot}/${bot.id}` : '';
  const imageFallback = bot.imageProvider ? botMediaProviders('image').find((p) => p.id === bot.imageProvider)?.label ?? bot.imageProvider : null;
  const videoFallback = bot.videoProvider ? botMediaProviders('video').find((p) => p.id === bot.videoProvider)?.label ?? bot.videoProvider : null;
  const voiceProviderLabel = bot.voiceOver ? (BOT_SPEECH_ENGINES.find(({ id }) => id === bot.voiceOverProvider)?.label ?? 'On') : null;

  function copyPath(path: string) {
    void navigator.clipboard?.writeText(path).then(() => {
      setCopiedPath(path);
      setTimeout(() => setCopiedPath((current) => (current === path ? null : current)), 1800);
    }).catch(() => {});
  }
  async function runNow() {
    setBusy(true); setError('');
    try { await runBotNow(bot.id); await refreshBotState(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  async function toggleLog(run: BotRun) {
    if (openLog?.id === run.id) { setOpenLog(null); return; }
    try { const log = await fetchBotLog(bot, run.id); setOpenLog({ id: run.id, text: log.text || '(Nothing printed.)' }); } catch (e) { setOpenLog({ id: run.id, text: `Could not read the output: ${String(e)}` }); }
  }
  return (
    <div className="bots-body">
      <div className="bots-detail">
        {error && <p role="alert" className="bots-error">{error}</p>}
        <section className="bots-about-hero" aria-label="Bot summary">
          <div className="bots-about-hero-top">
            <div className="bots-about-identity">
              <BotAvatar avatar={bot.avatar} size={48} />
              <div className="bots-about-identity-copy">
                <div className="bots-about-title-row">
                  <h4>{bot.name}</h4>
                  <StatusChip bot={bot} run={latest} />
                </div>
                <p className="bots-about-subtitle">
                  {hostName(bot.boxId)}
                  {bot.schedule !== 'manual' ? ` · ${botScheduleLabel(bot)}` : ' · On demand'}
                  {bot.createdBy ? ` · Made by ${bot.createdBy}` : ''}
                </p>
              </div>
            </div>
            <div className="bots-actions">
              {active
                ? <button type="button" className="bots-stop" onClick={() => void stopBotRun(bot, active.id).then(() => refreshBotState())}>
                    <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="currentColor" /></svg>
                    <span>Stop</span>
                  </button>
                : <button type="button" className="bots-primary bots-action-btn" disabled={busy} onClick={() => void runNow()}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4" /></svg>
                    <span>{busy ? 'Starting…' : 'Run now'}</span>
                  </button>}
              {bot.schedule !== 'manual' && <button type="button" className="bots-action-btn" onClick={() => toggleBot(bot.id)}>{bot.enabled ? 'Pause schedule' : 'Turn on schedule'}</button>}
              <button type="button" className="bots-action-btn" onClick={() => onEdit('details')}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                <span>Edit</span>
              </button>
              {confirmDelete ? <div className="bots-confirm-group">
                <span className="bots-confirm">Delete bot? Folder stays.</span>
                <button type="button" className="bots-danger" disabled={Boolean(active)} onClick={() => removeBot(bot.id)}>Delete</button>
                <button type="button" onClick={() => setConfirmDelete(false)}>Keep</button>
              </div> : <button type="button" className="bots-subtle" disabled={Boolean(active)} title={active ? 'Stop the run first' : 'Delete this bot'} onClick={() => setConfirmDelete(true)}>Delete</button>}
            </div>
          </div>
          <div className="bots-about-stats">
            <div className="bots-stat">
              <span className="bots-stat-label">Schedule</span>
              <span className="bots-stat-value">{bot.schedule === 'manual' ? 'Manual' : botScheduleLabel(bot)}</span>
              <span className="bots-stat-sub">{next ? `Next ${when(next)}` : bot.schedule === 'manual' ? 'Runs when you ask' : 'Schedule paused'}</span>
            </div>
            <div className="bots-stat">
              <span className="bots-stat-label">Agent</span>
              <span className="bots-stat-value bots-about-agent">
                <AgentBrandMark command={bot.agent} name={agentName} className="bots-agent-mark" />
                <span>{agentName}</span>
              </span>
              <span className="bots-stat-sub" title={bot.model ?? undefined}>{bot.model || 'Agent default model'}</span>
            </div>
            <div className="bots-stat">
              <span className="bots-stat-label">Permissions</span>
              <span className="bots-stat-value">{access?.label ?? bot.access}</span>
              <span className="bots-stat-sub">{bot.projectDir ? 'Home + project folder' : bot.access === 'research' ? 'Read only' : 'Home folder'}</span>
            </div>
            <div className="bots-stat">
              <span className="bots-stat-label">Activity</span>
              <span className="bots-stat-value">{runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}` : 'No runs yet'}</span>
              <span className="bots-stat-sub">{latest ? `${STATUS_LABEL[latest.status]} · ${when(latest.startedAt)}` : 'Ready to start'}</span>
            </div>
          </div>
        </section>
        {bot.createdBy && bot.schedule !== 'manual' && !bot.enabled && <p className="bots-note">{bot.createdBy} created this bot. Its schedule is off until you turn it on.</p>}
        <div className="bots-about-grid">
          <div className="bots-about-main">
            <section className="bots-section">
              <div className="bots-section-head">
                <h4>Job</h4>
                <button type="button" className="bots-section-action" onClick={() => onEdit('details')}>Edit</button>
              </div>
              <p className="bots-job">{bot.instructions}</p>
              {bot.projectDir && <div className="bots-path-block">
                <span className="bots-path-label">Project folder</span>
                <div className="bots-path-row">
                  <code>{bot.projectDir}</code>
                  <button type="button" className="bots-copy-btn" onClick={() => copyPath(bot.projectDir!)}>{copiedPath === bot.projectDir ? 'Copied' : 'Copy'}</button>
                </div>
              </div>}
            </section>
            <section className="bots-section">
              <div className="bots-section-head">
                <div className="bots-section-title-group">
                  <h4>Soul</h4>
                  <code className="bots-file-badge">SOUL.md</code>
                </div>
                <button type="button" className="bots-section-action" onClick={() => onEdit('soul')}>{bot.soul ? 'Edit' : 'Add SOUL.md'}</button>
              </div>
              {bot.soul
                ? <div className="bots-soul-doc">{bot.soul}</div>
                : <p className="bots-muted-empty">No <code>SOUL.md</code> configured yet. Define this bot’s identity, voice, principles and boundaries so every run stays in character.</p>}
            </section>
          </div>
          <aside className="bots-about-side">
            <section className="bots-section">
              <div className="bots-section-head">
                <h4>Capabilities &amp; tools</h4>
              </div>
              <dl className="bots-facts">
                <div>
                  <dt>Host</dt>
                  <dd>{hostName(bot.boxId)}</dd>
                </div>
                <div>
                  <dt>Browser</dt>
                  <dd><span className={`bots-cap-pill${bot.browser ? ' is-on' : ''}`}>{bot.browser ? (bot.browserVisible && bot.boxId === LOCAL_HOST ? 'Visible' : 'Background') : 'Off'}</span></dd>
                </div>
                <div>
                  <dt>Computer use</dt>
                  <dd><span className={`bots-cap-pill${bot.computerUse ? ' is-on' : ''}`}>{bot.computerUse ? (bot.boxId === LOCAL_HOST ? 'This PC’s screen' : 'Box desktop') : 'Off'}</span></dd>
                </div>
                {bot.boxId === LOCAL_HOST && <div>
                  <dt>Voice-overs</dt>
                  <dd><span className={`bots-cap-pill${voiceProviderLabel ? ' is-on' : ''}`}>{voiceProviderLabel ?? 'Off'}</span></dd>
                </div>}
                {(imageFallback || videoFallback) && <div>
                  <dt>Media fallbacks</dt>
                  <dd>{[imageFallback && `Image: ${imageFallback}`, videoFallback && `Video: ${videoFallback}`].filter(Boolean).join(' · ')}</dd>
                </div>}
                {bot.canCreateBots && <div>
                  <dt>Can create bots</dt>
                  <dd><span className="bots-cap-pill is-on">Enabled</span></dd>
                </div>}
              </dl>
              {isElectronRuntime() && bot.boxId === LOCAL_HOST && <BotWebhook key={bot.id} bot={bot} />}
              <div className="bots-connectors-about">
                <span className="bots-path-label">Connectors</span>
                {usesUnpickedConnectors(agentProgram(bot.agent), bot.access)
                  ? <p className="bots-helper bots-warn">All globally configured connectors</p>
                  : connectors.length > 0
                  ? <div className="bots-connector-pills">{connectors.map((name) => <span key={name} className="bots-connector-pill">{name}</span>)}</div>
                  : <p className="bots-muted-empty">None enabled</p>}
              </div>
              {homePath && <div className="bots-path-block">
                <span className="bots-path-label">Home folder</span>
                <div className="bots-path-row">
                  <code>{homePath}</code>
                  <button type="button" className="bots-copy-btn" onClick={() => copyPath(homePath)}>{copiedPath === homePath ? 'Copied' : 'Copy'}</button>
                </div>
              </div>}
            </section>
          </aside>
        </div>
        <section className="bots-section bots-run-history">
          <div className="bots-section-head">
            <div className="bots-section-title-group">
              <h4>Run history</h4>
              {runs.length > 0 && <span className="bots-count-pill">{runs.length}</span>}
            </div>
          </div>
          {!runs.length ? (
            <div className="bots-no-runs">
              <span>No runs yet. Runs will appear here once the bot starts.</span>
              {!active && <button type="button" className="bots-section-action" disabled={busy} onClick={() => void runNow()}>Run now</button>}
            </div>
          ) : (
            <div className="bots-run-list">
              {runs.map((run) => (
                <article key={run.id} className="bots-run">
                  <span className={`bots-dot ${run.status}`} aria-hidden="true" />
                  <div className="bots-run-info">
                    <div className="bots-run-head">
                      <strong>{STATUS_LABEL[run.status]}</strong>
                      <span className="bots-trigger-pill">{run.trigger === 'schedule' ? 'Scheduled' : run.trigger === 'chat' ? 'Chat' : 'Manual'}</span>
                      <span className="bots-run-meta">{when(run.startedAt)}{duration(run) ? ` · ${duration(run)}` : ''}</span>
                    </div>
                    {stripFollowUp(run.message ?? '') && <small className="bots-run-prompt">“{preview(stripFollowUp(run.message ?? ''))}”</small>}
                    {run.detail && <small>{run.detail}</small>}
                    {openLog?.id === run.id && <pre className="bots-log">{openLog.text}</pre>}
                  </div>
                  {run.log && <div className="bots-run-actions"><button type="button" className="bots-section-action" aria-expanded={openLog?.id === run.id} onClick={() => void toggleLog(run)}>{openLog?.id === run.id ? 'Hide output' : 'View output'}</button></div>}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
