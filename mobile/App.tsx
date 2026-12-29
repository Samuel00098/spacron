import { newestFirst, reconcileRows, stableValue } from './src/threadRows';
import { foldTurns, type TurnInfo } from './src/turnRows';
import TurnHeader from './src/TurnHeader';
import HandoverCard, { type Handover } from './src/HandoverCard';
import ChatDetailsSheet, { askToMerge, type ChatAction, type ExportFormat } from './src/ChatDetailsSheet';
import { WorkspaceBar, WorkspaceRow, type ChatPlace } from './src/ChatWorkspace';
import { panelHistory } from './src/panelHistory';
import { resolveSpacronTarget } from './src/spacronLink';
import { serverChatNote, serverStatusLabel, type ServerControl } from './src/serverControl';
import { QuestionCard, type ChatAsk } from './src/QuestionCard';
import { AwayCard, BackgroundTasks, ContextBanner, ContextSheet, SubagentsSheet, TodoDock, type AwaySummary, type ChatTodo, type SubagentDetail } from './src/ChatExtras';
import { isSecretCommand, maskSecretDraft } from './src/secretMask';
import type { PickedFile } from './src/attachments';
import type { MenuRow } from './src/slashMenu';
import { Image } from 'react-native';
import { ChatMedia, ChatReply } from './src/ChatMedia';
import type { ChatMediaRef, MediaLoad } from './src/chatMediaStore';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Keyboard, KeyboardAvoidingView, Linking, Platform, Modal, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Switch, Text, TextInput, useColorScheme, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { GatewayClient } from './src/client';
import { parsePairing, type PairingPayload } from './src/pairing';
import { clearPairing, loadConsent, loadLastActive, saveConsent, saveLastActive, loadNotificationsEnabled, loadPairing, loadSnowEnabled, loadTheme, saveNotificationsEnabled, savePairing, saveSnowEnabled, saveTheme } from './src/storage';
import { PRIVACY_URL, TERMS_URL, openLink, reportReply } from './src/legal';
import { clearNotifications, ensureNotificationPermission, getPushToken, isBackgroundAlertServiceActive, requestStartupPermissions, showLocalNotification, syncBackgroundAlerts } from './src/push';
import { chatPhase, statusTone } from './src/chatStatus';
import { restoreAttachedFile, visibleUserMessage } from './src/messageFormat';
import EditMessageSheet from './src/EditMessageSheet';
import EdgeScrim from './src/EdgeScrim';
import { socketFactoryFor } from './src/socket';
import { darkTheme, lightTheme, type Theme, type ThemePreference } from './src/theme';
import UsageCards, { type UsageProvider } from './src/UsageCards';
import { DesktopIconContext, type DesktopIcons, AgentMark, IconMark, IconPicker, type IconKind, type IconTarget } from './src/BrandIcons';
import { fileLink } from './src/fileLink';
import ProjectFiles from './src/ProjectFiles';
import { ImageLightbox } from './src/ImageLightbox';
import TaskTools, { SendToAgentModal, TaskTopOverlay, type Section, type SendAgentDraft } from './src/TaskTools';
import ProjectsPage from './src/ProjectsPage';
import type { ProjectEntry } from './src/projectFilter';
import ChatList, { PulsingDot } from './src/ChatRows';
import { FallingSnow, SettledSnow, useSnow } from './src/HolidaySnow';
import { isSnowSeason } from './src/snowSeason';
import { matchesChatFilter, mergeChats, NO_PROJECT, searchChats, type ChatFilter, quoteReply } from './src/chatList';
import BotGroups from './src/BotGroups';
import BotEditor, { type BotEdit, type BotValues } from './src/BotEditor';
import ChatComposer, { type ChatAgent, type ChatModel, type ChatState, type QueuedItem, type TerminalAgent } from './src/ChatComposer';
import { ChangedFilesModal, TurnChangesStrip, type ChangedFileEntry, type ChangedFileSummary } from './src/ChangedFilesModal';
import { useDeviceLayout } from './src/deviceLayout';
import BrowserRoom, { type BrowserScope } from './src/BrowserRoom';
import LinkRequestSheet, { useLinkRequests } from './src/LinkRequests';
import TerminalRoom, { TerminalScreen, type TerminalSession } from './src/TerminalRoom';
import { ArenaList, ArenaMatchView, ArenaSetupModal } from './src/ArenaRoom';
import { sampleArenaRuns, type ArenaAgentOption, type ArenaCompetitorView, type ArenaRunView } from './src/arenaUtils';

type ChatMessage = { editable?: boolean; hasCheckpoint?: boolean; media?: ChatMediaRef[]; turn?: TurnInfo; steps?: ChatMessage[]; pastQuestions?: string[]; images?: string[]; visuals?: Record<string,string>; changes?: ChangedFileSummary[]; calls?: ChatMessage[]; id: string; kind: 'user' | 'assistant' | 'divider' | 'activity' | 'turn'; text: string; at?: number; handover?: Handover; author?: string; status?: 'running' | 'done' | 'error' };
type Tab = 'chats' | 'bots' | 'tasks' | 'usage' | 'settings';
// Automations share the Tasks tab; its switcher picks between them.
type Page = Tab | 'automations';
type Row = { id: string; title: string; sub?: string; status?: string; tone?: 'ok' | 'warn' | 'bad' | 'idle'; brand?: string; avatar?: string; projectId?: string | null; author?: string; bot?: boolean; browserId?: string; view?: 'chat' | 'terminal'; terminalSessionId?: number | null; terminalRunning?: boolean; canSwitchToChat?: boolean; canSwitchToTerminal?: boolean; updatedAt?: number; pinned?: boolean; unread?: boolean; continueAt?: number | null; snoozedUntil?: number | null; settledAt?: number | null; model?: string | null; effort?: string; access?: string; worktree?: string | null; previousAgents?: { name: string; brand?: string; model?: string }[]; canDelete?: boolean };
const SAMPLE_BOT: BotEdit = {
  values: {
    name: 'Weekly digest', instructions: 'Summarize the work completed this week.', soul: '', starterPrompts: [],
    agent: 'codex', model: '', access: 'folder', projectDir: '', enabled: true, schedule: 'weekly', time: '09:00', day: 1,
    mcpKeys: [], browser: false, browserVisible: false, computerUse: false, canCreateBots: false,
    voiceOver: false, voiceOverProvider: '', voiceOverModel: '', imageProvider: '', videoProvider: '',
  },
  local: true, agents: [{ command: 'codex', name: 'Codex' }, { command: 'claude', name: 'Claude Code' }],
  connectors: [], folders: [], speechProviders: [], imageProviders: [], videoProviders: [],
};
type Project = ProjectEntry;
const SAMPLE_PROJECT_ID = 'demo-project';
type TabDef = {
  key: Tab;
  label: string;
  title?: string;
  family?: 'ion' | 'mci';
  icon: string;
  activeIcon: string;
};
const TABS: TabDef[] = [
  { key: 'chats', label: 'Chats', icon: 'chatbubble-ellipses-outline', activeIcon: 'chatbubble-ellipses' },
  { key: 'bots', label: 'Bots', family: 'mci', icon: 'robot-outline', activeIcon: 'robot' },
  { key: 'tasks', label: 'Tasks', icon: 'checkmark-circle-outline', activeIcon: 'checkmark-circle' },
  { key: 'usage', label: 'Usage', icon: 'bar-chart-outline', activeIcon: 'bar-chart' },
  { key: 'settings', label: 'Settings', icon: 'settings-outline', activeIcon: 'settings' },
];

function TabIcon({ item, active, size, color }: { item: TabDef; active: boolean; size: number; color: string }) {
  const name = active ? item.activeIcon : item.icon;
  if (item.family === 'mci') {
    return <MaterialCommunityIcons name={name as keyof typeof MaterialCommunityIcons.glyphMap} size={size} color={color} />;
  }
  return <Ionicons name={name as keyof typeof Ionicons.glyphMap} size={size} color={color} />;
}
/** The desktop's own limit for "While you were away". */
const AWAY_AFTER_MS = 5 * 60_000;
const EXAMPLE_TASK = 'Review the onboarding checklist';
const EXAMPLE_TITLE = 'Onboarding review';
const SAMPLE_EFFORTS = [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }];
const SAMPLE_AGENTS: ChatAgent[] = [
  { id: 'codex', name: 'Codex', brand: 'codex' },
  { id: 'claude', name: 'Claude Code', brand: 'claude' },
];
function ToolStrip({calls,t}: {calls:ChatMessage[]; t:Theme}) {
  const [open,setOpen] = useState(false);
  const running = calls.some(call => call.status === 'running');
  const errors = calls.filter(call => call.status === 'error').length;
  const summary = calls.length === 1
    ? calls[0].text
    : `${calls.length} actions${errors ? ` · ${errors} failed` : ''}`;
  const color = errors ? t.error : t.textSecondary;
  return <View style={{alignItems:'flex-start',gap:8}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} hitSlop={6} onPress={() => setOpen(!open)}
      style={({pressed}) => ({flexDirection:'row',alignItems:'center',gap:7,maxWidth:'100%',minHeight:30,paddingLeft:10,paddingRight:11,paddingVertical:5,borderRadius:999,backgroundColor:pressed?t.active:t.pressed})}>
      {running ? <ActivityIndicator size="small" color={t.textSecondary}/> : <Ionicons name={errors?'alert-circle-outline':'terminal-outline'} size={14} color={color}/>}
      <Text numberOfLines={1} style={{flexShrink:1,fontSize:13,color}}>{summary}</Text>
      <Ionicons name={open?'chevron-down':'chevron-forward'} size={13} color={t.textMuted}/>
    </Pressable>
    {open && <View style={{alignSelf:'stretch',marginLeft:16,paddingLeft:12,gap:7,borderLeftWidth:1,borderLeftColor:t.borderStrong}}>
      {calls.map(call => <Text selectable key={call.id} style={{fontSize:13,lineHeight:18,color:call.status==='error'?t.error:t.textSecondary}}>{call.text}</Text>)}
    </View>}
  </View>;
}

/** The desktop's line under the newest message while the agent works. */
function WorkingLine({text,t}: {text:string; t:Theme}) {
  return <View accessible accessibilityLiveRegion="polite" accessibilityLabel={text} style={{flexDirection:'row',alignItems:'center',gap:9,minHeight:26,paddingHorizontal:2}}>
    <View style={{flexDirection:'row',gap:3.5}}>
      {[0,160,320].map(delay => <PulsingDot key={delay} color={t.textSecondary} size={5} delay={delay}/>)}
    </View>
    <Text numberOfLines={1} style={{flexShrink:1,fontSize:14,color:t.textSecondary}}>{text}</Text>
  </View>;
}

/** `on`, held for `ms` after it goes off; switching `key` drops the hold. */
function useHeld(on: boolean, ms: number, key?: string) {
  const [held, setHeld] = useState<string | null>(null);
  const id = key ?? '';
  useEffect(() => {
    if (on) { setHeld(id); return; }
    const timer = setTimeout(() => setHeld(null), ms);
    return () => clearTimeout(timer);
  }, [on, ms, id]);
  return on || held === id;
}

/** When a message was sent: the time today, with the date before that. */
function messageTime(at: number) {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

const SAMPLE_START = Date.now();
const SAMPLE_PLACE: ChatPlace = {
  project: true, show: true, worktree: null, branch: 'main', target: 'main', unmerged: false,
  snooze: [{ id: '1h', label: 'In 1 hour' }, { id: 'tomorrow', label: 'Tomorrow' }, { id: 'indefinitely', label: 'Indefinitely' }],
  options: [{ id: 'main', label: 'main', main: true, selected: true }, { id: 'onboarding', label: 'onboarding-review', main: false, selected: false }],
};
const samplePlace = (chat: { projectId?: string | null; worktree?: string | null }): ChatPlace => !chat.projectId
  ? { project: false, snooze: SAMPLE_PLACE.snooze }
  : chat.worktree ? { ...SAMPLE_PLACE, worktree: chat.worktree, branch: chat.worktree, unmerged: true } : SAMPLE_PLACE;
const EXAMPLE_CHATS: Record<string, ChatMessage[]> = {
  planning: [
    { id: 'first', kind: 'user', text: 'What should a product demo cover?', at: SAMPLE_START - 5_400_000 },
    { id: 'first-reply', kind: 'assistant', text: 'One problem, one complete workflow, and one thing to try next.', at: SAMPLE_START - 5_350_000 },
    { id: 'handover', kind: 'divider', text: 'Switched from Claude Code to Codex', handover: {
      from: { name: 'Claude Code', brand: 'claude', model: 'Sonnet' }, to: { name: 'Codex', brand: 'codex' },
      sameAgent: false, effort: 'high', carriesContext: true,
    } },
    { id: 'prompt', kind: 'user', text: 'Help me plan a short product demo.', at: SAMPLE_START - 3_600_000 },
    { id: 'step-look', kind: 'assistant', text: 'I’ll look at the product notes first.', at: SAMPLE_START - 3_595_000 },
    { id: 'step-read', kind: 'activity', text: 'Read: product-notes.md', status: 'done', at: SAMPLE_START - 3_590_000 },
    { id: 'step-search', kind: 'activity', text: 'Search: customer problems', status: 'done', at: SAMPLE_START - 3_580_000 },
    { id: 'reply', kind: 'assistant', text: 'Start with the problem, show one complete workflow, and end with what the audience can try next.', at: SAMPLE_START - 3_560_000 },
  ],
  onboarding: [{ id: 'prompt', kind: 'user', text: 'Review the onboarding checklist and suggest the first improvement.', at: SAMPLE_START - 600_000 }],
};
const KINDS = [
  { key: 'finished', title: 'Finished', detail: 'An agent completed its turn.' },
  { key: 'needs_input', title: 'Needs input', detail: 'An agent is waiting on you.' },
  { key: 'failed', title: 'Failed', detail: 'An agent could not complete.' },
] as const;
const THEMES: { value: ThemePreference; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { value: 'system', label: 'System', icon: 'phone-portrait-outline' },
  { value: 'light', label: 'Light', icon: 'sunny-outline' },
  { value: 'dark', label: 'Dark', icon: 'moon-outline' },
];

const ThemeContext = createContext({ t: darkTheme as Theme, s: createStyles(darkTheme) });

const tone = statusTone;
function Button({ title, onPress, kind = 'primary', disabled }: { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean }) {
  const { t, s } = useContext(ThemeContext);
  return (
    <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => [s.btn, kind === 'primary' && s.btnPrimary, kind !== 'primary' && s.btnGhost, disabled && { opacity: 0.45 }, pressed && { opacity: 0.7 }]}>
      <Text style={[s.btnText, kind === 'primary' && { color: t.onAccent }, kind === 'danger' && { color: t.error }]}>{title}</Text>
    </Pressable>
  );
}

function FirstRunNotice({ onAgree }: { onAgree: () => void }) {
  const { t, s } = useContext(ThemeContext);
  const link = { color: t.text, textDecorationLine: 'underline' as const };
  return (
    <SafeAreaView style={s.root}>
      <ScrollView contentContainerStyle={[s.pad, { flexGrow: 1, justifyContent: 'center', gap: 14 }]}>
        <Text style={s.h1}>Before you start</Text>
        <Text style={s.muted}>Spacron connects this phone to AI agents running on your own computer or server.</Text>
        <Text style={s.muted}>Your messages, voice input, photos and files go to that computer, and from there to whichever AI service you use there. That service’s own privacy terms apply.</Text>
        <Text style={s.muted}>Voice input is turned into text by your phone’s speech service. Notifications travel through Expo and Apple or Google.</Text>
        <Text style={s.muted}>AI replies can be wrong or harmful. Check them before acting on them.</Text>
        <Text style={s.muted}>
          Read the <Text accessibilityRole="link" style={link} onPress={() => openLink(PRIVACY_URL)}>privacy policy</Text> and <Text accessibilityRole="link" style={link} onPress={() => openLink(TERMS_URL)}>terms</Text>.
        </Text>
        <Button title="Agree and continue" onPress={onAgree} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Scan({ onPair, onCancel }: { onPair: (p: PairingPayload) => Promise<void>; onCancel: () => void }) {
  const { t, s } = useContext(ThemeContext);
  const [perm, ask] = useCameraPermissions();
  const [error, setError] = useState('');
  const done = useRef(false);
  return (
    <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
      <View style={s.pad}>
        <Text style={s.h1}>Connect to Spacron</Text>
        <Text style={s.muted}>On your computer open Settings → Phone, turn on "Allow phones to connect", then choose "Show pairing code" and scan it here.</Text>
      </View>
      <View style={s.scanFrame}>
        {perm?.granted ? (
          <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              const p = parsePairing(data);
              if (done.current) return;
              if (!p) return setError('That is not a Spacron pairing code.');
              done.current = true;
              setError('');
              void onPair(p).catch(() => {
                done.current = false;
                setError('Could not save the connection. Try scanning again.');
              });
            }} />
        ) : (
          <View style={s.center}>
            <Text style={[s.muted, { textAlign: 'center', marginBottom: 16 }]}>Camera access is needed to scan the pairing code.</Text>
            <Button title="Allow camera" onPress={ask} />
          </View>
        )}
      </View>
      {error ? <Text style={[s.muted, { color: t.error, textAlign: 'center', padding: 12 }]}>{error}</Text> : null}
      <View style={s.pad}><Button title="Back to Settings" kind="secondary" onPress={onCancel} /></View>
    </SafeAreaView>
  );
}

interface MainProps {
  pairing: PairingPayload | null | undefined;
  onUnpair: () => void;
  onConnect: () => void;
  themePreference: ThemePreference;
  onThemeChange: (value: ThemePreference) => void;
  notificationsEnabled: boolean | null;
  onNotificationsChange: (enabled: boolean) => void;
  snowEnabled: boolean;
  onSnowChange: (enabled: boolean) => void;
  settingsError: string | null;
}

function Main({ pairing, onUnpair, onConnect, themePreference, onThemeChange, notificationsEnabled, onNotificationsChange, snowEnabled, onSnowChange, settingsError }: MainProps) {
  const snow = useSnow(snowEnabled);
  const { t, s } = useContext(ThemeContext);
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isDark = t.isDark;
  const layout = useDeviceLayout();
  const { deviceLabel, splitLayout, shortLandscape, usableWidth, sidebarWidth, detailWidth, compact, hPad, botCols: layoutBotCols } = layout;
  const wide = splitLayout;
  const tabBarBottom = Math.max(insets.bottom, shortLandscape ? 4 : 8) + (shortLandscape ? 2 : 4);
  const contentBottomPad = tabBarBottom + (shortLandscape ? 72 : 86);
  const chatTopPad = 68;
  const toneColor = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };
  const toneTint = { ok: t.successTint, warn: t.warningTint, bad: t.errorTint, idle: 'transparent' };
  const [state, setState] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [tab, setTab] = useState<Tab>('chats');
  const [rows, setRows] = useState<Row[]>([]);
  const [hiddenBots, setHiddenBots] = useState<Row[]>([]);
  const [hiddenBotsOpen, setHiddenBotsOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [hidingBotId, setHidingBotId] = useState<string | null>(null);
  const [sampleBotHidden, setSampleBotHidden] = useState(false);
  const [usageProviders, setUsageProviders] = useState<UsageProvider[]>([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [chatScope, setChatScope] = useState<'chats' | 'projects' | 'arena'>('chats');
  const [openChat, setOpenChat] = useState<Row | null>(null);
  const [seenChats, setSeenChats] = useState<Record<string, number>>({});
  const openChatId = openChat?.id ?? null;
  useEffect(() => {
    if (!openChatId) return;
    const see = () => setSeenChats((seen) => ({ ...seen, [openChatId]: Date.now() }));
    see();
    return see;
  }, [openChatId]);
  const [arenaRuns, setArenaRuns] = useState<ArenaRunView[]>([]);
  const [sampleArena, setSampleArena] = useState<ArenaRunView[]>(() => sampleArenaRuns());
  const [arenaAgents, setArenaAgents] = useState<ArenaAgentOption[]>([]);
  const [arenaLoading, setArenaLoading] = useState(false);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [openArenaRunId, setOpenArenaRunId] = useState<string | null>(null);
  const [arenaLayoutPref, setArenaLayoutPref] = useState<'single' | 'grid' | null>(null);
  const [arenaSetupOpen, setArenaSetupOpen] = useState(false);
  const [backgroundAlertsActive, setBackgroundAlertsActive] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [terminalsOpen, setTerminalsOpen] = useState(false);
  const [terminalProject, setTerminalProject] = useState<string | null>(null);
  const [deletingChat, setDeletingChat] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [switchingTerminal, setSwitchingTerminal] = useState(false);
  const [terminalError, setTerminalError] = useState('');
  const [botConversation, setBotConversation] = useState<{ botId: string; number: number }>();
  const [chatDetails, setChatDetails] = useState<{ id: string; value: ChatState }>();
  const [sampleMessages, setSampleMessages] = useState<ChatMessage[]>([]);
  const [icons,setIcons] = useState<DesktopIcons>({});
  const [catalogVersion,setCatalogVersion] = useState(0);
  const [projectVersion,setProjectVersion] = useState(0);
  const [removed,setRemoved] = useState<string[]>([]);
  const [chatRefresh, setChatRefresh] = useState(0);
  const [source, setSource] = useState<'desktop' | 'server' | null>(null);
  const [createError, setCreateError] = useState('');
  const creatingChat = useRef(false);
  const [headerHeight, setHeaderHeight] = useState(88);
  const [answerFocused, setAnswerFocused] = useState(false);
  const [threadHeight, setThreadHeight] = useState(0);
  const [chatKeyboardOpen, setChatKeyboardOpen] = useState(false);
  const [ask, setAsk] = useState<ChatAsk>();
  const [todos, setTodos] = useState<ChatTodo[]>([]);
  const [subagentsOpen, setSubagentsOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [taskTerminal, setTaskTerminal] = useState<TerminalSession | null>(null);
  const [away, setAway] = useState<AwaySummary | null>(null);
  // True from opening the app until the desktop has said what happened meanwhile.
  const awayPending = useRef(true);
  const [serverAccess, setServerAccess] = useState<{ control?: ServerControl; needsDesktop: boolean } | null>(null);
  const [queuedNote, setQueuedNote] = useState<{ id: string; note: string } | null>(null);
  const visualDraft = useRef<((text: string) => void) | null>(null);
  const threadList = useRef<FlatList<ChatMessage>>(null);
  const [readingHistory, setReadingHistory] = useState(false);
  const threadOffset = useRef(0);
  const [openTurns, setOpenTurns] = useState<ReadonlySet<string>>(new Set());
  const toggleTurn = useCallback((id: string) => setOpenTurns(old => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  // The list grows upward, so follow the steps to keep the tapped line in place.
  const followSteps = useCallback((grown: number) => {
    threadList.current?.scrollToOffset({ offset: Math.max(0, threadOffset.current + grown), animated: false });
  }, []);
  const jumpToLatest = () => {
    setReadingHistory(false);
    threadList.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const pendingSendsRef = useRef<Map<string, ChatMessage[]>>(new Map());
  const refreshChatRef = useRef<() => void>(() => {});
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [changedFiles, setChangedFiles] = useState<ChangedFileEntry[]>([]);
  const [changesSheet, setChangesSheet] = useState<{ open: boolean; focusPath?: string | null }>({ open: false });
  const [chatQueue, setChatQueue] = useState<QueuedItem[]>([]);
  const [sendingNow, setSendingNow] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ uri: string; label?: string } | null>(null);
  const [historyStatus, setHistoryStatus] = useState('');
  const [previewStep, setPreviewStep] = useState<'ready' | 'running' | 'finished' | null>(null);
  const preview = pairing === null && previewStep !== null;
  const sampleUsage = useMemo<UsageProvider[]>(() => {
    if (!preview) return [];
    const resetsAt = (hours: number) => new Date(Date.now() + hours * 3600000).toISOString();
    return [
      { provider: 'codex', name: 'Codex', status: 'ok', plan: 'Pro', windows: [
        { label: '5-hour', usedPercent: 79, resetsAt: resetsAt(2), windowMinutes: 300 },
        { label: 'Weekly', usedPercent: 25, resetsAt: resetsAt(58), windowMinutes: 10080 },
      ] },
      { provider: 'claude', name: 'Claude Code', status: 'ok', windows: [
        { label: '5-hour', usedPercent: 34, resetsAt: resetsAt(3), windowMinutes: 300 },
        { label: 'Weekly', usedPercent: 12, resetsAt: resetsAt(76), windowMinutes: 10080 },
      ] },
    ];
  }, [preview]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [choosingChatProject, setChoosingChatProject] = useState(false);
  const [sampleChats, setSampleChats] = useState<Row[]>([]);
  const [sampleEdits, setSampleEdits] = useState<Record<string, Partial<Row>>>({});
  const [detailsFor, setDetailsFor] = useState<Row | null>(null);
  // Kept per chat so reopening one draws its row at once instead of moving the composer.
  const [places, setPlaces] = useState<Record<string, ChatPlace>>({});
  // Whether to hold the space of the new-thread bar and of the row while a chat's place is on its way.
  const [expectsPlace, setExpectsPlace] = useState({ bar: true, row: true });
  const setPlace = (id: string, value: ChatPlace) => setPlaces((current) => ({ ...current, [id]: value }));
  const [placeVersion, setPlaceVersion] = useState(0);
  const [worktreeDraft, setWorktreeDraft] = useState<{ id: string; baseRef?: string } | null>(null);
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [merging, setMerging] = useState(false);
  // A chat made here is known to be empty before its history has loaded.
  const [createdChatId, setCreatedChatId] = useState<string | null>(null);
  const [sampleBot, setSampleBot] = useState(SAMPLE_BOT);
  const [botEditor, setBotEditor] = useState<Row | null>(null);
  const [botConfig, setBotConfig] = useState<BotEdit | null>(null);
  const [botDraft, setBotDraft] = useState<BotValues | null>(null);
  const [showArchivedBotChats, setShowArchivedBotChats] = useState(false);
  const [hasArchivedBotChats, setHasArchivedBotChats] = useState(false);
  const [startingBotChat, setStartingBotChat] = useState(false);
  const [botChatError, setBotChatError] = useState('');
  const [botEditError, setBotEditError] = useState('');
  const [botSaving, setBotSaving] = useState(false);
  const [iconTarget, setIconTarget] = useState<IconTarget | null>(null);
  const [sampleProjectIcon, setSampleProjectIcon] = useState('🚀');
  const [sampleBotAvatar, setSampleBotAvatar] = useState('robot');
  const [files,openFiles] = useState<{project:Project;initial?:string;bot?:boolean}>();
  const setFiles = (project:Project) => openFiles({project});
  const [section,setSection] = useState<Section>('tasks');
  const [tasksTopPad, setTasksTopPad] = useState(112);
  const [agentDraft, setAgentDraft] = useState<SendAgentDraft | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [noProject, setNoProject] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const chatFilter: ChatFilter = projectId ?? (noProject ? NO_PROJECT : null);
  const chooseFilter = (filter: ChatFilter) => {
    setProjectId(filter || null);
    setNoProject(filter === NO_PROJECT);
  };
  const [projectMenu, setProjectMenu] = useState(false);
  const [projectsUnavailable, setProjectsUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<any>(null);
  const [alertSaving, setAlertSaving] = useState(false);
  const [alertError, setAlertError] = useState(false);
  const [desktopPrefs, setDesktopPrefs] = useState<{ backgroundAutoCompact: boolean; agentAutoUpdateOnIdle: boolean; pendingCliUpdates: number; updatingClis: number } | null>(null);
  const [desktopPrefsSaving, setDesktopPrefsSaving] = useState(false);
  const [pushState, setPushState] = useState<'checking' | 'ready' | 'direct' | 'denied' | 'unavailable' | 'error'>('checking');
  const [pushRefresh, setPushRefresh] = useState(0);
  const requestPushPermission = useRef(false);
  const notificationsEnabledRef = useRef(notificationsEnabled);
  notificationsEnabledRef.current = notificationsEnabled;
  useEffect(() => { void requestStartupPermissions(); }, []);
  const client = useRef<GatewayClient | null>(null);
  const latestLoad = useRef(0);

  useEffect(() => {
    if (previewStep !== 'running') return;
    const timer = setTimeout(() => setPreviewStep('finished'), 6500);
    return () => clearTimeout(timer);
  }, [previewStep]);

  const load = useCallback(async (which: Page, project: string | null) => {
    const c = client.current;
    if (!c) return;
    const request = ++latestLoad.current;
    if (which === 'usage') setUsageLoading(true);
    const updateRows = (next: Row[]) => {
      if (request === latestLoad.current && client.current === c) {
        setRows(next);
        setLoadError(null);
      }
    };
    try {
      if (which === 'chats') {
        type ListedChat = { id: string; title: string; provider: string; author?: string; project?: string; projectId?: string; brand?: string; phase?: string; busy?: boolean; browserId?: string } & Pick<Row, 'view' | 'terminalSessionId' | 'terminalRunning' | 'canSwitchToChat' | 'canSwitchToTerminal' | 'updatedAt' | 'pinned' | 'unread' | 'continueAt' | 'snoozedUntil' | 'settledAt' | 'model' | 'effort' | 'access' | 'worktree' | 'previousAgents' | 'canDelete'>;
        const filter: ChatFilter = project ?? (noProject ? NO_PROJECT : null);
        const lists = await Promise.all([
          ...(filter ? [] : [{ scope: 'standalone' }]),
          ...(filter === NO_PROJECT ? [] : [{ scope: 'project', projectId: filter }]),
        ].map((params) => c.call<{ chats: ListedChat[] }>('chats.list', params)));
        const chats = mergeChats(lists.map((list) => list.chats), filter);
        updateRows(chats.map((chat) => {
          const status = chatPhase(chat);
          return {
            id: chat.id, title: chat.title, sub: [chat.project, chat.author ?? chat.provider].filter(Boolean).join(' · '), status,
            tone: tone(status), brand: chat.brand, projectId: chat.projectId, author: chat.author ?? chat.provider, browserId: chat.browserId,
            view: chat.view, terminalSessionId: chat.terminalSessionId, terminalRunning: chat.terminalRunning,
            canSwitchToChat: chat.canSwitchToChat, canSwitchToTerminal: chat.canSwitchToTerminal,
            updatedAt: chat.updatedAt, pinned: chat.pinned, unread: chat.unread, continueAt: chat.continueAt,
            snoozedUntil: chat.snoozedUntil, settledAt: chat.settledAt, model: chat.model, effort: chat.effort, access: chat.access,
            worktree: chat.worktree, previousAgents: chat.previousAgents, canDelete: chat.canDelete,
          };
        }));
      } else if (which === 'tasks') {
        const r = await c.call('tasks.list', { projectId: project });
        updateRows((r.tasks ?? []).map((x: any) => ({ id: x.id, title: x.title, status: x.status, tone: tone(x.status), projectId: x.projectId ?? project ?? null })));
      } else if (which === 'bots') {
        type BotSummary = { id: string; name: string; agent: string; schedule: string; enabled: boolean; avatar?: string; running?: boolean; status?: string };
        const r = await c.call<{ bots: BotSummary[]; hiddenBots?: BotSummary[] }>('bots.list');
        const mapBot = (bot: BotSummary): Row => {
          const status = bot.status ?? (bot.running ? 'Running' : undefined);
          return {
            id: bot.id, bot: true,
            title: bot.name,
            avatar: bot.avatar,
            status,
            tone: status ? tone(status) : 'idle',
            sub: `${bot.agent} · ${bot.schedule === 'manual' ? 'Manual' : `${bot.schedule} schedule ${bot.enabled ? 'on' : 'off'}`}`,
          };
        };
        updateRows(r.bots.map(mapBot));
        if (request === latestLoad.current && client.current === c) {
          setHiddenBots((r.hiddenBots ?? []).map(mapBot));
        }
      } else if (which === 'automations') {
        const r = await c.call('automations.runs');
        const when = (n?: number) => (n ? new Date(n).toLocaleString() : '');
        const autos: Row[] = (r.automations ?? []).map((a: any) => ({ id: `a-${a.id}`, title: a.name, sub: `${a.enabled ? 'On' : 'Off'} · ${a.schedule}${a.nextRunAt ? ` · next ${when(a.nextRunAt)}` : ''}`, tone: a.enabled ? 'ok' : 'idle' }));
        const runs: Row[] = (r.runs ?? []).slice(0, 20).map((x: any) => ({ id: `r-${x.id}`, title: x.name, sub: `${x.status} · ${when(x.startedAt)}`, tone: tone(x.status) }));
        updateRows([...autos, ...runs]);
      } else if (which === 'usage') {
        const r = await c.call<{ providers: UsageProvider[] }>('usage.limits');
        if (request === latestLoad.current && client.current === c) {
          setUsageProviders(r.providers);
          setLoadError(null);
        }
      } else {
        const r = await c.call('settings.get');
        if (request === latestLoad.current && client.current === c) setAlerts(r.alerts);
        if (c.source === 'desktop') {
          void c.call<{ backgroundAutoCompact: boolean; agentAutoUpdateOnIdle: boolean; pendingCliUpdates: number; updatingClis: number }>('desktop.prefs.get')
            .then((prefs) => { if (client.current === c) setDesktopPrefs(prefs); })
            .catch(() => {});
        }
      }
    } catch {
      if (request === latestLoad.current && client.current === c && which !== 'settings') {
        setLoadError(which === 'bots' || which === 'chats'
          ? `Could not load ${which}. Check that the desktop app is up to date, then pull to refresh.`
          : 'Could not load this view. Pull to refresh.');
      }
    } finally {
      if (which === 'usage' && request === latestLoad.current && client.current === c) setUsageLoading(false);
    }
  }, [noProject]);

  useEffect(() => {
    setState('connecting');
    setAlerts(null);
    setDesktopPrefs(null);
    setIcons({});
    setProjects([]);
    setProjectId(null);
    setNoProject(false);
    setProjectsUnavailable(false);
    if (!pairing) return;
    const c = new GatewayClient(pairing, socketFactoryFor(pairing));
    client.current = c;
    c.onState = setState;
    c.onSource = setSource;
    const off = c.on((event, data) => {
      if (event === 'chats.removed' && Array.isArray(data?.ids)) {
        const ids: string[] = data.ids;
        setRemoved(ids);
        setRows(rows => rows.filter(row => !ids.includes(row.id)));
        setOpenChat(chat => chat && !chat.bot && ids.includes(chat.id) ? null : chat);
      }
      if (event === 'desktop.changed' && data?.scopes?.includes('catalog')) setCatalogVersion(n => n+1);
      if (event === 'alert' && notificationsEnabledRef.current && data && typeof data.title === 'string') {
        // When the native Android background service is active, it posts alerts on its own socket to avoid duplicates.
        if (!isBackgroundAlertServiceActive()) {
          void showLocalNotification(
            data.title,
            typeof data.body === 'string' ? data.body : '',
            typeof data.id === 'string' ? data.id : undefined,
          );
        }
      }
    });
    c.start();
    return () => {
      client.current = null;
      c.onState = () => {};
      c.onSource = () => {};
      off();
      setSource(null);
      c.stop();
    };
  }, [pairing]);

  // Opening the app counts as seeing its alerts. Only clear on becoming active
  // so alerts arriving right as the user leaves the app are never dismissed.
  useEffect(() => {
    void clearNotifications();
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') void clearNotifications();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') setPushRefresh((value) => value + 1);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status !== 'background') return;
      void (async () => {
        // The last visit never reached the desktop, so the user is still catching up from before it.
        const unseen = awayPending.current && await loadLastActive() !== null;
        awayPending.current = true;
        if (!unseen) await saveLastActive(Date.now());
      })().catch(() => {});
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const c = client.current;
    if (preview || state !== 'online' || source !== 'desktop' || !c || !awayPending.current) return;
    let cancelled = false;
    void (async () => {
      const since = await loadLastActive();
      const awayMs = since === null ? 0 : Date.now() - since;
      // Older desktops do not answer this; nothing is shown then.
      const summary = awayMs >= AWAY_AFTER_MS ? await c.call<AwaySummary>('away.summary', { awayMs }) : null;
      if (cancelled) return;
      awayPending.current = false;
      if (summary) setAway(summary.rows.length ? summary : null);
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [state, source, preview, pushRefresh]);

  // Keep the native Android background alert listener synced with pairing & notification toggle
  // so notifications still arrive even when the mobile app is closed.
  useEffect(() => {
    if (notificationsEnabled === null || pairing === undefined) return;
    let cancelled = false;
    void syncBackgroundAlerts(pairing, notificationsEnabled).then((status) => {
      if (!cancelled) setBackgroundAlertsActive(status === 'active');
    });
    return () => { cancelled = true; };
  }, [pairing, notificationsEnabled, pushState, pushRefresh]);

  useEffect(() => {
    const c = client.current;
    if (!c || !pairing || state !== 'online' || source !== 'desktop' || notificationsEnabled === null) return;
    let cancelled = false;
    const requestPermission = requestPushPermission.current && notificationsEnabled;
    requestPushPermission.current = false;
    setPushState('checking');
    void (async () => {
      if (!notificationsEnabled) {
        try {
          await c.call<{ registered: boolean }>('push.register', { token: null, enabled: false });
          if (!cancelled) setPushState('unavailable');
        } catch {
          if (!cancelled) setPushState('error');
        }
        return;
      }
      const granted = await ensureNotificationPermission(requestPermission);
      if (cancelled) return;
      if (!granted) {
        setPushState('denied');
        return;
      }
      const token = await getPushToken(false);
      if (cancelled) return;
      try {
        const result = await c.call<{ registered: boolean; mode?: 'push' | 'direct' | 'off' }>('push.register', { token, enabled: true });
        if (!cancelled) {
          setPushState(result.registered ? (result.mode === 'direct' || !token ? 'direct' : 'ready') : 'unavailable');
        }
      } catch {
        if (!cancelled) setPushState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [pairing, state, source, notificationsEnabled, pushRefresh]);

  const openChatIsBot = Boolean(openChat?.bot);
  const chatModalOpen = openChatId !== null;
  useEffect(() => { if (openChatId) setOpenArenaRunId(null); }, [openChatId]);

  // The sent message being edited. It belongs to the open chat.
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  useEffect(() => setEditing(null), [openChatId]);

  useEffect(() => {
    if (!chatModalOpen) { setChatKeyboardOpen(false); return; }
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setChatKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setChatKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, [chatModalOpen]);

  useEffect(() => {
    setReadingHistory(false);
    setMessages([]);
    setChangedFiles([]);
    setChangesSheet({ open: false });
    setChatQueue([]);
    setSendingNow(false);
    setAsk(undefined);
    setTodos([]);
    setSubagentsOpen(false);
    setContextOpen(false);
    setTaskTerminal(null);
    setSampleMessages([]);
    setChatDetails(undefined);
    setShowArchivedBotChats(false);
    setHasArchivedBotChats(false);
    setBotChatError('');
  }, [openChatId]);

  useEffect(() => {
    if (!openChatId || preview) return;
    const c = client.current;
    if (!c || state !== 'online') {
      setHistoryStatus('Connecting to your computer…');
      return;
    }
    let active = true;
    let loading = false;
    let dirty = false;
    const id = openChatId;
    let foreground = AppState.currentState !== 'background';
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    function scheduleRefresh() {
      if (!active || !foreground || scheduled) return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (loading) dirty = true;
        else void refresh();
      }, 150);
    }
    // Keep media across the one-second history polls for this conversation.
    const media = new Map<string, Pick<ChatMessage, 'images' | 'visuals'>>();
    setBotConversation(undefined);
    setHistoryStatus('Loading conversation…');
    async function refresh() {
      if (!active || !foreground || loading || !c) return;
      clearTimeout(scheduled);
      scheduled = undefined;
      loading = true;
      try {
        const result = await c.call<{ messages: ChatMessage[]; changedFiles?: ChangedFileEntry[]; queue?: QueuedItem[]; todos?: ChatTodo[]; title?:string; ask?: ChatAsk; limited: boolean; chat?: ChatState; hasArchived?: boolean; canDelete?: boolean; conversation?: number; control?: ServerControl; needsDesktop?: boolean }>(openChatIsBot ? 'bots.chat.history' : 'chats.history', { id, steps: true, showArchived: showArchivedBotChats, cachedMedia: [...media.keys()] }, 65_000);
        if (!active) return;
        if (result.title) setOpenChat(chat => chat?.id === id && chat.title !== result.title
          ? {...chat,title:result.title!} : chat);

        setChangedFiles(old => stableValue(old, Array.isArray(result.changedFiles) ? result.changedFiles : []));
        setChatQueue(old => stableValue(old, Array.isArray(result.queue) ? result.queue : []));
        setTodos(old => stableValue(old, Array.isArray(result.todos) ? result.todos : []));
        if (media.size) {
          const retained = new Set(result.messages.map(row => row.id));
          for (const key of media.keys()) if (!retained.has(key)) media.delete(key);
        }
        const { rows, ask: incoming } = panelHistory(result.messages,
          source === 'desktop' || result.control?.on ? result.ask ?? undefined : undefined, Boolean(result.chat?.busy));
        setServerAccess(old => stableValue(old, source === 'server' ? { control: result.control, needsDesktop: Boolean(result.needsDesktop) } : null));
        setAsk(old => stableValue(old, incoming));
        const merged = rows.map(message => {
          if (message.images?.length || message.visuals) {
            const prev = media.get(message.id);
            media.set(message.id, {
              images: message.images?.length ? message.images : prev?.images,
              visuals: message.visuals ? { ...prev?.visuals, ...message.visuals } : prev?.visuals,
            });
          }
          return media.has(message.id) ? {...message, ...media.get(message.id)} : message;
        });
        // Preserve in-flight optimistic user messages until the server echoes them.
        const pendingList = pendingSendsRef.current.get(id);
        if (pendingList?.length) {
          const recentUsers = merged.filter((m) => m.kind === 'user').slice(-6).map((m) => visibleUserMessage(m.text));
          const remaining = pendingList.filter((p) => {
            const target = visibleUserMessage(p.text);
            return !recentUsers.some((text) => text === target);
          });
          if (remaining.length) {
            pendingSendsRef.current.set(id, remaining);
            merged.push(...remaining);
          } else {
            pendingSendsRef.current.delete(id);
          }
        }
        setMessages(old => reconcileRows(old, merged));
        setHasArchivedBotChats(!!result.hasArchived);
        setBotConversation(old => stableValue(old, result.canDelete && typeof result.conversation === 'number' ? { botId: id, number: result.conversation } : undefined));
        const value = result.chat;
        if (value) setChatDetails(old => stableValue(old, { id, value }));
        setHistoryStatus('');
      } catch {
        if (active) setHistoryStatus('Could not load this conversation.');
      } finally {
        loading = false;
        if (dirty && active) { dirty = false; scheduleRefresh(); }
      }
    }
    refreshChatRef.current = () => {
      if (loading) dirty = true;
      else void refresh();
    };
    const off = c.on((event,data) => {
      if (event !== 'chats.changed' && !(event === 'desktop.changed' &&
        data?.scopes?.some((scope:string) => openChatIsBot ? scope === 'bots' : scope === 'thread' || scope === 'chats'))) return;
      scheduleRefresh();
    });
    const visibility = AppState.addEventListener('change', status => {
      foreground = status === 'active';
      if (foreground) scheduleRefresh();
    });
    void refresh();
    const timer = setInterval(() => { void refresh(); }, source === 'server' ? 3000 : 1000);
    return () => {
      active = false;
      refreshChatRef.current = () => {};
      off();
      visibility.remove();
      clearTimeout(scheduled);
      clearInterval(timer);
    };
  }, [openChatId, openChatIsBot, state, preview, showArchivedBotChats, source]);

  useEffect(() => {
    if (chatRefresh > 0) refreshChatRef.current();
  }, [chatRefresh]);

  const chat = chatDetails?.id === openChat?.id ? chatDetails?.value : undefined;
  const chatLoaded = preview || Boolean(chat);
  const viaServerChat = state === 'online' && source === 'server' && !openChat?.bot;
  const activeChat = chat ?? (preview ? {
    botAttachments: Boolean(openChat?.bot),
    provider: openChat?.bot ? sampleBot.values.agent : 'codex',
    author: openChat?.bot ? openChat.title : 'Codex',
    brand: openChat?.bot ? undefined : 'codex',
    model: openChat?.bot ? sampleBot.values.model || null : null,
    busy: false,
    writable: true,
  } : viaServerChat && openChat ? {
    provider: 'server', author: openChat.title, model: null, busy: false, writable: true,
  } : undefined);

  const canFileChats = preview || (state === 'online' && source === 'desktop');
  const callFor = <T,>(id: string, method: string, params: object = {}) => {
    if (!client.current) throw new Error('Connect to the desktop first.');
    return client.current.call<T>(method, { ...params, id }, 65_000);
  };
  const loadPlace = async (item: Row) => preview ? samplePlace({ ...item, ...sampleEdits[item.id] }) : callFor<ChatPlace>(item.id, 'chats.details');
  const updateChat = async (item: Row, action: ChatAction, preset?: string) => {
    if (preview) {
      const edit: Partial<Row> = action === 'rename' ? { title: preset } : action === 'pin' ? { pinned: true, settledAt: null, snoozedUntil: null } : action === 'unpin' ? { pinned: false }
        : action === 'snooze' ? { snoozedUntil: preset === 'indefinitely' ? 8_640_000_000_000_000 : Date.now() + (preset === '1h' ? 1 : 24) * 3_600_000, settledAt: null }
          : { settledAt: action === 'activate' ? null : Date.now(), snoozedUntil: null };
      setSampleEdits((current) => ({ ...current, [item.id]: { ...current[item.id], ...edit } }));
      if (action === 'rename' && preset) setOpenChat((chat) => chat?.id === item.id ? { ...chat, title: preset } : chat);
      return;
    }
    await callFor(item.id, 'chats.update', { action, preset });
    if (action === 'rename' && preset) setOpenChat((chat) => chat?.id === item.id ? { ...chat, title: preset } : chat);
    if (action === 'archive') {
      if (openChat?.id === item.id) setOpenChat(null);
      setRows((items) => items.filter(({ id }) => id !== item.id));
    }
    void load('chats', projectId);
  };
  const exportChat = async (item: Row, format: ExportFormat) => {
    const result = await callFor<{ path?: string; text?: string }>(item.id, 'chats.export', { format });
    if (format !== 'share') return result.path;
    await Share.share({ title: item.title, message: result.text ?? '' });
  };
  const viewTask = async (chatId: string, taskId: string) => setTaskTerminal(await callFor<TerminalSession>(chatId, 'chats.task', { taskId }));
  const readTaskOutput = (chatId: string, taskId: string) => callFor<{ text: string; running: boolean }>(chatId, 'chats.task.output', { taskId });
  const mergeChat = async (item: Row) => {
    const result = preview ? { merged: true, message: `Merged ${item.worktree} into main.` }
      : await callFor<{ merged: boolean; message: string }>(item.id, 'chats.merge');
    if (item.id === openChat?.id) setPlaceVersion((value) => value + 1);
    return result;
  };
  // Where the open chat works. Older desktops do not answer this; nothing is shown then.
  const openPlace = openChatId ? places[openChatId] : undefined;
  const newWorktree = worktreeDraft !== null && worktreeDraft.id === openChatId;
  const openChatBusy = Boolean(activeChat?.busy);
  useEffect(() => {
    if (!openChat || openChat.bot) return;
    if (preview) { setPlaces((current) => current[openChat.id] ? current : { ...current, [openChat.id]: samplePlace(openChat) }); return; }
    if (state !== 'online' || source !== 'desktop' || !chatLoaded) return;
    let active = true;
    const id = openChat.id;
    void callFor<ChatPlace>(id, 'chats.details').then((value) => {
      if (!active) return;
      setPlace(id, value);
      if (value.project) setExpectsPlace({ bar: true, row: Boolean(value.show) });
    }, () => { if (active) setExpectsPlace({ bar: false, row: false }); });
    return () => { active = false; };
  }, [openChatId, openChatBusy, chatLoaded, state, source, preview, placeVersion]);
  const mergeOpenChat = () => {
    if (!openChat || !openPlace || merging) return;
    const item = openChat;
    askToMerge(openPlace, () => {
      setMerging(true);
      void mergeChat(item).then((result) => Alert.alert(result.merged ? 'Merged' : 'Not merged', result.message),
        (e: unknown) => Alert.alert('Not merged', e instanceof Error ? e.message : 'The desktop did not respond.')).finally(() => setMerging(false));
    });
  };

  /** Sends a file to the desktop in parts; the result goes with the message that carries it. */
  async function uploadFile(file: PickedFile) {
    let token: string | undefined;
    for (let offset = 0; offset < file.data.length; offset += 180000) {
      if (client.current?.source !== 'desktop') throw new Error('Desktop disconnected. Try again.');
      token = await chatCall<string>(openChat?.bot ? 'bots.chat.fileChunk' : 'chats.fileChunk', { token, offset, chunk: file.data.slice(offset, offset + 180000) });
    }
    return { token, name: file.name, length: file.data.length };
  }
  function chatCall<T>(method: string, params: object = {}) {
    if (!openChat || !client.current) throw new Error('Connect to the desktop first.');
    return client.current.call<T>(method, { ...params, id: openChat.id }, 65_000);
  }

  useEffect(() => {
    setTerminalError('');
    setSwitchingTerminal(false);
  }, [openChatId]);

  const runTerminalAction = async (
    action: 'open' | 'relaunch' | 'chat',
    opts?: { command?: string; model?: string | null; effort?: string | null; createWorktreeFirst?: boolean },
  ) => {
    if (!openChat || openChat.bot || preview || switchingTerminal) return;
    setSwitchingTerminal(true);
    setTerminalError('');
    try {
      const targetId = openChat.id;
      if (opts?.createWorktreeFirst) {
        setCreatingWorktree(true);
        try {
          const value = await chatCall<ChatPlace & { warning?: string }>('chats.workspace', { create: true, baseRef: worktreeDraft?.baseRef });
          setPlace(targetId, value);
          if (value.warning) Alert.alert('Worktree created', value.warning);
          setWorktreeDraft(null);
        } finally { setCreatingWorktree(false); }
      }
      const next = await chatCall<ChatState & { title?: string }>('chats.terminal', {
        action,
        command: opts?.command,
        model: opts?.model,
        effort: opts?.effort,
      });
      setChatDetails({ id: targetId, value: next });
      setOpenChat((cur) => cur && cur.id === targetId ? {
        ...cur,
        title: next.title || cur.title,
        author: next.author,
        brand: next.brand ?? cur.brand,
        view: next.view,
        terminalSessionId: next.terminalSessionId,
        terminalRunning: next.terminalRunning,
        canSwitchToChat: next.canSwitchToChat,
        canSwitchToTerminal: next.canSwitchToTerminal,
      } : cur);
      setChatRefresh((value) => value + 1);
      void load('chats', projectId);
    } catch (e) {
      setTerminalError(e instanceof Error ? e.message : 'Could not update terminal view.');
    } finally {
      setSwitchingTerminal(false);
    }
  };

  /** `null` starts a chat outside any project; leave it out to use the current filter, or ask. */
  const createChat = async (target?: string | null) => {
    if (creatingChat.current) return;
    setCreateError('');
    if (target === undefined && chatFilter === null && displayedProjects.length > 0) {
      setChoosingChatProject(true);
      return;
    }
    const targetProjectId = (target === undefined ? chatFilter : target) || undefined;
    // A filter that would hide the new chat goes back to showing every chat.
    const showCreated = () => {
      setChatQuery('');
      if (!matchesChatFilter({ projectId: targetProjectId }, chatFilter)) chooseFilter(null);
      else if (!preview) void load('chats', projectId);
    };
    setChoosingChatProject(false);
    if (preview) {
      const row: Row = { id: `sample-${Date.now()}`, title: 'New thread', brand: 'codex', author: 'Codex', projectId: targetProjectId, updatedAt: Date.now() };
      setSampleChats((current) => [row, ...current]);
      showCreated();
      setOpenChat(row);
      return;
    }
    creatingChat.current = true;
    try {
      const c = client.current;
      if (!c) throw new Error('Connect to the desktop first.');
      const row = await c.call<Row>('chats.create', targetProjectId ? { projectId: targetProjectId } : {});
      setCreatedChatId(row.id);
      setOpenChat(row);
      showCreated();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not create a chat.';
      // The chat list, where this shows, is usually hidden while a chat is open.
      if (openChat) Alert.alert('Could not start a new thread', message);
      else setCreateError(message);
    }
    finally { creatingChat.current = false; }
  };

  const editBot = (row: Row) => {
    setBotConfig(preview ? sampleBot : null);
    setBotDraft(preview ? sampleBot.values : null);
    setBotEditError('');
    setBotEditor(row);
  };

  const botEditorId = botEditor?.id;
  useEffect(() => {
    if (preview || !botEditorId) return;
    const c = client.current;
    if (!c) {
      setBotEditError('Connect to the desktop first.');
      return;
    }
    let active = true;
    void c.call<BotEdit>('bots.edit.get', { id: botEditorId }).then(
      (config) => { if (active) { setBotConfig(config); setBotDraft(config.values); } },
      (e: unknown) => { if (active) setBotEditError(e instanceof Error ? e.message : 'Could not load this bot.'); },
    );
    return () => { active = false; };
  }, [botEditorId, preview]);

  const saveBotEdit = async () => {
    if (!botEditor || !botDraft || botSaving) return;
    setBotSaving(true);
    setBotEditError('');
    try {
      if (preview) setSampleBot((current) => ({ ...current, values: { ...botDraft, name: botDraft.name.trim(), instructions: botDraft.instructions.trim() } }));
      else {
        const c = client.current;
        if (!c) throw new Error('Connect to the desktop first.');
        await c.call('bots.edit.save', { id: botEditor.id, ...botDraft });
        await load('bots', projectId);
      }
      setBotEditor(null);
    } catch (e) { setBotEditError(e instanceof Error ? e.message : 'Could not save this bot.'); }
    finally { setBotSaving(false); }
  };

  const loadBotModels = useCallback(async (agent: string) => {
    if (preview) return agent === 'claude' ? [{ id: 'sonnet', label: 'Sonnet' }] : [{ id: 'codex-mini', label: 'Codex Mini' }];
    const c = client.current;
    if (!c || !botEditorId) throw new Error('Connect to the desktop first.');
    return (await c.call<{ models: ChatModel[] }>('bots.edit.models', { id: botEditorId, agent }, 65_000)).models;
  }, [botEditorId, preview]);

  const setBotHiddenState = async (botId: string, hidden: boolean) => {
    if (hidingBotId) return;
    if (preview) {
      setSampleBotHidden(hidden);
      if (!hidden) setHiddenBotsOpen(false);
      return;
    }
    const c = client.current;
    if (!c || state !== 'online') return;
    setHidingBotId(botId);
    try {
      await c.call('bots.hide', { id: botId, hidden });
      await load('bots', projectId);
      if (!hidden && hiddenBots.length <= 1) setHiddenBotsOpen(false);
    } catch {
      setLoadError(hidden ? 'Could not hide this bot. Check that the desktop app is up to date.' : 'Could not unhide this bot.');
    } finally {
      setHidingBotId(null);
    }
  };

  const unhideAllHiddenBots = async () => {
    if (hidingBotId) return;
    if (preview) {
      setSampleBotHidden(false);
      setHiddenBotsOpen(false);
      return;
    }
    const c = client.current;
    if (!c || state !== 'online') return;
    setHidingBotId('__all__');
    try {
      await c.call('bots.hide', { all: true, hidden: false });
      await load('bots', projectId);
      setHiddenBotsOpen(false);
    } catch {
      setLoadError('Could not unhide bots. Check that the desktop app is up to date.');
    } finally {
      setHidingBotId(null);
    }
  };

  const reorderProject = useCallback(async (id: string, direction: 'up' | 'down') => {
    const c = client.current;
    if (!c || state !== 'online') throw new Error('Connect to the desktop to reorder projects.');
    const result = await c.call<{ projects: Project[] }>('projects.reorder', { id, direction });
    if (Array.isArray(result.projects)) setProjects(result.projects);
  }, [state]);

  const startBotChat = async () => {
    if (!openChat?.bot || !activeChat || activeChat.busy || startingBotChat) return;
    setStartingBotChat(true);
    setBotChatError('');
    try {
      jumpToLatest();
      if (preview) setSampleMessages((current) => current.length && current.at(-1)?.kind !== 'divider'
        ? [...current, { id: `new-${Date.now()}`, kind: 'divider', text: 'New conversation' }]
        : current);
      else {
        const value = await chatCall<ChatState>('bots.chat.new');
        setChatDetails({ id: openChat.id, value });
        setChatRefresh((value) => value + 1);
      }
    } catch (e) { setBotChatError(e instanceof Error ? e.message : 'Could not start a conversation.'); }
    finally { setStartingBotChat(false); }
  };

  const view: Page = tab === 'tasks' && section === 'automations' ? 'automations' : tab;
  useEffect(() => setDeleteError(''), [openChat]);

  const canDeleteChat = openChat?.bot ? botConversation?.botId === openChat.id : Boolean(activeChat?.canDelete);
  const confirmDeleteChat = (listed?: Row) => {
    const c = client.current;
    const item = listed ?? openChat;
    if (!c || !item || deletingChat || (!listed && (!canDeleteChat || activeChat?.busy))) return;
    Alert.alert(item.bot ? 'Delete current conversation?' : 'Delete chat?', item.bot
      ? 'This clears the current conversation on the bot’s host. Earlier conversations stay in your history.'
      : `“${item.title}” will be permanently deleted from Spacron.${item.worktree ? ` Worktree ${item.worktree} is kept.` : ''}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        setDeletingChat(true);
        setDeleteError('');
        void c.call(item.bot ? 'bots.chat.delete' : 'chats.delete', { id: item.id, conversation: botConversation?.number }, 65_000)
          .then(() => {
            if (item.bot) {
              setMessages([]);
              setAsk(undefined);
              setBotConversation(undefined);
              setChatRefresh((value) => value + 1);
            } else {
              if (openChat?.id === item.id) setOpenChat(null);
              setRemoved([item.id]);
              setProjectVersion(n => n+1);
              setRows((items) => items.filter(({ id }) => id !== item.id));
              void load('chats', projectId);
            }
          }).catch((e: Error) => { if (listed) Alert.alert('Could not delete this chat', e.message); else setDeleteError(e.message); }).finally(() => setDeletingChat(false));
      } },
    ]);
  };
  useEffect(() => {
    latestLoad.current++;
    setRows([]);
    setUsageProviders([]);
    setUsageLoading(false);
    setLoadError(null);
    if (state !== 'online' || !pairing) return;
    void load(view, projectId);
    if (view === 'chats' || view === 'bots') {
      const timer = setInterval(() => { void load(view, projectId); }, 8000);
      return () => clearInterval(timer);
    }
  }, [pairing, state, source, view, projectId, load]);

  useEffect(() => {
    const c = client.current;
    if (!c || state !== 'online' || source !== 'desktop') return;
    let active = true;
    void c.call<{icons:DesktopIcons}>('agents.icons', {theme:isDark?'dark':'light'}, 30000).then(result => {
      if (active) setIcons(result.icons);
    }).catch(() => {}); // Older desktops use the bundled fallback.
    return () => { active = false; };
  }, [state, source, catalogVersion, pairing, isDark]);

  const refreshArena = useCallback(async (showSpinner = false) => {
    const c = client.current;
    if (!c || state !== 'online' || source !== 'desktop') return;
    if (showSpinner) setArenaLoading(true);
    try {
      const res = await c.call<{ runs: ArenaRunView[]; agents: ArenaAgentOption[] }>('arena.list', {}, 65_000);
      if (client.current !== c) return;
      setArenaRuns(Array.isArray(res.runs) ? res.runs : []);
      setArenaAgents(Array.isArray(res.agents) ? res.agents : []);
      setArenaError(null);
    } catch (e) {
      if (client.current === c) {
        setArenaError(e instanceof Error ? e.message : 'Could not load Agent Arena. Check that the desktop app is up to date.');
      }
    } finally {
      if (showSpinner && client.current === c) setArenaLoading(false);
    }
  }, [state, source]);

  useEffect(() => {
    if (preview || !pairing || state !== 'online' || source !== 'desktop') return;
    if (tab !== 'chats' || (chatScope !== 'arena' && !openArenaRunId)) return;
    void refreshArena(arenaRuns.length === 0);
    const timer = setInterval(() => { void refreshArena(false); }, openArenaRunId ? 3000 : 8000);
    return () => clearInterval(timer);
  }, [preview, pairing, state, source, tab, chatScope, openArenaRunId, refreshArena]); // eslint-disable-line react-hooks/exhaustive-deps

  const renameArena = useCallback(async (run: ArenaRunView, name: string) => {
    if (preview) {
      setSampleArena((prev) => prev.map((entry) => entry.id === run.id ? { ...entry, matchName: name || undefined } : entry));
      return;
    }
    const c = client.current;
    if (!c || state !== 'online') return;
    try {
      const res = await c.call<{ ok: boolean; runs?: ArenaRunView[] }>('arena.rename', { runId: run.id, name }, 30_000);
      if (Array.isArray(res.runs)) setArenaRuns(res.runs);
      else void refreshArena(false);
    } catch (e) {
      setArenaError(e instanceof Error ? e.message : 'Could not rename Arena run.');
    }
  }, [preview, state, refreshArena]);

  const deleteArena = useCallback(async (run: ArenaRunView, competitor?: ArenaCompetitorView) => {
    if (preview) {
      setSampleArena((prev) => prev.flatMap((entry) => {
        if (entry.id !== run.id) return [entry];
        if (!competitor) return [];
        const remaining = entry.competitors.filter((c) => c.chatId !== competitor.chatId);
        return remaining.length ? [{ ...entry, competitors: remaining }] : [];
      }));
      if (!competitor && openArenaRunId === run.id) setOpenArenaRunId(null);
      return;
    }
    const c = client.current;
    if (!c || state !== 'online') return;
    try {
      const res = await c.call<{ ok: boolean; runs?: ArenaRunView[] }>('arena.delete', {
        runId: run.id,
        ...(competitor?.chatId ? { chatId: competitor.chatId } : {}),
      }, 65_000);
      if (Array.isArray(res.runs)) setArenaRuns(res.runs);
      else void refreshArena(false);
      if (!competitor && openArenaRunId === run.id) setOpenArenaRunId(null);
    } catch (e) {
      setArenaError(e instanceof Error ? e.message : 'Could not delete Arena run.');
    }
  }, [preview, state, openArenaRunId, refreshArena]);

  const refreshProjects = useCallback(() => {
    const c = client.current;
    if (state !== 'online' || !c) return () => {};
    let active = true;
    void c.call<{ projects: Project[] }>('projects.list').then((result) => {
      if (!active) return;
      setProjects(result.projects);
      setProjectId((id) => result.projects.some((project) => project.id === id) ? id : null);
      setProjectsUnavailable(false);
    }).catch(() => { if (active) setProjectsUnavailable(true); });
    return () => { active = false; };
  }, [state]);
  useEffect(() => refreshProjects(), [pairing, tab, chatScope, refreshProjects]);

  useEffect(() => {
    const c = client.current;
    if (!c || state !== 'online') return;
    return c.on((event,data) => {
      const scopes: string[] = event === 'chats.changed' ? ['chats'] :
        event === 'desktop.changed' && Array.isArray(data?.scopes) ? data.scopes : [];
      if (scopes.includes('projects')) refreshProjects();
      if (scopes.includes('arena') || scopes.includes('catalog')) void refreshArena();
      if (view === 'chats' && scopes.includes('chats')) setProjectVersion(n => n + 1);
      if (scopes.includes(view) || scopes.includes('projects') || scopes.includes('catalog')) void load(view, projectId);
    });
  }, [state,source,pairing,view,projectId,load,refreshProjects,refreshArena]);

  const fetchProjectChats = useCallback(async (id: string): Promise<Row[]> => {
    if (preview) return sampleChats.filter((chat) => chat.projectId === id);
    const c = client.current;
    if (!c) throw new Error('offline');
    const { chats } = await c.call<{ chats: { id: string; title: string; provider: string; author?: string; project?: string; projectId?: string; brand?: string; phase?: string; busy?: boolean }[] }>('chats.list', { scope: 'project', projectId: id });
    return chats.map((chat) => {
      const status = chatPhase(chat);
      return {
        id: chat.id, title: chat.title, sub: chat.author ?? chat.provider, status,
        tone: tone(status), brand: chat.brand, projectId: chat.projectId ?? id, author: chat.author ?? chat.provider,
      };
    });
  }, [preview, sampleChats]);

  const loadIcon = useCallback(async (kind: IconKind, id: string) => {
    const result = await client.current?.call<{ uri: string | null }>(
      kind === 'project' ? 'projects.icon.get' : 'bots.avatar.get', { id },
    );
    return result?.uri ?? null;
  }, []);

  const saveIcon = async (icon: string) => {
    if (!iconTarget) return;
    const { kind, id } = iconTarget;
    if (preview) {
      if (kind === 'project') setSampleProjectIcon(icon);
      else setSampleBotAvatar(icon);
    } else {
      const c = client.current;
      if (!c || state !== 'online') throw new Error('Connection unavailable');
      await c.call(kind === 'project' ? 'projects.icon.set' : 'bots.avatar.set', { id, icon });
      if (kind === 'project') setProjects((current) => current.map((project) => project.id === id ? { ...project, icon } : project));
      else await load('bots', projectId);
    }
    if (kind === 'bot') setBotEditor((row) => row?.id === id ? { ...row, avatar: icon } : row);
    setIconTarget(null);
  };

  const setKind = async (key: typeof KINDS[number]['key'], value: boolean) => {
    const c = client.current;
    if (!c || alertSaving) return;
    setAlertSaving(true);
    setAlertError(false);
    try {
      const result = await c.call('settings.set', { alerts: { [key]: value } });
      if (client.current === c) setAlerts(result.alerts);
    } catch {
      if (client.current === c) setAlertError(true);
    } finally {
      setAlertSaving(false);
    }
  };

  const setDesktopPref = async (patch: { backgroundAutoCompact?: boolean; agentAutoUpdateOnIdle?: boolean }) => {
    const c = client.current;
    if (!c || desktopPrefsSaving) return;
    setDesktopPrefsSaving(true);
    try {
      const next = await c.call<{ backgroundAutoCompact: boolean; agentAutoUpdateOnIdle: boolean; pendingCliUpdates: number; updatingClis: number }>('desktop.prefs.set', patch);
      if (client.current === c) setDesktopPrefs(next);
    } catch {
      setAlertError(true);
    } finally {
      setDesktopPrefsSaving(false);
    }
  };

  const reopenArchivedChat = async () => {
    const c = client.current;
    if (!c || state !== 'online' || source !== 'desktop') return;
    setProjectMenu(false);
    try {
      const res = await c.call<{ chat: Row | null }>('chats.reopen', projectId ? { projectId } : {}, 30_000);
      if (!res?.chat) {
        Alert.alert('Nothing to reopen', 'No archived or recently closed chats were found.');
        return;
      }
      setChatScope('chats');
      setOpenChat(res.chat);
      void load('chats', projectId);
    } catch (e) {
      Alert.alert('Could not reopen chat', e instanceof Error ? e.message : 'The desktop did not respond.');
    }
  };

  const toggleNotifications = (enabled: boolean) => {
    requestPushPermission.current = enabled && state === 'online';
    onNotificationsChange(enabled);
  };

  const enablePushPermission = () => {
    requestPushPermission.current = true;
    setPushRefresh((value) => value + 1);
  };

  let pushDetail = 'Connect a computer to receive alerts.';
  if (pairing) {
    if (notificationsEnabled === null) pushDetail = 'Loading notification settings…';
    else if (state !== 'online' || source !== 'desktop') pushDetail = 'Changes sync when your computer reconnects.';
    else if (!notificationsEnabled) {
      pushDetail = {
        checking: 'Pausing notifications…',
        ready: 'Pausing notifications…',
        direct: 'Pausing notifications…',
        denied: 'Paused',
        unavailable: 'Paused',
        error: 'Could not pause notifications.',
      }[pushState];
    } else {
      pushDetail = {
        checking: 'Checking notification setup…',
        ready: 'Enabled for this phone (works when closed)',
        direct: backgroundAlertsActive
          ? 'Enabled (works even when the app is closed)'
          : 'Enabled while connected to your computer',
        denied: 'Allow notifications on this phone to receive alerts.',
        unavailable: 'Restart Spacron on your computer to finish notification setup.',
        error: 'Could not sync notification settings.',
      }[pushState];
    }
  }

  const dot = state === 'online' ? t.success : state === 'connecting' ? t.warning : t.error;
  const activeTab = TABS.find((item) => item.key === tab)!;
  const empty = state === 'online' && source === 'server' && view !== 'chats' ? 'Not available while your computer is off. Your chats still are.' : state === 'online' ? loadError ?? (view === 'usage' && usageLoading ? 'Loading usage…' : `No ${view} right now.`) : state === 'connecting' ? 'Connecting to your computer…' : 'Your computer is not reachable. Make sure Spacron is open and on the same network.';
  const viaServer = state === 'online' && source === 'server';
  const links = useLinkRequests(client.current, viaServer && !preview);
  // Like the file viewer, shown inside the open chat's modal when there is one.
  const linkSheet = links.request && <LinkRequestSheet key={links.request.id} theme={t} request={links.request} more={links.more}
    answer={links.answer} onClose={() => links.close(links.request.id)} />;
  const displayedProjects = preview ? [{ id: SAMPLE_PROJECT_ID, name: 'Example project', icon: sampleProjectIcon }] : projects;
  const selectedProject = displayedProjects.find((project) => project.id === projectId);
  const desktop = !preview && state==='online' && source==='desktop' ? client.current : null;
  const threadProject = displayedProjects.find(p=>p.id===openChat?.projectId);
  const showDetails = () => {
    if (!openChat) return;
    setDetailsFor(chatRows.find((row) => row.id === openChat.id) ?? { ...openChat, author: activeChat?.author, brand: activeChat?.brand ?? openChat.brand, model: activeChat?.model, effort: activeChat?.effort, access: activeChat?.access });
  };
  const viewer = files && desktop && <ProjectFiles theme={t} {...files} client={desktop} close={()=>openFiles(undefined)}/>;
  useEffect(() => { if (!desktop) setBrowserOpen(false); }, [desktop]);
  // Each Project, Bot and Standard chat has its own browser; with none picked, show them all.
  const browserProject = openChat ? openChat.projectId : chatScope === 'chats' ? projectId : undefined;
  const browserScope: BrowserScope | undefined = openChat?.bot ? { kind: 'bot', id: openChat.id }
    : openChat?.browserId ? { kind: 'chat', id: openChat.browserId }
    : browserProject ? { kind: 'project', id: browserProject }
    : openChat ? { kind: 'chat', id: openChat.id } : undefined;
  const browserViewer = browserOpen && desktop && <BrowserRoom key={browserScope ? `${browserScope.kind}:${browserScope.id}` : ''}
    client={desktop} theme={t} scope={browserScope} close={() => setBrowserOpen(false)} />;
  const browserButton = desktop && <Pressable hitSlop={3} style={s.segmentAdd} accessibilityRole="button"
    accessibilityLabel="View desktop browser" onPress={() => setBrowserOpen(true)}>
    <Ionicons name="globe-outline" size={21} color={t.text} />
  </Pressable>;
  const botCols = view !== 'bots' ? 1 : layoutBotCols;
  const grid = botCols > 1;
  const displayedUsage = preview ? sampleUsage : usageProviders;
  const tabBarHostWidth = splitLayout ? sidebarWidth : width;
  const tabBarPadH = splitLayout ? 6 : Math.max(insets.left, insets.right, 12);
  const tabBarInnerWidth = Math.min(tabBarHostWidth - tabBarPadH * 2, 580);
  const tightTabs = tabBarInnerWidth < 310;
  const tabPillWidth = Math.max(22, Math.min(48, (tabBarInnerWidth - 12) / TABS.length - 6));
  const sampleBotRow: Row = { id: 'digest', bot: true, title: sampleBot.values.name, sub: 'Codex · Weekly schedule', status: sampleBot.values.enabled ? 'Enabled' : 'Paused', avatar: sampleBotAvatar };
  const displayedHiddenBots = preview ? (sampleBotHidden ? [sampleBotRow] : []) : hiddenBots;
  const exampleStatus = previewStep === 'finished' ? 'Finished' : previewStep === 'running' ? 'Running' : 'Idle';
  const exampleTone = tone(exampleStatus);
  const exampleRows: Record<Page, Row[]> = {
    chats: [
      { id: 'onboarding', title: EXAMPLE_TITLE, sub: 'Example project · Codex', status: exampleStatus, tone: exampleTone, brand: 'codex', projectId: SAMPLE_PROJECT_ID, author: 'Codex', access: 'auto', worktree: 'onboarding-review', updatedAt: SAMPLE_START - 600_000 },
      { id: 'planning', title: 'Plan a product demo', sub: 'Codex', status: 'Idle', brand: 'codex', author: 'Codex', effort: 'high', access: 'full-access', updatedAt: SAMPLE_START - 3_560_000, previousAgents: [{ name: 'Claude Code', brand: 'claude', model: 'Sonnet' }] },
    ],
    bots: sampleBotHidden ? [] : [sampleBotRow],
    tasks: [{ id: 'review', title: EXAMPLE_TASK, status: exampleStatus, tone: exampleTone }],
    automations: [{ id: 'automation', title: 'Weekly digest', sub: 'Mondays at 9:00 AM', status: 'Enabled' }],
    usage: [],
    settings: [],
  };
  const chatRows = preview ? [...sampleChats, ...exampleRows.chats].map((chat) => ({ ...chat, ...sampleEdits[chat.id] })).filter((chat) => matchesChatFilter(chat, chatFilter)) : pairing ? rows : [];
  // The desktop keeps a chat marked Done until it is opened there; one read here is not new here either.
  const unreadRows = chatRows.map((chat) => chat.unread && (chat.id === openChat?.id || (chat.updatedAt ?? 0) <= (seenChats[chat.id] ?? 0)) ? { ...chat, unread: false } : chat);
  const shownChats = searchChats(unreadRows, chatQuery);
  const listHeader = (
            <View>
            {view === 'chats' && away && desktop && <AwayCard summary={away} theme={t} onClose={() => setAway(null)}
              onOpen={({ chatId, title, projectId: project }) => {
                if (chatId) setOpenChat(rows.find((row) => row.id === chatId) ?? { id: chatId, title, projectId: project });
              }} />}
            {view === 'chats' && (chatRows.length > 5 || Boolean(chatQuery)) && (
              <View style={[s.card, s.chatSearch]}>
                <Ionicons name="search-outline" size={17} color={t.textSecondary} />
                <TextInput value={chatQuery} onChangeText={setChatQuery} placeholder="Search chats" placeholderTextColor={t.textMuted}
                  autoCapitalize="none" autoCorrect={false} accessibilityLabel="Search chats" style={s.chatSearchInput} />
                {Boolean(chatQuery) && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8} onPress={() => setChatQuery('')}>
                  <Ionicons name="close-circle" size={18} color={t.textSecondary} />
                </Pressable>}
              </View>
            )}
            {view === 'chats' && selectedProject && !preview && pairing && (
              <View style={s.projectTools}>
                {desktop && <Pressable accessibilityRole="button" accessibilityLabel={`Files in ${selectedProject.name}`} onPress={() => setFiles(selectedProject)}
                  style={({ pressed }) => [s.botToolbarBtn, pressed && { backgroundColor: t.raised }]}>
                  <Ionicons name="folder-open-outline" size={15} color={t.textSecondary} />
                  <Text style={s.botToolbarText}>Files</Text>
                </Pressable>}
                <Pressable accessibilityRole="button" accessibilityLabel={`Terminals in ${selectedProject.name}`}
                  onPress={() => { setTerminalProject(selectedProject.id); setTerminalsOpen(true); }}
                  style={({ pressed }) => [s.botToolbarBtn, pressed && { backgroundColor: t.raised }]}>
                  <Ionicons name="terminal-outline" size={15} color={t.textSecondary} />
                  <Text style={s.botToolbarText}>Terminals</Text>
                </Pressable>
              </View>
            )}
            {preview && <View style={[s.card, s.emptyCard, s.previewTask]}>
              <Text style={s.title}>{EXAMPLE_TASK}</Text>
              <Text style={s.muted}>{previewStep === 'running' ? 'Codex is reviewing the checklist…' : previewStep === 'finished' ? 'Finished. Open the project chat to read the result.' : 'Run a sample task to watch its status change.'}</Text>
              {previewStep !== 'running' && <Button title={previewStep === 'finished' ? 'Run again' : 'Run sample task'} onPress={() => {
                setPreviewStep('running');
                setTab('chats');
              }} />}
              {previewStep === 'finished' && <Button kind="secondary" title="Open project chat" onPress={() => {
                setTab('chats');
                setChatScope('chats');
                setOpenChat({ id: 'onboarding', title: EXAMPLE_TITLE, brand: 'codex', projectId: SAMPLE_PROJECT_ID, worktree: 'onboarding-review' });
              }} />}
            </View>}
            </View>
  );
  const listEmpty = (
            <View style={[s.card, s.emptyCard]}>
            <View style={s.tile}><TabIcon item={activeTab} active={false} size={22} color={t.text} /></View>
            <Text style={s.title}>{pairing === null ? 'Connect your computer' : activeTab.title ?? activeTab.label}</Text>
            <Text style={s.muted}>
              {view === 'chats' && chatQuery ? 'No chats match your search.' : pairing ? empty : pairing === undefined ? 'Loading connection…' : 'Pair with Spacron desktop to see your work here.'}
            </Text>
            {pairing === null && <Button title="Set up connection" onPress={() => setTab('settings')} />}
            {pairing === null && <Button kind="secondary" title="Try without a computer" onPress={() => setPreviewStep('ready')} />}
          </View>
  );
  const chatFilterLabel = chatFilter === null ? 'All chats' : chatFilter === NO_PROJECT ? 'No project' : selectedProject?.name ?? 'Project';
  const previewMessages = openChat ? [...(EXAMPLE_CHATS[openChat.id] ?? [])] : [];
  if (openChat?.id === 'onboarding' && previewStep === 'finished') {
    previewMessages.push({ id: 'result', kind: 'assistant', text: 'Move the setup check to the top so people can confirm they’re ready before following the rest of the checklist.', at: Date.now() });
  }
  const connectionLabel = pairing
    ? (state === 'online' && source === 'server' ? 'Server' : { online: 'Connected', connecting: 'Connecting', offline: 'Offline' }[state])
    : pairing === undefined ? 'Connecting' : 'Unpaired';

  const rawThread = preview ? [...previewMessages, ...sampleMessages] : messages;
  const threadBusy = !preview && Boolean(openChat && (activeChat?.busy || sendingNow));
  // An agent can read as idle for a moment mid-turn; its steps stay open until that lasts.
  const turnHeld = useHeld(threadBusy, 1500, openChat?.id);
  const threadData = useMemo(() => {
    const grouped = newestFirst(rawThread);
    if (!preview && openChat && (activeChat?.busy || sendingNow)) {
      const last = grouped[0];
      const hasRunning = last?.kind === 'activity' && (last.calls ?? [last]).some((c) => c.status === 'running');
      if (!hasRunning && !ask) {
        grouped.unshift({
          id: '__local_working__',
          kind: 'activity',
          text: activeChat?.activity || `${openChat.bot ? openChat.title : activeChat?.author ?? 'Agent'} is working…`,
          status: 'running',
        });
      }
    }
    // A bot's thread is one reply per run, with no steps to fold.
    return openChat?.bot ? grouped : foldTurns(grouped, turnHeld);
  }, [rawThread, preview, openChat, activeChat?.busy, activeChat?.activity, activeChat?.author, sendingNow, ask, turnHeld]);

  const isTerminalThread = !openChat?.bot && (activeChat?.view ?? openChat?.view) === 'terminal';
  const terminalThreadSessionId = isTerminalThread
    ? (activeChat?.terminalSessionId !== undefined ? activeChat.terminalSessionId : openChat?.terminalSessionId ?? null)
    : null;
  const terminalThreadRunning = isTerminalThread
    ? Boolean(activeChat?.terminalRunning ?? openChat?.terminalRunning ?? (terminalThreadSessionId != null))
    : false;
  const terminalCanSwitchToChat = isTerminalThread
    ? Boolean(activeChat?.canSwitchToChat ?? openChat?.canSwitchToChat)
    : false;
  const canOpenInTerminal = !preview && desktop && Boolean(openChat) && !openChat?.bot && !isTerminalThread
    && (activeChat?.canSwitchToTerminal ?? openChat?.canSwitchToTerminal ?? true);
  const canMerge = Boolean(canFileChats && openChat && !openChat.bot && openPlace?.worktree && openPlace.branch && openPlace.target);
  const hasContextPill = Boolean(!isTerminalThread && !openChat?.bot && !preview && desktop && activeChat?.context && (activeChat.context.percent != null || activeChat.context.compactStatus === 'running' || activeChat.context.compactStatus === 'queued'));
  // Reserve space for the title before deciding whether to wrap the actions.
  const headerActionsWidth = (desktop ? 48 : 0) + (desktop && threadProject ? 48 : 0)
    + (canOpenInTerminal ? 48 : 0)
    + (isTerminalThread && desktop ? (terminalCanSwitchToChat ? 116 : 48) : 0)
    + (!isTerminalThread && changedFiles.length && !preview ? 80 : 0)
    + (hasContextPill ? 76 : 0)
    + (canDeleteChat && !preview ? 48 : 0) + (canMerge ? 48 : 0);
  const wrapActions = headerActionsWidth > 0 && detailWidth < 104 + headerActionsWidth
    + (openChat?.bot ? 46 : 0) + ((activeChat?.activeSubagents || activeChat?.subagents?.length) ? 114 * fontScale : 0) + 115 * fontScale;
  const showQuestion = !isTerminalThread && ask && !preview && (source === 'desktop' || (viaServerChat && (ask.requestId === undefined || serverAccess?.control?.on)));
  const serverNote = viaServerChat && serverAccess && !showQuestion
    ? serverChatNote(serverAccess.control, serverAccess.needsDesktop, queuedNote?.id === openChat?.id ? queuedNote?.note : null) : null;
  const answering = !!showQuestion && chatKeyboardOpen;
  // Nothing sent yet: the composer waits in the middle, without the agent's mark.
  // Not behind an open chat, where nobody would see it.
  const snowOnList = snow && view === 'chats' && chatScope === 'chats' && (splitLayout || !openChat);
  const newThread = !!openChat && !openChat.bot && !isTerminalThread && !threadData.length && !historyStatus && !showQuestion
    && (chatLoaded || viaServerChat || createdChatId === openChat.id)
    && !activeChat?.busy && !chatQueue.length;
  const loadMedia: MediaLoad | undefined = desktop && openChat && !openChatIsBot
    ? (path, offset = 0) => desktop.call('chats.media', { id: openChat.id, path, offset }, 65_000) : undefined;
  const mediaOf = (media?: ChatMediaRef[]) => media?.length ? <ChatMedia chat={openChatId ?? ''} media={media} load={loadMedia} theme={t}
    onOpenImage={(uri, label) => setPreviewImage({ uri, label })}/> : null;
  const resolveSpacronLink = useCallback((href: string): (() => void) | undefined => {
    const target = resolveSpacronTarget(href, {
      rows,
      hiddenBots,
      projects,
      arenaRuns: preview ? sampleArena : arenaRuns,
    });
    if (!target) return undefined;
    if (target.kind === 'thread') {
      return () => {
        setOpenArenaRunId(null);
        setTab('chats');
        setChatScope('chats');
        setOpenChat(target.row ?? { id: target.id, title: 'Chat' });
        setChatRefresh((v) => v + 1);
      };
    }
    if (target.kind === 'bot') {
      return () => {
        setOpenArenaRunId(null);
        setTab('bots');
        setOpenChat(target.row ?? { id: target.id, title: 'Bot', bot: true });
        setChatRefresh((v) => v + 1);
      };
    }
    if (target.kind === 'project') {
      return () => {
        setOpenArenaRunId(null);
        setOpenChat(null);
        setTab('chats');
        setChatScope('chats');
        chooseFilter(target.project.id);
      };
    }
    return () => {
      setOpenChat(null);
      setTab('chats');
      setChatScope('arena');
      setOpenArenaRunId(target.runId);
      void refreshArena(false);
    };
  }, [rows, hiddenBots, projects, preview, sampleArena, arenaRuns, refreshArena]);

  const renderMessage = (item: ChatMessage): React.ReactElement => item.handover ? (
    <HandoverCard handover={item.handover} theme={t}/>
  ) : item.kind === 'turn' && item.turn ? (
    <TurnHeader turn={item.turn} open={openTurns.has(item.id)} time={item.turn.endedAt == null ? undefined : messageTime(item.turn.endedAt)} theme={t}
      onToggle={() => toggleTurn(item.id)} onGrow={followSteps}>
      {item.steps?.map(step => <View key={step.id}>{renderMessage(step)}</View>)}
    </TurnHeader>
  ) : item.kind === 'divider' ? (
    <View style={s.chatDivider}><Text style={s.muted}>{item.text}</Text></View>
  ) : item.id === '__local_working__' ? (
    <WorkingLine text={item.text} t={t}/>
  ) : item.kind === 'activity' ? (
    <View style={{gap:10}}>
      <ToolStrip calls={item.calls ?? [item]} t={t}/>
      {mediaOf((item.calls ?? [item]).flatMap(call => call.media ?? []))}
    </View>
  ) : item.kind === 'user' ? (
    <View>
    <View style={[s.message, s.userMessage, wide && { maxWidth: '80%' }]}>
      {item.images?.map((uri,i) => (
        <Pressable key={i} accessibilityRole="button" accessibilityLabel="View image"
          onPress={() => setPreviewImage({ uri })}
          style={({ pressed }) => ({ borderRadius: 12, overflow: 'hidden', opacity: pressed ? 0.85 : 1 })}>
          <Image source={{uri}} resizeMode="contain" style={{width:210,height:180}}/>
        </Pressable>
      ))}
      {visibleUserMessage(item.text) ? <Text selectable style={s.messageText}>{visibleUserMessage(item.text)}</Text> : null}
    </View>
    <View style={s.sentActions}>
      {/* Only a desktop that can go back to this message marks it editable. */}
      {item.hasCheckpoint && desktop && !openChatIsBot && (
        <View style={s.checkpointHint} accessibilityLabel="Has Git file checkpoint">
          <Ionicons name="git-commit-outline" size={14} color={t.textMuted} />
        </View>
      )}
      {item.editable && desktop && !openChatIsBot && !activeChat?.busy && !sendingNow && !chatQueue.length && (
        <Pressable accessibilityRole="button" accessibilityLabel={item.hasCheckpoint ? 'Edit or rewind this message' : 'Edit this message'} hitSlop={5}
          onPress={() => setEditing(item)} style={({ pressed }) => [s.replyAction, pressed && { backgroundColor: t.active }]}>
          <Ionicons name="pencil-outline" size={15} color={t.textSecondary} />
        </Pressable>
      )}
      {!!item.at && <Text style={s.messageTime}>{messageTime(item.at)}</Text>}
    </View>
    </View>
  ) : (
    <View>
      {mediaOf(item.media)}
      {!!item.text && <ChatReply chat={openChatId ?? ''} load={loadMedia} onImagePress={(uri, label) => setPreviewImage({ uri, label })} localLink={(href) => {
        const spacron = resolveSpacronLink(href);
        if (spacron) return spacron;
        if (!desktop || !threadProject) return undefined;
        const initial = fileLink(href, threadProject.path);
        return initial === undefined ? undefined : () => openFiles({ project: threadProject, initial });
      }} text={item.text} onVisualCompose={text => visualDraft.current?.(text)} syncVisual={desktop && item.visuals ? (file, controls) =>
        chatCall('visuals.controls', { file, controls, bot: openChatIsBot }) : undefined} visuals={item.visuals} theme={t}/>}
      {item.pastQuestions && <View style={[s.card, { padding: 14 }]}>
        <Text style={s.muted}>Questions</Text>
        {item.pastQuestions.map((question, i) => <Text key={i} style={{color:t.text}}>{question}</Text>)}
      </View>}
      <View style={s.replyActions}>
        {!!item.text && <>
          <Pressable accessibilityRole="button" accessibilityLabel="Copy or share this reply" hitSlop={5}
            onPress={() => void Share.share({ message: item.text }).catch(() => {})} style={({ pressed }) => [s.replyAction, pressed && { backgroundColor: t.active }]}>
            <Ionicons name="copy-outline" size={15} color={t.textSecondary} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Reply to this message" hitSlop={5}
            onPress={() => visualDraft.current?.(quoteReply(item.text))} style={({ pressed }) => [s.replyAction, pressed && { backgroundColor: t.active }]}>
            <Ionicons name="arrow-undo-outline" size={15} color={t.textSecondary} />
          </Pressable>
        </>}
        <Pressable accessibilityRole="button" accessibilityLabel="Report this reply" hitSlop={5} onPress={reportReply}
          style={({ pressed }) => [s.replyAction, pressed && { backgroundColor: t.active }]}>
          <Ionicons name="flag-outline" size={14} color={t.textSecondary} />
        </Pressable>
        {!!item.at && <Text style={s.messageTime}>{messageTime(item.at)}</Text>}
      </View>
      {item.changes && item.changes.length > 0 && (
        <TurnChangesStrip
          changes={item.changes}
          theme={t}
          onOpen={(focusPath) => setChangesSheet({ open: true, focusPath })}
        />
      )}
    </View>
  );
  const chatSurface = openChat ? (
    <KeyboardAvoidingView style={s.threadSurface} behavior="padding" enabled={Platform.OS === 'ios' || chatKeyboardOpen}>
      <View style={s.threadSurface} onLayout={event => setThreadHeight(event.nativeEvent.layout.height)}>
        {isTerminalThread ? (
          <View style={[s.threadSurface, { paddingTop: headerHeight }]}>
            {terminalThreadSessionId != null && client.current ? (
              <TerminalScreen
                key={terminalThreadSessionId}
                session={{
                  id: terminalThreadSessionId,
                  title: openChat.title,
                  project: threadProject?.name,
                  brand: activeChat?.brand ?? openChat.brand,
                  running: terminalThreadRunning,
                }}
                client={client.current}
                online={state === 'online'}
                theme={t}
              />
            ) : (
              <View style={s.terminalRelaunchWrap}>
                <View style={[s.terminalRelaunchIcon, { backgroundColor: t.card, borderColor: t.border }]}>
                  <AgentMark brand={activeChat?.brand ?? openChat.brand} name={activeChat?.author ?? openChat.author} fallback size={26} color={t.text} />
                </View>
                <Text style={[s.terminalRelaunchTitle, { color: t.text }]}>
                  {switchingTerminal ? `Starting ${activeChat?.author ?? openChat.author ?? 'CLI'}…` : `${activeChat?.author ?? openChat.author ?? 'CLI'} terminal ended`}
                </Text>
                <Text style={[s.muted, { textAlign: 'center', maxWidth: 300 }]}>
                  {desktop
                    ? 'Terminal sessions stop when the CLI exits or the desktop restarts. Relaunch to pick back up in this workspace.'
                    : 'Connect to your desktop to view or relaunch this terminal thread.'}
                </Text>
                <View style={s.terminalRelaunchActions}>
                  <Button
                    title={switchingTerminal ? 'Starting…' : `Relaunch ${activeChat?.author ?? openChat.author ?? 'terminal'}`}
                    disabled={!desktop || switchingTerminal}
                    onPress={() => { void runTerminalAction('relaunch'); }}
                  />
                  {terminalCanSwitchToChat && (
                    <Button
                      kind="secondary"
                      title="Open in Chat"
                      disabled={!desktop || switchingTerminal}
                      onPress={() => { void runTerminalAction('chat'); }}
                    />
                  )}
                </View>
              </View>
            )}
            {openPlace?.show && threadProject && !shortLandscape && (
              <View style={{ paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }}>
                <WorkspaceRow place={openPlace} theme={t} />
              </View>
            )}
          </View>
        ) : (
        <View style={[s.threadSurface, s.threadClip]}>
          {snow && newThread && <FallingSnow theme={t} />}
          {!openChat.bot && threadData.length > 0 && <View pointerEvents="none" style={s.threadBrand}><AgentMark brand={activeChat?.brand ?? openChat.brand} size={184} color={t.text} /></View>}
          {/* Offset zero is always the newest edge, independent of row measurements.
              Only preserve a particular visible row while reading older replies. */}
          <FlatList inverted key={openChat.id} ref={threadList} data={threadData} keyExtractor={message => message.id}
            contentContainerStyle={[s.threadBody, detailWidth > 780 && s.threadBodyWide,
              { paddingTop: 14, paddingBottom: answering ? 12 : headerHeight + 12 }]}
            scrollIndicatorInsets={{bottom: answering ? 0 : headerHeight}}
            keyboardShouldPersistTaps="handled"
            bounces={false} overScrollMode="never"
            maintainVisibleContentPosition={readingHistory ? { minIndexForVisible: 0 } : undefined}
            scrollEventThrottle={16}
            onScroll={({ nativeEvent }) => {
              threadOffset.current = nativeEvent.contentOffset.y;
              const away = nativeEvent.contentOffset.y > 8;
              setReadingHistory(away);
            }}
            ListHeaderComponent={!preview && activeChat?.backgroundTasks?.length
              ? <BackgroundTasks tasks={activeChat.backgroundTasks} list={activeChat.taskList} theme={t}
                readOutput={desktop ? (taskId) => readTaskOutput(openChat.id, taskId) : undefined}
                view={desktop ? (taskId) => viewTask(openChat.id, taskId) : undefined} /> : null}
            ListEmptyComponent={historyStatus || newThread || !chatLoaded ? null : <Text style={s.muted}>No messages yet.</Text>}
            ListFooterComponent={!preview && historyStatus ? <Text style={s.muted}>{historyStatus}</Text> : null}
            ItemSeparatorComponent={() => <View style={s.threadGap} />}
            renderItem={({ item }) => renderMessage(item)} />
          {readingHistory && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showQuestion && ask ? 'Needs you, jump to latest' : 'Jump to latest'}
              onPress={jumpToLatest}
              style={({ pressed }) => [
                s.jumpLatest,
                { backgroundColor: t.card, borderColor: showQuestion && ask ? t.warning : t.borderStrong },
                pressed && { opacity: 0.8 },
              ]}
            >
              {showQuestion && ask && <View style={[s.dot, { backgroundColor: t.warning }]} />}
              <Ionicons name="chevron-down" size={15} color={t.text} />
              <Text style={[s.jumpLatestText, { color: t.text }]}>
                {showQuestion && ask ? 'Needs you · Latest' : 'Jump to latest'}
              </Text>
            </Pressable>
          )}
        </View>
        )}
        {!answering && !isTerminalThread && <EdgeScrim edge="top" height={headerHeight + 8} solid={14} dark={isDark} />}
        <View style={[s.threadHeader, answering && { display: 'none' }]} onLayout={e => setHeaderHeight(e.nativeEvent.layout.height + 8)}>
          <View style={[s.header, shortLandscape && s.headerCompact, wrapActions && { flexWrap: 'wrap', paddingHorizontal: 10, rowGap: 4 }]}>
            <Pressable style={s.iconAction} accessibilityRole="button" accessibilityLabel={splitLayout ? 'Close chat' : openChat.bot ? 'Back to bots' : 'Back to chats'} disabled={deletingChat} onPress={() => setOpenChat(null)} hitSlop={6}>
              <Ionicons name={splitLayout ? 'close' : 'arrow-back'} size={22} color={t.text} />
            </Pressable>
            <View style={s.rowCopy}>
              {/* Full names when they fit on one line; otherwise the thread name moves to the next. */}
              <View style={[s.threadCrumbs, shortLandscape && { flexWrap: 'nowrap' }]}>
                {!openChat.bot && <View style={s.threadCrumb}>
                  <Pressable style={({ pressed }) => [s.threadProjectButton, pressed && { opacity: 0.6 }]} hitSlop={{ top: 12, bottom: 8, left: 6, right: 4 }}
                    accessibilityRole="button" accessibilityLabel={`New thread in ${threadProject?.name ?? 'No Project'}`}
                    disabled={deletingChat} onPress={() => void createChat(openChat.projectId ?? null)}>
                    <Text style={s.threadProject} numberOfLines={1}>{threadProject?.name ?? 'No Project'}</Text>
                  </Pressable>
                  <Text style={s.threadSlash} importantForAccessibility="no" accessibilityElementsHidden>/</Text>
                </View>}
                <Pressable style={s.threadTitleButton} disabled={Boolean(openChat.bot)} hitSlop={{ top: 8, bottom: 12, right: 6 }}
                  accessibilityRole={openChat.bot ? undefined : 'button'} accessibilityHint={openChat.bot ? undefined : 'Shows chat details'} onPress={showDetails}>
                  <Text style={s.threadTitle} numberOfLines={openChat.bot && !shortLandscape ? 2 : 1}>{openChat.title}</Text>
                </Pressable>
              </View>
              {(preview || openChat.bot || isTerminalThread) && (
                <Text numberOfLines={1} style={s.muted}>
                  {preview ? 'Sample conversation' : openChat.bot ? openChat.sub : 'Terminal'}
                </Text>
              )}
            </View>
            {(Boolean(activeChat?.activeSubagents) || Boolean(activeChat?.subagents?.length)) && (
              <Pressable accessible accessibilityLabel={(activeChat?.activeSubagents || activeChat?.subagents?.length || 0) + ' sub-agents'}
                accessibilityRole={activeChat?.subagents ? 'button' : undefined} disabled={!activeChat?.subagents} hitSlop={8} onPress={() => setSubagentsOpen(true)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: t.raised, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10 }}>
                {wrapActions && <Ionicons name="people-outline" size={15} color={t.text} />}
                <Text style={{ color: t.text, fontSize: 12 }}>
                  {activeChat?.activeSubagents
                    ? `${activeChat.activeSubagents}${!wrapActions ? (activeChat.activeSubagents === 1 ? ' sub-agent' : ' sub-agents') : ''}`
                    : `${activeChat?.subagents?.length ?? 0}${!wrapActions ? ((activeChat?.subagents?.length ?? 0) === 1 ? ' sub-agent' : ' sub-agents') : ''}`}
                </Text>
              </Pressable>
            )}
            {openChat.bot && <IconMark kind="bot" id={openChat.id} icon={openChat.avatar} load={loadIcon} size={38} color={t.text} />}
            <View style={wrapActions ? s.wrappedActions : s.headerActions}>
              {!isTerminalThread && !openChat.bot && !preview && desktop && activeChat?.context && (activeChat.context.percent != null || activeChat.context.compactStatus === 'running' || activeChat.context.compactStatus === 'queued') && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={activeChat.context.percent != null ? `Context ${activeChat.context.percent}% used` : 'Context compaction'}
                  onPress={() => setContextOpen(true)}
                  style={({ pressed }) => [s.changesPill, pressed && { opacity: 0.72 }]}
                >
                  {activeChat.context.compactStatus === 'running'
                    ? <ActivityIndicator size="small" color={t.text} />
                    : <Ionicons name="speedometer-outline" size={14} color={(activeChat.context.percent ?? 0) >= 90 ? t.error : (activeChat.context.percent ?? 0) >= 75 ? t.warning : t.text} />}
                  <Text style={[s.changesPillText, (activeChat.context.percent ?? 0) >= 90 && { color: t.error }, (activeChat.context.percent ?? 0) >= 75 && (activeChat.context.percent ?? 0) < 90 && { color: t.warning }]}>
                    {activeChat.context.percent != null ? `${activeChat.context.percent}%` : 'Compact'}
                  </Text>
                </Pressable>
              )}
              {!isTerminalThread && changedFiles.length > 0 && !preview && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${changedFiles.length} changed ${changedFiles.length === 1 ? 'file' : 'files'}`}
                  onPress={() => setChangesSheet({ open: true, focusPath: changedFiles[0]?.path })}
                  style={({ pressed }) => [s.changesPill, pressed && { opacity: 0.72 }]}
                >
                  <Ionicons name="git-compare-outline" size={15} color={t.text} />
                  <Text style={s.changesPillText}>{changedFiles.length}</Text>
                </Pressable>
              )}
              {isTerminalThread && desktop && terminalCanSwitchToChat && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Switch to Chat view"
                  disabled={switchingTerminal}
                  onPress={() => void runTerminalAction('chat')}
                  style={({ pressed }) => [s.changesPill, pressed && { opacity: 0.72 }, switchingTerminal && { opacity: 0.5 }]}
                >
                  <Ionicons name="chatbubble-ellipses-outline" size={14} color={t.text} />
                  <Text style={s.changesPillText}>Chat</Text>
                </Pressable>
              )}
              {isTerminalThread && desktop && (
                <Pressable
                  style={s.iconAction}
                  accessibilityRole="button"
                  accessibilityLabel="Restart terminal"
                  disabled={switchingTerminal}
                  onPress={() => void runTerminalAction('relaunch')}
                >
                  {switchingTerminal ? <ActivityIndicator size="small" color={t.text} /> : <Ionicons name="refresh-outline" size={20} color={t.text} />}
                </Pressable>
              )}
              {canOpenInTerminal && (
                <Pressable
                  style={s.iconAction}
                  accessibilityRole="button"
                  accessibilityLabel="Open in terminal"
                  disabled={switchingTerminal || activeChat?.busy}
                  onPress={() => void runTerminalAction('open', { createWorktreeFirst: Boolean(newWorktree && newThread) })}
                >
                  {switchingTerminal ? <ActivityIndicator size="small" color={t.text} /> : <Ionicons name="terminal-outline" size={20} color={activeChat?.busy ? t.textMuted : t.text} />}
                </Pressable>
              )}
              {canMerge && <Pressable style={s.iconAction} accessibilityRole="button" accessibilityLabel={`Merge into ${openPlace?.target}`}
                disabled={merging || activeChat?.busy} onPress={mergeOpenChat}>
                {merging ? <ActivityIndicator size="small" color={t.text} />
                  : <Ionicons name="git-merge-outline" size={20} color={activeChat?.busy ? t.textMuted : t.text} />}
              </Pressable>}
              {browserButton}
              {desktop && threadProject && <Pressable accessibilityLabel="Browse files" style={s.iconAction} onPress={()=>setFiles(threadProject)}>
                <Ionicons name="folder-open-outline" size={21} color={t.text}/>
              </Pressable>}
              {canDeleteChat && !preview && <Pressable style={s.iconAction} accessibilityRole="button"
                accessibilityLabel={openChat.bot ? 'Delete current conversation' : 'Delete chat'}
                disabled={state !== 'online' || (!isTerminalThread && activeChat?.busy) || startingBotChat || deletingChat}
                onPress={() => confirmDeleteChat()}>
                <Ionicons name="trash-outline" size={20} color={t.error} />
              </Pressable>}
            </View>
          </View>
          {!!(deleteError || terminalError) && <Text accessibilityRole="alert" style={[s.previewBar, { color: t.error }]}>{deleteError || terminalError}</Text>}
          {openChat.bot && <View style={s.botChatActions}>
            {hasArchivedBotChats && (
              <Pressable accessibilityRole="button" accessibilityLabel={showArchivedBotChats ? 'Hide archived chats' : 'Show archived chats'}
                onPress={() => setShowArchivedBotChats((value) => !value)}
                style={({ pressed }) => [s.botToolbarBtn, showArchivedBotChats && { backgroundColor: t.active }, pressed && { opacity: 0.72 }]}>
                <Ionicons name="time-outline" size={15} color={t.textSecondary} />
                <Text style={[s.botToolbarText, { color: t.textSecondary }]}>{showArchivedBotChats ? 'Hide archived' : 'Archived'}</Text>
              </Pressable>
            )}
            {!!botChatError && <Text style={[s.muted, { color: t.error, width: '100%' }]} accessibilityRole="alert">{botChatError}</Text>}
            {desktop && <Pressable accessibilityRole="button" accessibilityLabel="Bot files"
              onPress={() => openFiles({ project: { id: openChat.id, name: openChat.title }, bot: true })}
              style={({ pressed }) => [s.botToolbarBtn, pressed && { backgroundColor: t.raised }]}>
              <Ionicons name="folder-open-outline" size={15} color={t.textSecondary} />
              <Text style={[s.botToolbarText, { color: t.textSecondary }]}>Files</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel="New chat"
              disabled={!activeChat || activeChat.busy || startingBotChat || deletingChat || (!preview && state !== 'online')}
              onPress={() => void startBotChat()}
              style={({ pressed }) => [
                s.botToolbarBtn,
                s.botNewChatBtn,
                (!activeChat || activeChat.busy || startingBotChat) && { opacity: 0.45 },
                pressed && { backgroundColor: t.raised },
              ]}>
              {startingBotChat
                ? <ActivityIndicator size="small" color={t.text} />
                : <Ionicons name="add" size={16} color={t.text} />}
              <Text style={s.botToolbarText}>New chat</Text>
            </Pressable>
          </View>}
        </View>
        {!isTerminalThread && <View style={[s.composerDock, showQuestion && { maxHeight: answering ? '100%' : '70%', gap: 8 }, { paddingHorizontal: detailWidth > 780 ? 16 : 8 }]}>
          {showQuestion && ask ? (
            <QuestionCard key={openChat.id + ask.key} ask={ask} onEditing={setAnswerFocused} theme={t} compact={answering || shortLandscape}
              canAttach={Boolean(desktop) && (ask.requestId === undefined ? !openChat.bot || Boolean(activeChat?.botAttachments) : Boolean(ask.attachments))}
              submit={async (answers,text,attached) => {
              const files = attached && { photo: attached.photo, upload: attached.file && await uploadFile(attached.file) };
              if (ask.requestId !== undefined) {
                await chatCall('chats.answer', {key:ask.key, requestId:ask.requestId, answers, ...files, attachTo:attached?.index});
              } else {
                await chatCall(openChat.bot ? 'bots.chat.send' : 'chats.send', {text, ...files});
              }
              jumpToLatest();
              setChatRefresh(value => value + 1);
            }}/>
          ) : null}
          {!preview && !showQuestion && todos.length > 0 && <TodoDock key={'todos' + openChat.id} todos={todos} busy={openChatBusy} short={shortLandscape || chatKeyboardOpen} theme={t} />}
          {!preview && !showQuestion && !openChat.bot && desktop && activeChat?.context && (
            <ContextBanner
              context={activeChat.context}
              busy={openChatBusy}
              theme={t}
              onInspect={() => setContextOpen(true)}
              onCompact={() => {
                void chatCall<{ chat?: ChatState }>('chats.compact', { action: 'start' })
                  .then((res) => { if (res?.chat) setChatDetails({ id: openChat.id, value: res.chat }); setChatRefresh((v) => v + 1); })
                  .catch((e) => Alert.alert('Could not compact context', e instanceof Error ? e.message : 'The desktop did not respond.'));
              }}
              onCancelCompact={() => {
                void chatCall<{ chat?: ChatState }>('chats.compact', { action: 'cancel' })
                  .then((res) => { if (res?.chat) setChatDetails({ id: openChat.id, value: res.chat }); setChatRefresh((v) => v + 1); })
                  .catch(() => {});
              }}
            />
          )}
          {serverNote && <Text accessibilityLiveRegion="polite" style={[s.muted, { textAlign: 'center', paddingHorizontal: 16, paddingBottom: 6 }]}>{serverNote}</Text>}
          {newThread && !shortLandscape && <Text accessibilityRole="header" style={[s.newThreadHeading, detailWidth < 360 && { fontSize: 24 }]}>
            {threadProject ? `What should we build in ${threadProject.name}?` : 'What should we work on?'}
          </Text>}
          <View style={answering && answerFocused && threadHeight < 260 ? { display: 'none' } : undefined}>
          {snow && newThread && !shortLandscape && !chatKeyboardOpen && <SettledSnow theme={t} style={s.composerSnow} />}
          <ChatComposer visualDraft={visualDraft} catalogVersion={catalogVersion} key={openChat.id} keyboardOpen={chatKeyboardOpen} short={shortLandscape || answering} paneWidth={detailWidth}
            footer={openChat.bot || !canFileChats || !threadProject ? null
              : !openPlace ? (newThread ? expectsPlace.bar : expectsPlace.row && !shortLandscape) ? <View style={{ height: newThread ? 30 : 24 }} /> : null
              : !openPlace.project ? null
              : newThread && openPlace.options?.length ? <WorkspaceBar place={openPlace} theme={t} newWorktree={newWorktree} disabled={creatingWorktree}
                baseRef={newWorktree ? worktreeDraft.baseRef : undefined}
                onNewWorktree={(value, baseRef) => setWorktreeDraft(value ? { id: openChat.id, baseRef } : null)}
                onChoose={async (id) => {
                  if (!preview) { setPlace(openChat.id, await chatCall<ChatPlace>('chats.workspace', { path: id })); return; }
                  const options = openPlace.options?.map((option) => ({ ...option, selected: option.id === id }));
                  const chosen = options?.find((option) => option.selected);
                  setPlace(openChat.id, { ...openPlace, options, worktree: chosen?.main ? null : chosen?.label, branch: chosen?.label });
                }} />
              : openPlace.show && threadData.length > 0 && !shortLandscape && !answering ? <WorkspaceRow place={openPlace} theme={t} /> : null}
            menu={desktop && !openChat.bot ? async () => (await chatCall<{ rows: MenuRow[] }>('chats.menu')).rows : undefined}
            queue={preview ? undefined : chatQueue}
            removeQueued={preview ? undefined : async (queueId) => {
              const res = await chatCall<{ queue?: QueuedItem[] }>(openChat.bot ? 'bots.chat.queue.remove' : 'chats.queue.remove', { queueId });
              if (Array.isArray(res.queue)) setChatQueue(res.queue);
              setChatRefresh((value) => value + 1);
            }}
            chat={activeChat && (startingBotChat || deletingChat) ? { ...activeChat, busy: true } : activeChat}
            fixedProvider={openChat.bot || viaServerChat} connected={preview || (state === 'online' && (source !== 'server' || viaServerChat))} theme={t}
            agents={async () => preview ? SAMPLE_AGENTS : (await chatCall<{ agents: ChatAgent[] }>('chats.agents')).agents}
            terminalAgents={preview || openChat.bot || !desktop ? undefined : async () => (await chatCall<{ terminalAgents?: TerminalAgent[] }>('chats.agents')).terminalAgents ?? []}
            openTerminal={preview || openChat.bot || !desktop ? undefined : async (command, model) => {
              await runTerminalAction('open', { command, model, createWorktreeFirst: Boolean(newWorktree && newThread) });
            }}
            models={async (agent) => preview
              ? (agent === 'claude' ? [{ id: 'sonnet', label: 'Sonnet', efforts: SAMPLE_EFFORTS }, { id: 'opus', label: 'Opus', efforts: SAMPLE_EFFORTS }] : [{ id: 'codex', label: 'Codex' }, { id: 'codex-mini', label: 'Codex Mini' }])
              : (await chatCall<{ models: ChatModel[] }>('chats.models', { agent })).models}
            addCustomModel={preview || openChat.bot || !desktop ? undefined : async (agent, slug) => {
              const res = await chatCall<{ models: ChatModel[] }>('chats.models.add', { agent, model: slug });
              return res.models;
            }}
            removeCustomModel={preview || openChat.bot || !desktop ? undefined : async (agent, slug) => {
              const res = await chatCall<{ models: ChatModel[] }>('chats.models.remove', { agent, model: slug });
              return res.models;
            }}
            configure={async (agent, model, effort) => {
              if (preview) {
                const entry = SAMPLE_AGENTS.find(({ id }) => id === agent)!;
                if (activeChat && activeChat.provider !== agent && threadData.length) setSampleMessages((items) => [...items, {
                  id: `switch-${Date.now()}`, kind: 'divider', text: `Switched from ${activeChat.author} to ${entry.name}`, handover: {
                    from: { name: activeChat.author, brand: activeChat.brand ?? undefined, model: activeChat.model ?? undefined },
                    to: { name: entry.name, brand: entry.brand ?? undefined, model: model ?? undefined }, sameAgent: false, carriesContext: true,
                  },
                }]);
                setChatDetails({ id: openChat.id, value: { provider: agent, author: entry.name, brand: entry.brand, model: model === undefined ? activeChat?.model ?? null : model, effort: effort ?? activeChat?.effort, busy: false, writable: true } });
              } else {
                const value = await chatCall<ChatState>('chats.configure', { agent, model, effort });
                setChatDetails({ id: openChat.id, value });
                setChatRefresh((value) => value + 1);
              }
            }}
            stop={async () => {
              if (preview) return;
              const stopped = await chatCall<{ note?: string } | undefined>(openChat.bot ? 'bots.chat.stop' : 'chats.stop');
              setQueuedNote(stopped?.note ? { id: openChat.id, note: stopped.note } : null);
              setChatRefresh((value) => value + 1);
            }}
            send={async (text, photo, file, shouldQueue) => {
              const rawDisplay = file ? text+'\n\nAttached file: '+file.name : text;
              const display = isSecretCommand(text) ? maskSecretDraft(rawDisplay) : rawDisplay;
              const images = photo ? ['data:image/jpeg;base64,'+photo] : undefined;
              const isLocalSlashOp = /^\/(?:compact|summarize|rewind|undo)(?:\s|$)/i.test(text.trim());
              if (preview) {
                const id = Date.now().toString();
                if (newWorktree && openPlace) {
                  setPlace(openChat.id, { ...openPlace, worktree: 'new-thread', branch: 'new-thread', unmerged: false });
                  setWorktreeDraft(null);
                }
                setSampleMessages((items) => [...items, { id, kind: 'user', text:display, images, at: Date.now() }, {
                  id: `${id}-reply`, kind: 'assistant', at: Date.now(), author: openChat.bot ? openChat.title : activeChat?.author, text: 'This is a sample reply. Pair with Spacron to send messages to your desktop agent.',
                }]);
              } else {
                const targetId = openChat.id;
                if (newWorktree && newThread) {
                  setCreatingWorktree(true);
                  try {
                    const value = await chatCall<ChatPlace & { warning?: string }>('chats.workspace', { create: true, baseRef: worktreeDraft?.baseRef });
                    setPlace(targetId, value);
                    if (value.warning) Alert.alert('Worktree created', value.warning);
                    setWorktreeDraft(null);
                  } finally { setCreatingWorktree(false); }
                }
                const queueing = Boolean(shouldQueue || activeChat?.busy) && !isLocalSlashOp;
                const pending: ChatMessage | null = queueing || isLocalSlashOp ? null : { id: `pending-${Date.now()}`, kind: 'user', text:display, images, at: Date.now() };
                jumpToLatest();
                if (pending) {
                  pendingSendsRef.current.set(targetId, [...(pendingSendsRef.current.get(targetId) ?? []), pending]);
                  setMessages((items) => [...items, pending]);
                  setSendingNow(true);
                }
                try {
                  if ((file || photo) && !desktop) throw new Error('Connect to your desktop to send attachments.');
                  const upload = file && await uploadFile(file);
                  if ((file || photo) && client.current?.source !== 'desktop') throw new Error('Desktop disconnected. Try again.');
                  const value = await chatCall<ChatState & { queued?: boolean; note?: string; queue?: QueuedItem[]; compacted?: string; rewound?: boolean; filesRestored?: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } }>(openChat.bot ? 'bots.chat.send' : 'chats.send', { text, photo, queue: queueing || undefined, upload });
                  if (Array.isArray(value.queue)) setChatQueue(value.queue);
                  setQueuedNote(value.queued && value.note ? { id: targetId, note: value.note } : null);
                  if (value.filesRestored) {
                    const { restoredFiles, removedFiles } = value.filesRestored;
                    Alert.alert('Checkpoint restored', `Restored ${restoredFiles.length} file${restoredFiles.length === 1 ? '' : 's'} and removed ${removedFiles.length} added file${removedFiles.length === 1 ? '' : 's'}.`);
                  }
                  if (value.queued && pending) {
                    const nextPending = (pendingSendsRef.current.get(targetId) ?? []).filter((item) => item.id !== pending.id);
                    if (nextPending.length) pendingSendsRef.current.set(targetId, nextPending);
                    else pendingSendsRef.current.delete(targetId);
                    setMessages((items) => items.filter((item) => item.id !== pending.id));
                  } else if (!value.queued && !viaServerChat) {
                    setChatDetails({ id: targetId, value });
                  }
                  setChatRefresh((value) => value + 1);
                } catch (error) {
                  if (pending) {
                    const nextPending = (pendingSendsRef.current.get(targetId) ?? []).filter((item) => item.id !== pending.id);
                    if (nextPending.length) pendingSendsRef.current.set(targetId, nextPending);
                    else pendingSendsRef.current.delete(targetId);
                    setMessages((items) => items.filter((item) => item.id !== pending.id));
                  }
                  throw error;
                } finally {
                  if (pending) setSendingNow(false);
                }
              }
            }} />
          </View>
        </View>}
        {newThread && !chatKeyboardOpen && !shortLandscape && <View style={s.threadSurface} />}
      </View>
      {viewer}
      {linkSheet}
      {browserViewer}
      {subagentsOpen && <SubagentsSheet
        subagents={activeChat?.subagents ?? []}
        loadDetail={desktop && !openChat.bot ? (subagentId) => chatCall<SubagentDetail>('chats.subagent.detail', { subagentId }) : undefined}
        onCancel={desktop && !openChat.bot ? async (subagentId) => {
          await chatCall('chats.subagent.cancel', { subagentId });
          setChatRefresh((v) => v + 1);
        } : undefined}
        onReply={desktop && !openChat.bot ? async (subagentId, answer) => {
          await chatCall('chats.subagent.reply', { subagentId, answer });
          setChatRefresh((v) => v + 1);
        } : undefined}
        theme={t}
        onClose={() => setSubagentsOpen(false)}
      />}
      {contextOpen && activeChat?.context && <ContextSheet
        context={activeChat.context}
        busy={openChatBusy}
        agentLabel={activeChat.author}
        modelLabel={activeChat.model}
        theme={t}
        onClose={() => setContextOpen(false)}
        onCompact={async () => {
          const res = await chatCall<{ chat?: ChatState }>('chats.compact', { action: 'start' });
          if (res?.chat) setChatDetails({ id: openChat.id, value: res.chat });
          setChatRefresh((v) => v + 1);
        }}
        onCancelCompact={async () => {
          const res = await chatCall<{ chat?: ChatState }>('chats.compact', { action: 'cancel' });
          if (res?.chat) setChatDetails({ id: openChat.id, value: res.chat });
          setChatRefresh((v) => v + 1);
        }}
      />}
      {taskTerminal && client.current && <TerminalRoom key={taskTerminal.id} catalogVersion={catalogVersion} client={client.current} online={state === 'online'}
        projects={projects} initialProject={openChat.projectId ?? null} initialSession={taskTerminal} theme={t} onClose={() => setTaskTerminal(null)} />}
      <ChangedFilesModal
        visible={changesSheet.open}
        files={changedFiles}
        initialPath={changesSheet.focusPath}
        theme={t}
        onClose={() => setChangesSheet({ open: false })}
        onOpenFile={desktop && threadProject ? (file) => {
          setChangesSheet({ open: false });
          const rel = fileLink(file.fullPath || file.path, threadProject.path) ?? file.path;
          openFiles({ project: threadProject, initial: rel });
        } : undefined}
      />
      {editing && <EditMessageSheet key={editing.id} theme={t} text={visibleUserMessage(editing.text)} images={editing.images?.length ?? 0}
        hasCheckpoint={Boolean(editing.hasCheckpoint)}
        onClose={() => setEditing(null)}
        rewindOnly={async (restoreFiles) => {
          try {
            const res = await chatCall<{ chat?: ChatState; filesRestored?: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } }>('chats.rewind', { messageId: editing.id, restoreFiles });
            if (res?.chat) setChatDetails({ id: openChat.id, value: res.chat });
            setMessages((items) => {
              const cut = items.findIndex((row) => row.id === editing.id);
              return cut < 0 ? items : items.slice(0, cut);
            });
            if (res?.filesRestored) {
              const { restoredFiles, removedFiles } = res.filesRestored;
              Alert.alert('Checkpoint restored', `Restored ${restoredFiles.length} file${restoredFiles.length === 1 ? '' : 's'} and removed ${removedFiles.length} added file${removedFiles.length === 1 ? '' : 's'}.`);
            }
            jumpToLatest();
          } finally { setChatRefresh((value) => value + 1); }
        }}
        send={async (edited, restoreFiles) => {
          const text = restoreAttachedFile(editing.text, edited);
          try {
            const value = await chatCall<ChatState & { filesRestored?: { restoredFiles: string[]; removedFiles: string[]; skippedIgnored: string[] } }>('chats.revise', { messageId: editing.id, text, restoreFiles: restoreFiles || undefined });
            setChatDetails({ id: openChat.id, value });
            if (value.filesRestored) {
              const { restoredFiles, removedFiles } = value.filesRestored;
              Alert.alert('Checkpoint restored', `Restored ${restoredFiles.length} file${restoredFiles.length === 1 ? '' : 's'} and removed ${removedFiles.length} added file${removedFiles.length === 1 ? '' : 's'}.`);
            }
            // Shown at once; the refresh brings the desktop's own copy.
            setMessages((items) => {
              const cut = items.findIndex((row) => row.id === editing.id);
              return cut < 0 ? items : [...items.slice(0, cut), { id: `pending-${Date.now()}`, kind: 'user', text, images: editing.images, at: Date.now() }];
            });
            jumpToLatest();
          } finally { setChatRefresh((value) => value + 1); }
        }} />}
      <ImageLightbox uri={previewImage?.uri} label={previewImage?.label} onClose={() => setPreviewImage(null)} />
    </KeyboardAvoidingView>
  ) : null;

  useEffect(() => {
    setArenaLayoutPref(null);
  }, [splitLayout]);

  const activeArenaRun = (preview ? sampleArena : arenaRuns).find((r) => r.id === openArenaRunId) ?? null;
  const arenaLayoutMode: 'single' | 'grid' = activeArenaRun && activeArenaRun.competitors.length > 1
    ? (arenaLayoutPref ?? (splitLayout ? 'grid' : 'single'))
    : 'single';
  const arenaFullWidthGrid = Boolean(splitLayout && activeArenaRun && arenaLayoutMode === 'grid');

  return (
    <DesktopIconContext.Provider value={icons}>
    <SafeAreaView style={[s.root, splitLayout && s.rootSplit]} edges={['top', 'left', 'right']}>
      <View style={[
        splitLayout ? [s.sidebarPane, { width: sidebarWidth }] : s.fullPane,
        arenaFullWidthGrid && { display: 'none' },
      ]}>
      <View style={[s.header, shortLandscape && s.headerCompact, { paddingHorizontal: hPad }]}>
        <View style={s.rowCopy}>
          <Text numberOfLines={1} style={[s.h1, compact && { fontSize: 25 }]}>{view === 'automations' ? 'Automations' : activeTab.title ?? activeTab.label}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Theme: ${themePreference}. Tap to change`}
          style={({ pressed }) => [s.headerIconBtn, compact && s.iconActionCompact, pressed && { opacity: 0.7 }]}
          onPress={() => onThemeChange(themePreference === 'system' ? 'light' : themePreference === 'light' ? 'dark' : 'system')}>
          <Ionicons name={themePreference === 'dark' ? 'moon-outline' : themePreference === 'light' ? 'sunny-outline' : 'contrast-outline'} size={18} color={t.text} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`${preview ? 'Preview' : connectionLabel}. Open connection settings`}
          onPress={() => setTab('settings')} style={({ pressed }) => [s.badge, s.connectionBadge, compact && { minHeight: 34, paddingHorizontal: 8 }, pressed && { opacity: 0.75 }]}>
          <View style={[s.dot, { backgroundColor: pairing ? dot : t.textMuted }]} />
          <Text numberOfLines={1} style={[s.badgeText, s.statusText, { color: t.text }]}>{preview ? 'Preview' : connectionLabel}</Text>
        </Pressable>
      </View>

      {preview && (
        <View style={[s.card, s.line, s.previewBar, { marginHorizontal: hPad }]}>
          <View style={s.rowCopy}>
            <Text style={s.title}>Sample workspace</Text>
            <Text style={s.muted}>Simulated activity</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={() => { setPreviewStep(null); setOpenChat(null); }} hitSlop={8}>
            <Text style={s.title}>Exit</Text>
          </Pressable>
        </View>
      )}
      <View style={s.stage}>
      {view === 'tasks' && !preview && section !== 'tasks' ? (
        <TaskTools
          theme={t}
          project={selectedProject}
          section={section}
          client={desktop}
          topInset={tasksTopPad}
          bottom={contentBottomPad}
          hPad={hPad}
          onSendToAgent={setAgentDraft}
        />
      ) : tab === 'settings' ? (
        <ScrollView style={s.body} contentContainerStyle={[s.pad, { paddingHorizontal: hPad, paddingBottom: contentBottomPad }]}>
          <Text style={s.section}>APPEARANCE</Text>
          <View style={s.card}>
            {THEMES.map((option, index) => (
              <Pressable key={option.value} accessibilityRole="radio"
                accessibilityState={{ checked: themePreference === option.value }}
                onPress={() => onThemeChange(option.value)} style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}>{index > 0 && <Sep s={s} />}
                <Ionicons name={option.icon} size={19} color={t.textSecondary} />
                <Text style={[s.title, s.rowCopy]}>{option.label}</Text>
                {themePreference === option.value && <Ionicons name="checkmark" size={19} color={t.text} />}
              </Pressable>
            ))}
          </View>
          {isSnowSeason() && (
            <View style={[s.card, { marginTop: 12 }]}>
              <View style={s.line}>
                <Ionicons name="snow-outline" size={19} color={t.textSecondary} />
                <View style={s.rowCopy}>
                  <Text style={s.title}>Holiday snow</Text>
                  <Text style={s.muted}>Falls on your chat list and new chats until January 2.</Text>
                </View>
                <Switch accessibilityLabel="Holiday snow" value={snowEnabled} onValueChange={onSnowChange}
                  trackColor={{ true: t.success, false: t.raised }} />
              </View>
            </View>
          )}
          <Text style={[s.section, s.nextSection]}>NOTIFICATIONS</Text>
          <View style={s.card}>
            <View style={s.line}>
              <Ionicons name="notifications-outline" size={19} color={t.textSecondary} />
              <View style={s.rowCopy}>
                <Text style={s.title}>Push notifications</Text>
                <Text style={s.muted}>{pushDetail}</Text>
              </View>
              <Switch accessibilityLabel="Push notifications" disabled={notificationsEnabled === null}
                value={notificationsEnabled === true} onValueChange={toggleNotifications}
                trackColor={{ true: t.success, false: t.raised }} />
            </View>
            {KINDS.map((kind) => (
              <View key={kind.key} style={s.line}><Sep s={s} />
                <View style={s.rowCopy}><Text style={s.title}>{kind.title}</Text><Text style={s.muted}>{kind.detail}</Text></View>
                <Switch accessibilityLabel={kind.title} value={!!alerts?.[kind.key]}
                  disabled={!notificationsEnabled || state !== 'online' || !alerts || alertSaving}
                  onValueChange={(value) => void setKind(kind.key, value)}
                  trackColor={{ true: t.success, false: t.raised }} />
              </View>
            ))}
            {pairing && state === 'online' && source === 'desktop' && (pushState === 'error' || (notificationsEnabled && (pushState === 'denied' || pushState === 'unavailable'))) && (
              <Pressable accessibilityRole="button" onPress={notificationsEnabled ? enablePushPermission : () => setPushRefresh((value) => value + 1)}
                style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}><Sep s={s} />
                <Text style={s.title}>{notificationsEnabled ? (pushState === 'denied' ? 'Allow notifications' : 'Retry notification setup') : 'Retry pause'}</Text>
              </Pressable>
            )}
            {notificationsEnabled && (pushState === 'ready' || pushState === 'direct') && (
              <Pressable accessibilityRole="button"
                onPress={() => void showLocalNotification('Spacron notifications work', 'You will be alerted here when an agent finishes, needs input, or fails.')}
                style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}><Sep s={s} />
                <Text style={[s.title, s.rowCopy]}>Send test notification</Text>
                <Ionicons name="notifications-outline" size={18} color={t.textSecondary} />
              </Pressable>
            )}
            <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings().catch(() => {})} style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}><Sep s={s} />
              <Text style={[s.title, s.rowCopy]}>Phone app settings</Text>
              <Ionicons name="open-outline" size={17} color={t.textSecondary} />
            </Pressable>
          </View>
          {alertError && <Text style={[s.muted, s.sectionDetail]} accessibilityRole="alert">Could not save that alert setting. Try again.</Text>}
          {settingsError && <Text style={[s.muted, s.sectionDetail]} accessibilityRole="alert">{settingsError}</Text>}
          {pairing && state === 'online' && source === 'desktop' && desktopPrefs && (
            <>
              <Text style={[s.section, s.nextSection]}>DESKTOP AGENTS</Text>
              <View style={s.card}>
                <View style={s.line}>
                  <Ionicons name="layers-outline" size={19} color={t.textSecondary} />
                  <View style={s.rowCopy}>
                    <Text style={s.title}>Auto-compact context</Text>
                    <Text style={s.muted}>Compact long chats in the background at 80% context.</Text>
                  </View>
                  <Switch
                    accessibilityLabel="Auto-compact context in background"
                    disabled={desktopPrefsSaving}
                    value={desktopPrefs.backgroundAutoCompact}
                    onValueChange={(value) => void setDesktopPref({ backgroundAutoCompact: value })}
                    trackColor={{ true: t.success, false: t.raised }}
                  />
                </View>
                <View style={s.line}><Sep s={s} />
                  <Ionicons name="cloud-download-outline" size={19} color={t.textSecondary} />
                  <View style={s.rowCopy}>
                    <Text style={s.title}>Auto-update CLIs when idle</Text>
                    <Text style={s.muted}>
                      {desktopPrefs.updatingClis > 0
                        ? `Updating ${desktopPrefs.updatingClis} CLI${desktopPrefs.updatingClis === 1 ? '' : 's'} now…`
                        : desktopPrefs.pendingCliUpdates > 0
                          ? `${desktopPrefs.pendingCliUpdates} CLI update${desktopPrefs.pendingCliUpdates === 1 ? '' : 's'} waiting for idle.`
                          : 'Install agent CLI updates automatically when no sessions are busy.'}
                    </Text>
                  </View>
                  <Switch
                    accessibilityLabel="Auto-update agent CLIs when idle"
                    disabled={desktopPrefsSaving}
                    value={desktopPrefs.agentAutoUpdateOnIdle}
                    onValueChange={(value) => void setDesktopPref({ agentAutoUpdateOnIdle: value })}
                    trackColor={{ true: t.success, false: t.raised }}
                  />
                </View>
              </View>
            </>
          )}
          <Text style={[s.section, s.nextSection]}>CONNECTION</Text>
          {pairing ? <>
            <View style={s.card}>
              <View style={s.line}><Text style={[s.title, { flex: 1 }]}>Paired as</Text><Text numberOfLines={1} style={s.connectionValue}>{pairing.name}</Text></View>
              <View style={s.line}><Sep s={s} /><Text style={[s.title, { flex: 1 }]}>Status</Text><Text style={s.muted}>{state === 'online' && source === 'server' ? serverStatusLabel(serverAccess?.control) : state}</Text></View>
              <View style={s.line}><Sep s={s} /><Text style={[s.title, { flex: 1 }]}>Address</Text><Text numberOfLines={1} style={s.connectionValue}>{pairing.hosts[0]}:{pairing.port}</Text></View>
              <View style={s.line}><Sep s={s} /><Text style={[s.title, { flex: 1 }]}>Certificate</Text><Text style={s.muted}>{pairing.fingerprint.slice(0, 11)}…</Text></View>
            </View>
            <View style={{ height: 16 }} />
            <Button title="Unpair this phone" kind="danger" onPress={onUnpair} />
          </> : pairing === null ? (
            <>
              <Text style={[s.muted, s.sectionDetail]}>Use the same Wi-Fi or Tailscale network as your computer. On the desktop, go to Settings → Phone, turn on Allow phones to connect, and show a pairing code.</Text>
              <Button title="Connect a computer" onPress={onConnect} />
              {!preview && <Button kind="secondary" title="Try without a computer" onPress={() => { setPreviewStep('ready'); setTab('chats'); }} />}
              <Text style={[s.muted, s.sectionDetail]}>Pairing uses the QR code and requires no account.</Text>
            </>
          ) : <Text style={s.muted}>Loading connection…</Text>}
          {(pairing || preview) && <>
            <Text style={[s.section, s.nextSection]}>PROJECTS</Text>
            <Text style={[s.muted, s.sectionDetail]}>{preview ? 'Try changing the example project icon.' : 'Choose which project to show in Chats, Agents and Tasks.'}</Text>
            <View style={s.card}>
              {(preview ? displayedProjects : [{ id: null, name: 'All projects', icon: undefined }, ...displayedProjects]).map((project, index) => (
                <View key={project.id ?? ''} style={s.line}>{index > 0 && <Sep s={s} />}
                  <Pressable style={({ pressed }) => [s.rowCopy, s.projectChoice, pressed && { opacity: 0.7 }]} disabled={preview}
                    onPress={() => chooseFilter(project.id)} accessibilityRole={preview ? undefined : 'radio'}
                    accessibilityState={preview ? undefined : { checked: project.id === projectId }}>
                    <IconMark kind="project" id={project.id ?? undefined} icon={project.icon} load={loadIcon} color={t.textSecondary} />
                    <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{project.name}</Text>
                    {!preview && project.id === projectId && <Ionicons name="checkmark" size={19} color={t.text} />}
                  </Pressable>
                  {project.id && <Pressable accessibilityRole="button" accessibilityLabel={`Change icon for ${project.name}`}
                    disabled={!preview && state !== 'online'} style={({ pressed }) => [s.iconAction, pressed && { opacity: 0.6 }]}
                    onPress={() => { if (project.id) setIconTarget({ kind: 'project', id: project.id, name: project.name, icon: project.icon }); }}>
                    <Ionicons name="create-outline" size={19} color={t.textSecondary} />
                  </Pressable>}
                </View>
              ))}
            </View>
            {projectsUnavailable && <Text style={[s.muted, s.sectionDetail]}>Project switching requires an updated desktop app.</Text>}
          </>}
          <Text style={[s.section, s.nextSection]}>ABOUT</Text>
          <View style={s.card}>
            <View style={s.line}>
              <Text style={[s.title, { flex: 1 }]}>Spacron</Text>
              <Text style={s.muted}>{Constants.expoConfig?.version}</Text>
            </View>
            <View style={s.line}>
              <Sep s={s} />
              <Text style={[s.title, { flex: 1 }]}>Device layout</Text>
              <Text style={s.muted}>{deviceLabel} · {splitLayout ? 'Split view' : 'Vertical'}</Text>
            </View>
            {([['Privacy policy', PRIVACY_URL], ['Terms of use', TERMS_URL]] as const).map(([label, url]) => (
              <Pressable key={url} accessibilityRole="link" onPress={() => openLink(url)}
                style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}>
                <Sep s={s} />
                <Text style={[s.title, s.rowCopy]}>{label}</Text>
                <Ionicons name="open-outline" size={17} color={t.textSecondary} />
              </Pressable>
            ))}
          </View>
        </ScrollView>
      ) : view === 'usage' && displayedUsage.length > 0 ? (
        <ScrollView style={s.body} contentContainerStyle={[s.pad, { paddingHorizontal: hPad, paddingBottom: contentBottomPad }]}
          refreshControl={pairing ? <RefreshControl refreshing={usageLoading} onRefresh={() => load('usage', projectId)} /> : undefined}>
          {loadError && <Text style={[s.muted, s.previewTask]} accessibilityRole="alert">{loadError}</Text>}
          <UsageCards providers={displayedUsage} t={t} containerWidth={sidebarWidth} />
        </ScrollView>
      ) : view === 'chats' && chatScope === 'projects' ? (
        <ProjectsPage onFiles={desktop ? setFiles : undefined} theme={t} projects={displayedProjects} unavailable={projectsUnavailable && !preview}
          canAct={Boolean(preview || (pairing && state === 'online'))} canTerminal={!preview && Boolean(pairing)}
          removed={removed} revision={projectVersion} loadIcon={loadIcon} fetchChats={fetchProjectChats} onRefresh={preview ? undefined : refreshProjects}
          onReorder={preview ? undefined : reorderProject}
          activeChatId={splitLayout ? openChat?.id : undefined} sidebarMode={splitLayout}
          onOpenChat={(chat) => { setOpenArenaRunId(null); setOpenChat(chat as Row); }} onNewChat={(id) => void createChat(id)}
          onTerminal={(id) => { setTerminalProject(id); setTerminalsOpen(true); }} topInset={chatTopPad} bottomInset={contentBottomPad} />
      ) : view === 'chats' && chatScope === 'arena' ? (
        <ArenaList
          theme={t}
          runs={preview ? sampleArena : arenaRuns}
          loading={!preview && arenaLoading}
          error={preview ? null : arenaError}
          canCreate={Boolean(preview || (desktop && state === 'online'))}
          activeRunId={splitLayout ? openArenaRunId : undefined}
          splitLayout={splitLayout}
          hPad={hPad}
          topInset={chatTopPad}
          bottomInset={contentBottomPad}
          onRefresh={preview ? undefined : () => void refreshArena(true)}
          onNewRun={() => {
            if (!preview && arenaAgents.length === 0) void refreshArena(false);
            setArenaSetupOpen(true);
          }}
          onOpenRun={(run) => { setOpenChat(null); setOpenArenaRunId(run.id); }}
          onDeleteRun={(run) => void deleteArena(run)}
        />
      ) : view === 'chats' ? (
        <>
        {snowOnList && <FallingSnow theme={t} />}
        <ChatList theme={t} chats={shownChats} projects={displayedProjects} searching={Boolean(chatQuery.trim())}
          openId={splitLayout ? openChat?.id : undefined} loadIcon={loadIcon} onOpen={setOpenChat} onDetails={setDetailsFor}
          onRefresh={pairing ? () => load(view, projectId) : undefined} header={<View style={s.chatListInset}>{listHeader}</View>} empty={<View style={s.chatListInset}>{listEmpty}</View>}
          padding={{ paddingHorizontal: Math.max(6, hPad - 8), paddingTop: chatTopPad, paddingBottom: contentBottomPad }} />
        </>
      ) : (
        <FlatList key={`cols-${botCols}`} style={s.body} data={preview ? exampleRows[view] : pairing ? rows : []} keyboardShouldPersistTaps="handled" numColumns={botCols}
          columnWrapperStyle={grid ? s.gridRow : undefined} keyExtractor={(r) => r.id} refreshing={view === 'usage' && usageLoading}
          onRefresh={pairing ? () => load(view, projectId) : undefined}
          contentContainerStyle={[s.pad, { paddingHorizontal: hPad, paddingTop: tab === 'tasks' ? tasksTopPad : 16, paddingBottom: contentBottomPad }]}
          ListHeaderComponent={view === 'bots' && !preview && pairing ? (
            <View>
              <Pressable accessibilityRole="button" accessibilityLabel="Group chats" onPress={() => setGroupsOpen(true)} style={[s.card, s.hiddenBanner]}>
                <Ionicons name="people-outline" size={18} color={t.textSecondary} />
                <Text style={[s.title, s.rowCopy]}>Group chats</Text>
                <Ionicons name="chevron-forward" size={15} color={t.textSecondary} />
              </Pressable>
              {displayedHiddenBots.length > 0 && (
                <Pressable accessibilityRole="button" accessibilityLabel={`Hidden bots (${displayedHiddenBots.length})`}
                  onPress={() => setHiddenBotsOpen(true)} style={[s.card, s.hiddenBanner]}>
                  <Ionicons name="eye-off-outline" size={18} color={t.textSecondary} />
                  <Text style={[s.title, s.rowCopy]}>
                    {displayedHiddenBots.length === 1 ? '1 hidden bot' : `${displayedHiddenBots.length} hidden bots`}
                  </Text>
                  <Text style={s.muted}>Show</Text>
                  <Ionicons name="chevron-forward" size={15} color={t.textSecondary} />
                </Pressable>
              )}
            </View>
          ) : view === 'bots' && displayedHiddenBots.length > 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Hidden bots (${displayedHiddenBots.length})`}
              onPress={() => setHiddenBotsOpen(true)} style={[s.card, s.hiddenBanner]}>
              <Ionicons name="eye-off-outline" size={18} color={t.textSecondary} />
              <Text style={[s.title, s.rowCopy]}>
                {displayedHiddenBots.length === 1 ? '1 hidden bot' : `${displayedHiddenBots.length} hidden bots`}
              </Text>
              <Text style={s.muted}>Show</Text>
              <Ionicons name="chevron-forward" size={15} color={t.textSecondary} />
            </Pressable>
          ) : preview && view === 'tasks' ? listHeader : null}
          ListEmptyComponent={listEmpty}
          ItemSeparatorComponent={() => <View style={s.cardGap} />}
          renderItem={({ item }) => {
            const itemTone = item.tone ?? 'idle';
            const quietStatus = itemTone === 'idle';
            const badge = item.status ? (
              quietStatus ? (
                <View style={s.quietStatus}>
                  <View style={[s.dot, { backgroundColor: t.textMuted }]} />
                  <Text numberOfLines={1} style={s.quietStatusText}>{item.status.replace(/[_-]/g, ' ')}</Text>
                </View>
              ) : (
                <View style={[s.badge, s.statusTag, { backgroundColor: toneTint[itemTone] }]}>
                  <View style={[s.dot, { backgroundColor: toneColor[itemTone] }]} />
                  <Text numberOfLines={1} style={[s.badgeText, { color: toneColor[itemTone] }]}>{item.status.replace(/[_-]/g, ' ')}</Text>
                </View>
              )
            ) : null;
            const copy = (
              <View style={s.itemCopy}>
                <Text numberOfLines={2} style={s.itemTitle}>{item.title}</Text>
                <View style={s.metaLine}>
                  {item.sub ? <Text numberOfLines={1} style={[s.muted, { flexShrink: 1 }]}>{item.sub}</Text> : null}
                  {quietStatus && item.sub && badge ? <Text style={s.metaDot}>·</Text> : null}
                  {quietStatus ? badge : null}
                </View>
                {!quietStatus ? badge : null}
              </View>
            );
            const icon = <View style={s.tile}>{view === 'bots'
              ? <IconMark kind="bot" id={item.id} icon={item.avatar} load={loadIcon} size={30} color={t.text} />
              : item.brand ? <AgentMark brand={item.brand} name={item.author} size={20} color={t.text} fallback />
                : <TabIcon item={activeTab} active={false} size={19} color={t.textSecondary} />}</View>;
            const botCardWidth = `${100 / botCols}%` as const;
            const isSelectedRow = splitLayout && openChat?.id === item.id;
            return (
              <View style={[s.card, s.brandedCard, grid ? [s.gridCard, { maxWidth: botCardWidth }] : s.itemRow, isSelectedRow && { backgroundColor: t.active, borderColor: t.borderStrong }]}>
                {!item.bot && item.brand && <View pointerEvents="none" style={s.cardBrand}><AgentMark brand={item.brand} size={94} color={t.text} /></View>}
                {view === 'bots' ? <Pressable accessibilityRole="button" accessibilityLabel={`Chat with ${item.title}`}
                  style={({ pressed }) => [s.botOpen, grid && s.botOpenGrid, pressed && { opacity: 0.72 }]} onPress={() => setOpenChat(item)}>
                  {icon}{copy}{!grid && <Ionicons name="chevron-forward" size={15} color={t.textMuted} />}
                </Pressable> : <>{icon}{copy}</>}
                {view === 'bots' && (
                  <View style={grid ? s.gridBotActions : s.listBotActions}>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Hide ${item.title}`}
                      disabled={(!preview && state !== 'online') || hidingBotId !== null}
                      style={({ pressed }) => [s.botActionBtn, pressed && { backgroundColor: t.active }]}
                      onPress={() => void setBotHiddenState(item.id, true)}>
                      <Ionicons name="eye-off-outline" size={17} color={t.textSecondary} />
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.title}`}
                      disabled={!preview && state !== 'online'}
                      style={({ pressed }) => [s.botActionBtn, pressed && { backgroundColor: t.active }]}
                      onPress={() => editBot(item)}>
                      <Ionicons name="create-outline" size={17} color={t.textSecondary} />
                    </Pressable>
                  </View>
                )}
                {view === 'tasks' && !preview && desktop && (item.projectId || projectId) && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Send ${item.title} to agent`}
                    style={({ pressed }) => [s.botActionBtn, pressed && { backgroundColor: t.active }]}
                    onPress={() => {
                      const targetProjectId = item.projectId ?? projectId;
                      if (!targetProjectId) return;
                      setAgentDraft({
                        projectId: targetProjectId,
                        title: item.title,
                        subtitle: displayedProjects.find((p) => p.id === targetProjectId)?.name ?? 'Task',
                        prompt: item.sub ? `${item.title}\n\n${item.sub}` : item.title,
                      });
                    }}
                  >
                    <Ionicons name="sparkles-outline" size={17} color={t.textSecondary} />
                  </Pressable>
                )}
              </View>
            );
          }} />
      )}

      {tab === 'chats' && (
        <>
        <EdgeScrim edge="top" height={80} solid={16} dark={isDark} />
        <View pointerEvents="box-none" style={[s.chatHeader, { paddingHorizontal: hPad }]}>
        <View style={s.segment}>
          {browserButton}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={chatScope === 'arena' ? 'Back to chats' : 'Open Agent Arena'}
            accessibilityState={{ selected: chatScope === 'arena' }}
            onPress={() => {
              setProjectMenu(false);
              setChatScope((cur) => (cur === 'arena' ? 'chats' : 'arena'));
            }}
            style={[s.segmentAdd, chatScope === 'arena' && { backgroundColor: t.active }]}
          >
            <Ionicons name={chatScope === 'arena' ? 'trophy' : 'trophy-outline'} size={19} color={t.text} />
          </Pressable>
          {(preview || (pairing && state === 'online' && (chatScope !== 'arena' || source === 'desktop'))) && <Pressable accessibilityRole="button" accessibilityLabel={chatScope === 'arena' ? 'New Arena run' : 'New chat'}
            onPress={() => {
              if (chatScope === 'arena') {
                if (!preview && arenaAgents.length === 0) void refreshArena(false);
                setArenaSetupOpen(true);
              } else {
                void createChat();
              }
            }} style={s.segmentAdd}>
            <Ionicons name="add" size={21} color={t.text} />
          </Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel="Filter chats" accessibilityState={{ expanded: projectMenu }}
            onPress={() => setProjectMenu((open) => !open)} style={[s.segmentItem, s.projectPicker, compact && { paddingHorizontal: 4, gap: 4 }]}>
            {!compact && (chatScope === 'chats' && selectedProject
              ? <IconMark kind="project" id={selectedProject.id} icon={selectedProject.icon} load={loadIcon} size={16} color={t.textSecondary} />
              : <Ionicons name={chatScope === 'arena' ? 'trophy-outline' : chatScope === 'projects' ? 'folder-open-outline' : 'chatbubble-ellipses-outline'} size={16} color={t.textSecondary} />)}
            <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{chatScope === 'arena' ? 'Agent Arena' : chatScope === 'projects' ? 'Manage projects' : chatFilterLabel}</Text>
            <Ionicons name={projectMenu ? 'chevron-up' : 'chevron-down'} size={16} color={t.textSecondary} />
          </Pressable>
        </View>
        {projectMenu && (
          <View style={[s.card, s.projectMenu]}>
            <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {([
                { filter: null, name: 'All chats', icon: 'chatbubble-ellipses-outline' },
                { filter: NO_PROJECT, name: 'No project', icon: 'remove-circle-outline' },
              ] as const).map((entry) => {
                const selected = chatScope === 'chats' && chatFilter === entry.filter;
                return <Pressable key={entry.name} accessibilityRole="button" accessibilityState={{ selected }} style={s.menuRow}
                  onPress={() => { setChatScope('chats'); chooseFilter(entry.filter); setProjectMenu(false); }}>
                  <Ionicons name={entry.icon} size={19} color={t.textSecondary} />
                  <Text style={[s.title, s.rowCopy]}>{entry.name}</Text>
                  {selected && <Ionicons name="checkmark" size={20} color={t.text} />}
                </Pressable>;
              })}
              {displayedProjects.length > 0 && <Text style={[s.section, s.menuSection]}>PROJECTS</Text>}
              {displayedProjects.map((project) => {
                const selected = chatScope === 'chats' && chatFilter === project.id;
                return <Pressable key={project.id} accessibilityRole="button" accessibilityState={{ selected }} style={s.menuRow}
                  onPress={() => { setChatScope('chats'); chooseFilter(project.id); setProjectMenu(false); }}>
                  <IconMark kind="project" id={project.id} icon={project.icon} load={loadIcon} size={19} color={t.textSecondary} />
                  <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{project.name}</Text>
                  {selected && <Ionicons name="checkmark" size={20} color={t.text} />}
                </Pressable>;
              })}
            </ScrollView>
            <View style={s.menuFooter}>
              <Sep s={s} />
              {desktop && (
                <Pressable accessibilityRole="button" style={s.menuRow} onPress={() => void reopenArchivedChat()}>
                  <Ionicons name="arrow-undo-outline" size={19} color={t.textSecondary} />
                  <Text style={[s.title, s.rowCopy]}>Reopen last archived chat</Text>
                </Pressable>
              )}
              {([
                { scope: 'projects', name: 'Manage projects', icon: 'folder-open-outline' },
                { scope: 'arena', name: 'Agent Arena', icon: 'trophy-outline' },
              ] as const).map((entry) => (
                <Pressable key={entry.scope} accessibilityRole="button" accessibilityState={{ selected: chatScope === entry.scope }} style={s.menuRow}
                  onPress={() => { setChatScope(entry.scope); setProjectMenu(false); }}>
                  <Ionicons name={entry.icon} size={19} color={t.textSecondary} />
                  <Text style={[s.title, s.rowCopy]}>{entry.name}</Text>
                  {chatScope === entry.scope && <Ionicons name="checkmark" size={20} color={t.text} />}
                </Pressable>
              ))}
            </View>
          </View>
        )}
        {Boolean(createError) && <Text accessibilityRole="alert" style={[s.muted, s.createError]}>{createError}</Text>}
        </View>
        </>
      )}

      {tab === 'tasks' && (
        <TaskTopOverlay
          theme={t}
          projects={displayedProjects}
          project={selectedProject}
          choose={chooseFilter}
          files={setFiles}
          section={preview && section !== 'automations' ? 'tasks' : section}
          change={setSection}
          sample={preview}
          short={shortLandscape}
          canOpenFiles={Boolean(desktop)}
          hPad={hPad}
          compact={compact}
          onHeightChange={(h) => setTasksTopPad((prev) => (Math.abs(prev - h) > 2 ? h : prev))}
        />
      )}

      <SendToAgentModal
        theme={t}
        draft={agentDraft}
        client={desktop}
        onClose={() => setAgentDraft(null)}
        onSent={(chat) => {
          setOpenChat(chat);
          setChatRefresh((value) => value + 1);
        }}
      />

      {groupsOpen && client.current && <BotGroups theme={t} call={(method, params, timeout) => client.current!.call(method, params, timeout)} onClose={() => setGroupsOpen(false)} />}

      <Modal visible={hiddenBotsOpen} animationType="slide" onRequestClose={() => setHiddenBotsOpen(false)} supportedOrientations={['portrait', 'landscape']}>
        <SafeAreaView style={s.root}>
          <View style={[s.header, { paddingHorizontal: hPad }]}>
            <Pressable style={s.tile} accessibilityRole="button" accessibilityLabel="Close hidden bots" onPress={() => setHiddenBotsOpen(false)} hitSlop={6}>
              <Ionicons name="arrow-back" size={22} color={t.text} />
            </Pressable>
            <View style={s.rowCopy}>
              <Text style={s.threadTitle}>Hidden bots</Text>
              <Text style={s.muted}>Hidden bots stay synced with Spacron desktop.</Text>
            </View>
            {displayedHiddenBots.length > 1 && (
              <Button kind="secondary" title="Unhide all" onPress={() => void unhideAllHiddenBots()} />
            )}
          </View>
          <FlatList data={displayedHiddenBots} keyExtractor={(bot) => bot.id}
            contentContainerStyle={[s.pad, { paddingHorizontal: hPad }]}
            ItemSeparatorComponent={() => <View style={s.cardGap} />}
            ListEmptyComponent={<Text style={s.muted}>No hidden bots.</Text>}
            renderItem={({ item }) => (
              <View style={[s.card, s.itemRow]}>
                <View style={s.tile}><IconMark kind="bot" id={item.id} icon={item.avatar} load={loadIcon} size={30} color={t.text} /></View>
                <View style={s.itemCopy}>
                  <Text numberOfLines={1} style={s.itemTitle}>{item.title}</Text>
                  {item.sub ? <Text numberOfLines={1} style={s.muted}>{item.sub}</Text> : null}
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel={`Unhide ${item.title}`}
                  disabled={(!preview && state !== 'online') || hidingBotId !== null}
                  onPress={() => void setBotHiddenState(item.id, false)}
                  style={[s.badge, s.unhideBtn]}>
                  <Ionicons name="eye-outline" size={15} color={t.text} />
                  <Text style={[s.badgeText, { color: t.text }]}>Unhide</Text>
                </Pressable>
              </View>
            )} />
        </SafeAreaView>
      </Modal>

      {detailsFor && <ChatDetailsSheet key={detailsFor.id} theme={t} chat={{ ...detailsFor, ...sampleEdits[detailsFor.id] }}
        project={displayedProjects.find((project) => project.id === detailsFor.projectId)} loadIcon={loadIcon}
        loadPlace={canFileChats ? () => loadPlace(detailsFor) : undefined}
        update={canFileChats ? (action, preset) => updateChat(detailsFor, action, preset) : undefined}
        merge={() => mergeChat(detailsFor)}
        exportChat={desktop && !detailsFor.bot && detailsFor.view !== 'terminal' ? (format) => exportChat(detailsFor, format) : undefined}
        remove={!preview && canFileChats && detailsFor.canDelete ? () => { setDetailsFor(null); confirmDeleteChat(detailsFor); } : undefined}
        onClose={() => setDetailsFor(null)} />}

      <Modal visible={choosingChatProject} animationType="slide" onRequestClose={() => setChoosingChatProject(false)} supportedOrientations={['portrait', 'landscape']}>
        <SafeAreaView style={s.root}>
          <View style={[s.header, { paddingHorizontal: hPad }]}><Text style={[s.h1, s.rowCopy, compact && { fontSize: 24 }]}>New chat</Text>
            <Button kind="secondary" title="Cancel" onPress={() => setChoosingChatProject(false)} />
          </View>
          <FlatList data={displayedProjects} keyExtractor={(project) => project.id} contentContainerStyle={[s.pad, { paddingHorizontal: hPad }]}
            ItemSeparatorComponent={() => <View style={s.cardGap} />}
            ListHeaderComponent={<View style={{ gap: 8 }}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.card, s.itemRow, pressed && { backgroundColor: t.raised }]} onPress={() => void createChat(null)}>
                <Ionicons name="chatbubble-ellipses-outline" size={20} color={t.text} />
                <Text style={[s.title, s.rowCopy]}>No project</Text>
                <Ionicons name="chevron-forward" size={16} color={t.textSecondary} />
              </Pressable>
              <Text style={[s.section, { marginTop: 14 }]}>PROJECTS</Text>
            </View>}
            renderItem={({ item }) => (
              <Pressable accessibilityRole="button" style={[s.card, s.itemRow]} onPress={() => void createChat(item.id)}>
                <IconMark kind="project" id={item.id} icon={item.icon} load={loadIcon} color={t.text} />
                <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{item.name}</Text>
                <Ionicons name="chevron-forward" size={16} color={t.textSecondary} />
              </Pressable>
            )} />
        </SafeAreaView>
      </Modal>
      {botEditor && !iconTarget && <Modal animationType="slide" onRequestClose={() => { if (!botSaving) setBotEditor(null); }} supportedOrientations={['portrait', 'landscape']}>
        <BotEditor theme={t} name={botEditor.title} config={botConfig} values={botDraft} onChange={setBotDraft}
          onAvatar={() => setIconTarget({ kind: 'bot', id: botEditor.id, name: botEditor.title, icon: botEditor.avatar })}
          onClose={() => setBotEditor(null)} onSave={() => void saveBotEdit()} saving={botSaving} error={botEditError}
          loadModels={loadBotModels} />
      </Modal>}
      {iconTarget && <IconPicker target={iconTarget} theme={t} onClose={() => setIconTarget(null)} onSave={saveIcon} />}

      <ArenaSetupModal
        visible={arenaSetupOpen}
        theme={t}
        agents={preview ? SAMPLE_AGENTS.map((a) => ({ id: a.id, command: a.id, name: a.name, brand: a.brand ?? a.id, installed: true })) : arenaAgents}
        projects={displayedProjects}
        selectedProjectId={projectId}
        client={desktop}
        preview={preview}
        hPad={hPad}
        onClose={() => setArenaSetupOpen(false)}
        onStarted={(run) => {
          setArenaSetupOpen(false);
          if (preview) setSampleArena((prev) => [run, ...prev]);
          else setArenaRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)]);
          setOpenChat(null);
          setOpenArenaRunId(run.id);
        }}
      />
      {!openChat && !openArenaRunId && viewer}
      {!openChat && !openArenaRunId && linkSheet}
      {!openChat && !openArenaRunId && browserViewer}
      {terminalsOpen && pairing && client.current && <TerminalRoom catalogVersion={catalogVersion} client={client.current} online={state === 'online'}
        projects={projects} initialProject={terminalProject} theme={t} onClose={() => { setTerminalsOpen(false); setTerminalProject(null); }} />}
      {!splitLayout && (
        <Modal visible={openChat !== null} animationType="slide" onRequestClose={() => { if (!deletingChat) setOpenChat(null); }} supportedOrientations={['portrait', 'landscape']}>
          <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: t.bg }}>
            {chatSurface}
          </SafeAreaView>
        </Modal>
      )}
      {!splitLayout && (
        <Modal visible={activeArenaRun !== null} animationType="slide" onRequestClose={() => setOpenArenaRunId(null)} supportedOrientations={['portrait', 'landscape']}>
          <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: t.bg }}>
            {activeArenaRun && (
              <ArenaMatchView
                run={activeArenaRun}
                theme={t}
                client={desktop}
                online={state === 'online' && source === 'desktop'}
                preview={preview}
                splitLayout={false}
                shortLandscape={shortLandscape}
                detailWidth={usableWidth}
                catalogVersion={catalogVersion}
                layoutMode={arenaLayoutMode}
                onLayoutModeChange={setArenaLayoutPref}
                onClose={() => setOpenArenaRunId(null)}
                onRenameRun={(run, name) => renameArena(run, name)}
                onDeleteRun={(run) => void deleteArena(run)}
                onDeleteCompetitor={(run, comp) => void deleteArena(run, comp)}
                localLink={resolveSpacronLink}
              />
            )}
          </SafeAreaView>
        </Modal>
      )}

      <EdgeScrim edge="bottom" height={tabBarBottom + 80} dark={isDark} />
      <View style={[s.tabBarWrap, { bottom: tabBarBottom, paddingHorizontal: tabBarPadH }]} pointerEvents="box-none">
      {snowOnList && <SettledSnow theme={t} style={s.tabBarSnow} />}
      <View style={[s.tabBar, (splitLayout || tightTabs) && s.tabBarCompact]} accessibilityRole="tablist">
        {TABS.map((x) => {
          const selected = x.key === tab;
          return (
            <Pressable key={x.key} style={[s.tab, shortLandscape && s.tabShort]} onPress={() => setTab(x.key)}
              accessibilityRole="tab" accessibilityLabel={x.title ?? x.label} accessibilityState={{ selected }}>
              <View style={[s.tabIcon, shortLandscape && { height: 24 }]}>
                {selected && <View style={[s.tabPill, shortLandscape && { height: 24 }, { width: tabPillWidth }]} />}
                <TabIcon item={x} active={selected} size={tightTabs || shortLandscape ? 17 : compact || splitLayout ? 18 : 21} color={selected ? t.text : t.textSecondary} />
              </View>
              <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={[s.tabText, (compact || splitLayout) && { fontSize: 10 }, tightTabs && { fontSize: 9.5, letterSpacing: -0.2 }, selected && { color: t.text }]}>{x.label}</Text>
            </Pressable>
          );
        })}
      </View>
      </View>
      </View>
      </View>
      {splitLayout && (
        <View style={s.detailPane}>
          {activeArenaRun ? (
            <ArenaMatchView
              run={activeArenaRun}
              theme={t}
              client={desktop}
              online={state === 'online' && source === 'desktop'}
              preview={preview}
              splitLayout
              shortLandscape={shortLandscape}
              detailWidth={arenaFullWidthGrid ? usableWidth : detailWidth}
              catalogVersion={catalogVersion}
              layoutMode={arenaLayoutMode}
              onLayoutModeChange={setArenaLayoutPref}
              onClose={() => setOpenArenaRunId(null)}
              onRenameRun={(run, name) => renameArena(run, name)}
              onDeleteRun={(run) => void deleteArena(run)}
              onDeleteCompetitor={(run, comp) => void deleteArena(run, comp)}
              localLink={resolveSpacronLink}
            />
          ) : openChat ? chatSurface : (
            <View style={s.detailEmpty}>
              <View style={s.detailEmptyTile}>
                <Ionicons name={chatScope === 'arena' ? 'trophy-outline' : 'chatbubble-ellipses-outline'} size={28} color={t.textSecondary} />
              </View>
              <Text style={s.detailEmptyTitle}>{chatScope === 'arena' ? 'Select an Arena run' : 'Select a chat or bot'}</Text>
              <Text style={[s.muted, { textAlign: 'center', maxWidth: 320 }]}>
                {chatScope === 'arena'
                  ? 'Pick an Arena run from the sidebar to compare competitors anonymously, inspect outputs, and reveal identities.'
                  : 'Pick any conversation from the sidebar to read replies, dictate prompts, or queue follow-ups here.'}
              </Text>
              {(preview || (pairing && state === 'online')) && (
                <Button
                  title={chatScope === 'arena' ? 'Start Arena run' : 'Start new chat'}
                  onPress={() => {
                    if (chatScope === 'arena') {
                      if (!preview && arenaAgents.length === 0) void refreshArena(false);
                      setArenaSetupOpen(true);
                    } else {
                      setTab('chats');
                      setChatScope('chats');
                      void createChat();
                    }
                  }}
                />
              )}
            </View>
          )}
        </View>
      )}
    </SafeAreaView>
    </DesktopIconContext.Provider>
  );
}

void SplashScreen.preventAutoHideAsync().catch(() => {});

export default function App() {
  const [pairing, setPairing] = useState<PairingPayload | null | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [themePreference, setThemePreference] = useState<ThemePreference>('system');
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean | null>(null);
  const [snowEnabled, setSnowEnabled] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [consented, setConsented] = useState<boolean | null>(null);
  const pendingPreferenceWrite = useRef(Promise.resolve());
  const systemTheme = useColorScheme();
  const isLight = (themePreference === 'system' ? systemTheme : themePreference) === 'light';
  const theme = isLight ? lightTheme : darkTheme;
  const appearance = useMemo(() => ({ t: theme, s: createStyles(theme) }), [theme]);

  useEffect(() => { void loadPairing().then(setPairing, () => setPairing(null)); }, []);
  useEffect(() => {
    if (pairing === undefined) return;
    const timer = setTimeout(() => { void SplashScreen.hideAsync().catch(() => {}); }, 900);
    return () => clearTimeout(timer);
  }, [pairing === undefined]);
  useEffect(() => {
    void loadTheme().then(setThemePreference, () => {});
    void loadSnowEnabled().then(setSnowEnabled, () => {});
    void loadConsent().then(setConsented, () => setConsented(false));
    void loadNotificationsEnabled().then(setNotificationsEnabled, () => setNotificationsEnabled(true));
  }, []);

  const persistPreference = (save: () => Promise<void>) => {
    pendingPreferenceWrite.current = pendingPreferenceWrite.current.then(save).then(
      () => setSettingsError(null),
      () => setSettingsError('Could not save this preference on your phone.'),
    );
  };

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeContext.Provider value={appearance}>
        <StatusBar style={isLight ? 'dark' : 'light'} />
        <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {consented === false ? (
          <FirstRunNotice onAgree={() => { setConsented(true); void saveConsent().catch(() => {}); }} />
        ) : consented && (
          <Main pairing={pairing} onConnect={() => setScanning(true)}
            onUnpair={() => { void syncBackgroundAlerts(null, false); void clearPairing().then(() => setPairing(null)); }}
            themePreference={themePreference} onThemeChange={(value) => {
              setThemePreference(value);
              persistPreference(() => saveTheme(value));
            }} notificationsEnabled={notificationsEnabled} onNotificationsChange={(enabled) => {
              setNotificationsEnabled(enabled);
              persistPreference(() => saveNotificationsEnabled(enabled));
            }} snowEnabled={snowEnabled} onSnowChange={(enabled) => {
              setSnowEnabled(enabled);
              persistPreference(() => saveSnowEnabled(enabled));
            }} settingsError={settingsError} />
        )}
        </View>
        <Modal visible={scanning} animationType="slide" onRequestClose={() => setScanning(false)} supportedOrientations={['portrait', 'landscape']}>
          {scanning && <SafeAreaProvider><Scan onCancel={() => setScanning(false)} onPair={async (p) => {
            await savePairing(p);
            setPairing(p);
            setScanning(false);
          }} /></SafeAreaProvider>}
        </Modal>
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}

function Sep({ s }: { s: ReturnType<typeof createStyles> }) {
  return <View pointerEvents="none" style={s.sep} />;
}

function createStyles(t: Theme) {
  const isDark = t.isDark;
  const glassBg = isDark ? '#16161B' : '#FFFFFF';
  const glassBorder = t.borderStrong;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg, width: '100%', maxWidth: 960, alignSelf: 'center' },
    rootSplit: { maxWidth: undefined, flexDirection: 'row' },
    fullPane: { flex: 1, minHeight: 0, minWidth: 0 },
    sidebarPane: { height: '100%', minHeight: 0, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border, backgroundColor: t.bg },
    detailPane: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: t.bg },
    detailEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
    detailEmptyTile: { width: 60, height: 60, borderRadius: 18, backgroundColor: t.card, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
    detailEmptyTitle: { color: t.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.3 },
    tabBarCompact: { borderRadius: 22, paddingHorizontal: 1, paddingVertical: 4 },
    tabShort: { minHeight: 38, gap: 1 },
    stage: { flex: 1, minHeight: 0, position: 'relative' },
    body: { flex: 1, minHeight: 0 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    pad: { padding: 16 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    wrappedActions: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', flexWrap: 'wrap' },
    headerCompact: { paddingTop: 6, paddingBottom: 6 },
    changesPill: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 34, paddingHorizontal: 10, borderRadius: 999, backgroundColor: t.card, borderWidth: 1, borderColor: t.borderStrong },
    changesPillText: { color: t.text, fontSize: 13, fontWeight: '700' },
    terminalRelaunchWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
    terminalRelaunchIcon: { width: 52, height: 52, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    terminalRelaunchTitle: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
    terminalRelaunchActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 6 },
    headerIconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: t.card, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
    h1: { color: t.text, fontSize: 27, fontWeight: '700', letterSpacing: -0.6 },
    title: { color: t.text, fontSize: 15, fontWeight: '500' },
    section: { color: t.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginStart: 4, marginBottom: 8 },
    sectionDetail: { marginVertical: 8, paddingHorizontal: 4 },
    nextSection: { marginTop: 22 },
    segment: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      padding: 4,
      backgroundColor: glassBg,
      borderRadius: 26,
      borderWidth: 1,
      borderColor: glassBorder,
      shadowColor: '#000000',
      shadowOpacity: isDark ? 0.42 : 0.1,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    segmentAdd: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
    projectPicker: { flexDirection: 'row', gap: 8, paddingHorizontal: 12 },
    menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14 },
    menuSection: { marginTop: 10, marginBottom: 2, marginStart: 14 },
    menuFooter: { paddingVertical: 2 },
    chatSearch: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, minHeight: 44, marginBottom: 10 },
    chatSearchInput: { flex: 1, minWidth: 0, color: t.text, fontSize: 15, paddingVertical: 9 },
    chatListInset: { paddingHorizontal: 8 },
    projectTools: { flexDirection: 'row', gap: 8, marginBottom: 10 },
    projectMenu: {
      marginTop: 8,
      overflow: 'hidden',
      backgroundColor: t.card,
      borderColor: glassBorder,
      shadowColor: '#000000',
      shadowOpacity: isDark ? 0.5 : 0.14,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 14,
    },
    chatHeader: { position: 'absolute', top: 6, left: 0, right: 0, zIndex: 25 },
    createError: { marginTop: 6, paddingHorizontal: 8 },
    projectRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 8, gap: 2 },
    projectRowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minWidth: 0 },
    segmentItem: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 38, borderRadius: 20, paddingHorizontal: 6, minWidth: 0 },
    muted: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
    connectionValue: { color: t.textSecondary, fontSize: 13, lineHeight: 18, maxWidth: '60%', textAlign: 'right', flexShrink: 1 },
    statusText: { flexShrink: 1 },
    dot: { width: 6.5, height: 6.5, borderRadius: 4 },
    card: { backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.border },
    badge: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 999, backgroundColor: t.active, maxWidth: '100%' },
    badgeText: { color: t.textSecondary, fontSize: 12, fontWeight: '600', flexShrink: 1, textTransform: 'capitalize' },
    quietStatus: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    quietStatusText: { color: t.textMuted, fontSize: 12, fontWeight: '500', textTransform: 'capitalize' },
    metaLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    metaDot: { color: t.textMuted, fontSize: 12 },
    /** Read-only status: the desktop's compact rectangle. Tappable badges stay rounded. */
    statusTag: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
    connectionBadge: { alignSelf: 'center', maxWidth: '46%', minHeight: 36, paddingHorizontal: 11, backgroundColor: t.card, borderWidth: 1, borderColor: t.border },
    tile: { width: 38, height: 38, borderRadius: 11, flexShrink: 0, backgroundColor: t.raised, alignItems: 'center', justifyContent: 'center' },
    itemTitle: { color: t.text, fontSize: 15.5, fontWeight: '600', letterSpacing: -0.15 },
    itemCopy: { flex: 1, minWidth: 0, gap: 4 },
    itemRow: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 12, minHeight: 64 },
    gridRow: { gap: 10 },
    botOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
    botOpenGrid: { flexDirection: 'column', alignItems: 'stretch', paddingTop: 22 },
    gridCard: { flex: 1, minWidth: 0, padding: 12, gap: 10 },
    listBotActions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    gridBotActions: { position: 'absolute', top: 4, right: 4, flexDirection: 'row', alignItems: 'center' },
    botActionBtn: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    hiddenBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 10 },
    unhideBtn: { alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 7 },
    cardGap: { height: 9 },
    previewBar: { marginHorizontal: 16, marginBottom: 10 },
    previewTask: { marginBottom: 10 },
    emptyCard: { padding: 20, gap: 12, alignItems: 'flex-start' },
    threadTitle: { color: t.text, fontSize: 15.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15 },
    threadProject: { color: t.textSecondary, fontSize: 13.5, lineHeight: 20, fontWeight: '400' },
    threadSlash: { color: t.textMuted, fontSize: 13.5, lineHeight: 20 },
    threadCrumbs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 7 },
    threadCrumb: { flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '100%', flexShrink: 1 },
    threadProjectButton: { flexShrink: 1 },
    threadTitleButton: { maxWidth: '100%', flexShrink: 1 },
    threadBody: { paddingHorizontal: 16, flexGrow: 1, justifyContent: 'flex-end' },
    threadBodyWide: { width: '100%', maxWidth: 780, alignSelf: 'center' },
    threadGap: { height: 8 },
    newThreadHeading: { color: t.text, fontSize: 28, lineHeight: 33, fontWeight: '500', letterSpacing: -0.9, textAlign: 'center', paddingHorizontal: 16, marginBottom: 14 },
    sentActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, marginTop: 4 },
    checkpointHint: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
    jumpLatest: {
      position: 'absolute',
      right: 16,
      bottom: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      minHeight: 36,
      borderRadius: 999,
      borderWidth: 1,
      shadowColor: '#000000',
      shadowOpacity: isDark ? 0.42 : 0.12,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    jumpLatestText: { fontSize: 13, fontWeight: '600' },
    replyActions: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -5, marginTop: 4 },
    replyAction: { width: 28, height: 28, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
    messageTime: { color: t.textMuted, fontSize: 11.5, paddingHorizontal: 4, fontVariant: ['tabular-nums'] },
    message: { paddingHorizontal: 15, paddingVertical: 12, gap: 6, alignSelf: 'flex-start', maxWidth: '95%', borderTopLeftRadius: 6 },
    userMessage: { alignSelf:'flex-end', maxWidth:'84%', marginVertical:8, backgroundColor:t.active, borderRadius:16, borderTopLeftRadius:16, paddingHorizontal:14, paddingVertical:10 },
    messageText: { color: t.text, fontSize: 15.5, lineHeight: 23 },
    assistantText: { paddingHorizontal: 2 },
    activityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10, backgroundColor: t.card, borderWidth: 1, borderColor: t.border, alignSelf: 'flex-start', maxWidth: '94%' },
    activityText: { color: t.textSecondary, fontSize: 13, lineHeight: 18, flexShrink: 1 },

    line: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
    rowCopy: { flex: 1, minWidth: 0 },
    projectChoice: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    iconAction: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    iconActionCompact: { width: 34, height: 34 },
    gridIconAction: { position: 'absolute', top: 0, right: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    brandedCard: { overflow: 'hidden' },
    cardBrand: { position: 'absolute', right: -12, bottom: -18, opacity: 0.08 },
    threadSurface: { flex: 1, minHeight: 0 },
    threadClip: { overflow: 'hidden' },
    threadHeader: { position:'absolute', top:0, left:0, right:0, backgroundColor:t.bg, zIndex:25 },
    composerDock: { flexShrink: 0, zIndex:26 },
    botChatActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
    botToolbarBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingHorizontal: 12, borderRadius: 999, flexShrink: 1, backgroundColor: t.card, borderWidth: 1, borderColor: t.borderStrong },
    botNewChatBtn: { marginLeft: 'auto' },
    botToolbarText: { color: t.text, fontSize: 13, fontWeight: '600' },
    chatDivider: { alignItems: 'center', paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    threadBrand: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', opacity: 0.09 },
    sep: { position: 'absolute', top: 0, left: 14, right: 14, height: StyleSheet.hairlineWidth, backgroundColor: t.border },
    btn: { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center' },
    btnPrimary: { backgroundColor: t.accent },
    btnGhost: { backgroundColor: t.card, borderWidth: 1, borderColor: t.border },
    btnText: { color: t.text, fontSize: 15, fontWeight: '600' },
    scanFrame: { flex: 1, margin: 16, borderRadius: t.radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: t.border, backgroundColor: t.card },
    tabBarWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 30 },
    composerSnow: { width: '88%', maxWidth: 720, alignSelf: 'center', marginTop: -14 },
    tabBarSnow: { width: '88%', maxWidth: 520 },
    tabBar: {
      width: '100%',
      maxWidth: 580,
      flexDirection: 'row',
      borderWidth: 1,
      borderColor: glassBorder,
      borderRadius: 26,
      backgroundColor: glassBg,
      paddingHorizontal: 4,
      paddingVertical: 6,
      elevation: 12,
      shadowColor: '#000000',
      shadowOpacity: isDark ? 0.48 : 0.13,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
    },
    tab: { flex: 1, minWidth: 0, minHeight: 44, alignItems: 'center', justifyContent: 'center', gap: 3 },
    tabIcon: { alignSelf: 'stretch', marginHorizontal: 2, height: 30, alignItems: 'center', justifyContent: 'center' },
    tabPill: { position: 'absolute', height: 30, borderRadius: 15, backgroundColor: t.active },
    tabActive: { backgroundColor: t.active },
    tabText: { color: t.textSecondary, fontSize: 11, fontWeight: '600', maxWidth: '100%' },
  });
}
