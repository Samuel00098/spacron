import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, FlatList, Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, useColorScheme, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { GatewayClient } from './src/client';
import { parsePairing, type PairingPayload } from './src/pairing';
import { clearPairing, loadNotificationsEnabled, loadPairing, loadTheme, saveNotificationsEnabled, savePairing, saveTheme } from './src/storage';
import { getPushToken } from './src/push';
import { socketFactoryFor } from './src/socket';
import { darkTheme, lightTheme, type Theme, type ThemePreference } from './src/theme';

type ChatMessage = { id: string; kind: 'user' | 'assistant'; text: string };
type Tab = 'chats' | 'agents' | 'tasks' | 'automations' | 'usage' | 'settings';
type Row = { id: string; title: string; sub?: string; tone?: 'ok' | 'warn' | 'bad' | 'idle' };
const TABS: { key: Tab; label: string; title?: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'chats', label: 'Chats', icon: 'chatbubbles-outline' },
  { key: 'agents', label: 'Agents', icon: 'people-outline' },
  { key: 'tasks', label: 'Tasks', icon: 'checkbox-outline' },
  { key: 'automations', label: 'Auto', title: 'Automations', icon: 'flash-outline' },
  { key: 'usage', label: 'Usage', icon: 'stats-chart-outline' },
  { key: 'settings', label: 'Settings', icon: 'settings-outline' },
];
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

function tone(status?: string): Row['tone'] {
  const v = (status ?? '').toLowerCase();
  if (/(success|done|complete)/.test(v)) return 'ok';
  if (/(run|work|active|progress)/.test(v)) return 'ok';
  if (/(input|wait|block)/.test(v)) return 'warn';
  if (/(fail|error)/.test(v)) return 'bad';
  return 'idle';
}
function Button({ title, onPress, kind = 'primary' }: { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger' }) {
  const { t, s } = useContext(ThemeContext);
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.btn, kind === 'primary' && s.btnPrimary, kind !== 'primary' && s.btnGhost, pressed && { opacity: 0.7 }]}>
      <Text style={[s.btnText, kind === 'primary' && { color: t.onAccent }, kind === 'danger' && { color: t.error }]}>{title}</Text>
    </Pressable>
  );
}

function Scan({ onPair, onCancel }: { onPair: (p: PairingPayload) => Promise<void>; onCancel: () => void }) {
  const { t, s } = useContext(ThemeContext);
  const [perm, ask] = useCameraPermissions();
  const [error, setError] = useState('');
  const done = useRef(false);
  return (
    <SafeAreaView style={s.root}>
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
  settingsError: string | null;
}

function Main({ pairing, onUnpair, onConnect, themePreference, onThemeChange, notificationsEnabled, onNotificationsChange, settingsError }: MainProps) {
  const { t, s } = useContext(ThemeContext);
  const toneColor = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };
  const [state, setState] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [tab, setTab] = useState<Tab>('chats');
  const [rows, setRows] = useState<Row[]>([]);
  const [chatScope, setChatScope] = useState<'standalone' | 'project'>('standalone');
  const [openChat, setOpenChat] = useState<Row | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [historyStatus, setHistoryStatus] = useState('');
  const [agentsView, setAgentsView] = useState<'agents' | 'bots'>('agents');
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectsUnavailable, setProjectsUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<any>(null);
  const [alertSaving, setAlertSaving] = useState(false);
  const [alertError, setAlertError] = useState(false);
  const [pushState, setPushState] = useState<'checking' | 'ready' | 'unavailable' | 'error'>('checking');
  const [pushRefresh, setPushRefresh] = useState(0);
  const requestPushPermission = useRef(false);
  const client = useRef<GatewayClient | null>(null);
  const latestLoad = useRef(0);

  const load = useCallback(async (which: Tab | 'bots', project: string | null) => {
    const c = client.current;
    if (!c) return;
    const request = ++latestLoad.current;
    const updateRows = (next: Row[]) => {
      if (request === latestLoad.current && client.current === c) {
        setRows(next);
        setLoadError(null);
      }
    };
    try {
      if (which === 'chats') {
        const { chats } = await c.call<{ chats: { id: string; title: string; provider: string; project?: string; phase: string }[] }>('chats.list', { scope: chatScope, projectId: project });
        updateRows(chats.map((chat) => ({
          id: chat.id, title: chat.title, sub: [chat.project, chat.provider, chat.phase].filter(Boolean).join(' · '),
          tone: tone(chat.phase),
        })));
      } else if (which === 'agents') {
        const r = await c.call('agents.status', { projectId: project });
        updateRows((r.agents ?? []).map((a: any, i: number) => ({ id: String(a.sessionId ?? i), title: a.name ?? 'Agent', sub: [a.phase ?? a.state, a.task, a.since ? `since ${new Date(a.since).toLocaleTimeString()}` : ''].filter(Boolean).join(' · '), tone: a.running && /idle/.test(String(a.phase)) ? 'idle' : tone(a.phase ?? a.state) })));
      } else if (which === 'tasks') {
        const r = await c.call('tasks.list', { projectId: project });
        updateRows((r.tasks ?? []).map((x: any) => ({ id: x.id, title: x.title, sub: x.status, tone: tone(x.status) })));
      } else if (which === 'bots') {
        const r = await c.call<{ bots: { id: string; name: string; agent: string; schedule: string; enabled: boolean }[] }>('bots.list');
        updateRows(r.bots.map((bot) => ({
          id: bot.id,
          title: bot.name,
          sub: `${bot.agent} · ${bot.schedule === 'manual' ? 'Manual' : `${bot.schedule} schedule ${bot.enabled ? 'on' : 'off'}`}`,
        })));
      } else if (which === 'automations') {
        const r = await c.call('automations.runs');
        const when = (n?: number) => (n ? new Date(n).toLocaleString() : '');
        const autos: Row[] = (r.automations ?? []).map((a: any) => ({ id: `a-${a.id}`, title: a.name, sub: `${a.enabled ? 'On' : 'Off'} · ${a.schedule}${a.nextRunAt ? ` · next ${when(a.nextRunAt)}` : ''}`, tone: a.enabled ? 'ok' : 'idle' }));
        const runs: Row[] = (r.runs ?? []).slice(0, 20).map((x: any) => ({ id: `r-${x.id}`, title: x.name, sub: `${x.status} · ${when(x.startedAt)}`, tone: tone(x.status) }));
        updateRows([...autos, ...runs]);
      } else if (which === 'usage') {
        const r = await c.call('usage.limits');
        updateRows((r.providers ?? []).map((p: any, i: number) => ({ id: String(i), title: p.name, sub: (p.windows ?? []).map((w: any) => `${w.label} ${Math.round(w.usedPercent)}%`).join(' · ') })));
      } else {
        const r = await c.call('settings.get');
        if (request === latestLoad.current && client.current === c) setAlerts(r.alerts);
      }
    } catch {
      if (request === latestLoad.current && client.current === c && which !== 'settings') {
        setLoadError(which === 'bots' || which === 'chats'
          ? `Could not load ${which}. Check that the desktop app is up to date, then pull to refresh.`
          : 'Could not load this view. Pull to refresh.');
      }
    }
  }, [chatScope]);

  useEffect(() => {
    setState('connecting');
    setAlerts(null);
    setProjects([]);
    setProjectId(null);
    setProjectsUnavailable(false);
    if (!pairing) return;
    const c = new GatewayClient(pairing, socketFactoryFor(pairing));
    client.current = c;
    c.onState = setState;
    c.start();
    return () => {
      client.current = null;
      c.onState = () => {};
      c.stop();
    };
  }, [pairing]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') setPushRefresh((value) => value + 1);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const c = client.current;
    if (!c || !pairing || state !== 'online' || notificationsEnabled === null) return;
    let cancelled = false;
    const requestPermission = requestPushPermission.current && notificationsEnabled;
    requestPushPermission.current = false;
    setPushState('checking');
    void (async () => {
      const token = notificationsEnabled ? await getPushToken(requestPermission) : null;
      if (cancelled) return;
      if (notificationsEnabled && !token) {
        setPushState('unavailable');
        return;
      }
      try {
        const result = await c.call<{ registered: boolean }>('push.register', { token });
        if (!cancelled) setPushState(result.registered ? 'ready' : 'unavailable');
      } catch {
        if (!cancelled) setPushState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [pairing, state, notificationsEnabled, pushRefresh]);

  useEffect(() => {
    setMessages([]);
    if (!openChat) return;
    const c = client.current;
    if (!c || state !== 'online') {
      setHistoryStatus('Connecting to your computer…');
      return;
    }
    let active = true;
    let loading = false;
    const id = openChat.id;
    setHistoryStatus('Loading conversation…');
    async function refresh() {
      if (loading || !c) return;
      loading = true;
      try {
        const result = await c.call<{ messages: ChatMessage[]; limited: boolean }>('chats.history', { id });
        if (!active) return;
        setMessages(result.messages);
        setHistoryStatus(result.limited ? 'Showing recent messages.' : '');
      } catch {
        if (active) setHistoryStatus('Could not load this conversation.');
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [openChat, state]);

  const view = tab === 'agents' ? agentsView : tab;
  useEffect(() => {
    latestLoad.current++;
    setRows([]);
    setLoadError(null);
    if (state !== 'online' || !pairing) return;
    void load(view, projectId);
    if (view === 'chats') {
      const timer = setInterval(() => { void load(view, projectId); }, 8000);
      return () => clearInterval(timer);
    }
    if (view === 'agents') return client.current?.on((event) => {
      if (event === 'agents.status') void load(view, projectId);
    });
  }, [pairing, state, view, projectId, load]);

  useEffect(() => {
    const c = client.current;
    if (tab !== 'settings' || state !== 'online' || !c) return;
    let active = true;
    void c.call<{ projects: { id: string; name: string }[] }>('projects.list').then((result) => {
      if (!active) return;
      setProjects(result.projects);
      setProjectId((id) => result.projects.some((project) => project.id === id) ? id : null);
      setProjectsUnavailable(false);
    }).catch(() => { if (active) setProjectsUnavailable(true); });
    return () => { active = false; };
  }, [pairing, state, tab]);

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
    else if (state !== 'online') pushDetail = 'Changes sync when your computer reconnects.';
    else if (!notificationsEnabled) {
      pushDetail = {
        checking: 'Pausing notifications…',
        ready: 'Pausing notifications…',
        unavailable: 'Paused',
        error: 'Could not pause notifications.',
      }[pushState];
    } else {
      pushDetail = {
        checking: 'Checking notification setup…',
        ready: 'Enabled for this phone',
        unavailable: 'Notification setup is incomplete.',
        error: 'Could not sync notification settings.',
      }[pushState];
    }
  }

  const dot = state === 'online' ? t.success : state === 'connecting' ? t.warning : t.error;
  const activeTab = TABS.find((item) => item.key === tab)!;
  const empty = state === 'online' ? loadError ?? `No ${view} right now.` : state === 'connecting' ? 'Connecting to your computer…' : 'Your computer is not reachable. Make sure Spacron is open and on the same network.';
  const projectName = projects.find((project) => project.id === projectId)?.name;

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <View style={{ flex: 1 }}>
          <Text style={s.h1}>{activeTab.title ?? activeTab.label}</Text>
          <View style={s.statusRow}>
            <View style={[s.dot, { backgroundColor: pairing ? dot : t.textMuted }]} />
            <Text numberOfLines={1} style={[s.muted, s.statusText]}>{pairing ? [state, (view === 'agents' || view === 'tasks') && projectName].filter(Boolean).join(' · ') : pairing === undefined ? 'Loading connection…' : 'No computer connected'}</Text>
          </View>
        </View>
      </View>

      {tab === 'chats' && (
        <View style={s.segment}>
          {(['standalone', 'project'] as const).map((scope) => (
            <Pressable key={scope} accessibilityRole="button" accessibilityState={{ selected: chatScope === scope }}
              onPress={() => setChatScope(scope)} style={[s.segmentItem, chatScope === scope && s.tabActive]}>
              <Text style={chatScope === scope ? s.title : s.muted}>{scope === 'standalone' ? 'Standalone' : 'Projects'}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {tab === 'agents' && (
        <View style={s.segment}>
          {(['agents', 'bots'] as const).map((item) => (
            <Pressable key={item} onPress={() => setAgentsView(item)} accessibilityRole="button"
              accessibilityState={{ selected: agentsView === item }} style={[s.segmentItem, agentsView === item && s.tabActive]}>
              <Text style={agentsView === item ? s.title : s.muted}>{item === 'agents' ? 'Sessions' : 'Bots'}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {tab === 'settings' ? (
        <ScrollView style={s.body} contentContainerStyle={s.pad}>
          <Text style={s.section}>Appearance</Text>
          <View style={s.card}>
            {THEMES.map((option, index) => (
              <Pressable key={option.value} accessibilityRole="radio"
                accessibilityState={{ checked: themePreference === option.value }}
                onPress={() => onThemeChange(option.value)} style={[s.line, index > 0 && s.lineBorder]}>
                <Ionicons name={option.icon} size={20} color={t.textSecondary} />
                <Text style={[s.title, s.rowCopy]}>{option.label}</Text>
                {themePreference === option.value && <Ionicons name="checkmark" size={20} color={t.text} />}
              </Pressable>
            ))}
          </View>
          <Text style={[s.section, s.nextSection]}>Notifications</Text>
          <View style={s.card}>
            <View style={s.line}>
              <Ionicons name="notifications-outline" size={20} color={t.textSecondary} />
              <View style={s.rowCopy}>
                <Text style={s.title}>Push notifications</Text>
                <Text style={s.muted}>{pushDetail}</Text>
              </View>
              <Switch accessibilityLabel="Push notifications" disabled={notificationsEnabled === null}
                value={notificationsEnabled === true} onValueChange={toggleNotifications}
                trackColor={{ true: t.success, false: t.raised }} />
            </View>
            {KINDS.map((kind) => (
              <View key={kind.key} style={[s.line, s.lineBorder]}>
                <View style={s.rowCopy}><Text style={s.title}>{kind.title}</Text><Text style={s.muted}>{kind.detail}</Text></View>
                <Switch accessibilityLabel={kind.title} value={!!alerts?.[kind.key]}
                  disabled={!notificationsEnabled || state !== 'online' || !alerts || alertSaving}
                  onValueChange={(value) => void setKind(kind.key, value)}
                  trackColor={{ true: t.success, false: t.raised }} />
              </View>
            ))}
            {pairing && state === 'online' && (pushState === 'error' || (notificationsEnabled && pushState === 'unavailable')) && (
              <Pressable accessibilityRole="button" onPress={notificationsEnabled ? enablePushPermission : () => setPushRefresh((value) => value + 1)}
                style={[s.line, s.lineBorder]}>
                <Text style={s.title}>{notificationsEnabled ? 'Set up notifications' : 'Retry pause'}</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings().catch(() => {})} style={[s.line, s.lineBorder]}>
              <Text style={[s.title, s.rowCopy]}>Phone app settings</Text>
              <Ionicons name="open-outline" size={18} color={t.textSecondary} />
            </Pressable>
          </View>
          {alertError && <Text style={[s.muted, s.sectionDetail]} accessibilityRole="alert">Could not save that alert setting. Try again.</Text>}
          {settingsError && <Text style={[s.muted, s.sectionDetail]} accessibilityRole="alert">{settingsError}</Text>}
          <Text style={[s.section, s.nextSection]}>Connection</Text>
          {pairing ? <>
            <View style={s.card}>
              <View style={s.line}><Text style={[s.title, { flex: 1 }]}>Paired as</Text><Text style={s.connectionValue}>{pairing.name}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Status</Text><Text style={s.muted}>{state}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Address</Text><Text style={s.connectionValue}>{pairing.hosts[0]}:{pairing.port}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Certificate</Text><Text style={s.muted}>{pairing.fingerprint.slice(0, 11)}…</Text></View>
            </View>
            <Text style={[s.section, s.nextSection]}>Project</Text>
            <Text style={[s.muted, s.sectionDetail]}>Choose which project to show in Chats, Agents and Tasks on this phone.</Text>
            <View style={s.card}>
              {[{ id: null, name: 'All projects' }, ...projects].map((project, index) => (
                <Pressable key={project.id ?? ''} style={[s.line, index > 0 && s.lineBorder]}
                  onPress={() => setProjectId(project.id)} accessibilityRole="radio"
                  accessibilityState={{ checked: project.id === projectId }}>
                  <Text style={[s.title, { flex: 1 }]}>{project.name}</Text>
                  {project.id === projectId && <Ionicons name="checkmark" size={20} color={t.text} />}
                </Pressable>
              ))}
            </View>
            {projectsUnavailable && <Text style={[s.muted, s.sectionDetail]}>Project switching requires an updated desktop app.</Text>}
            <View style={{ height: 20 }} />
            <Button title="Unpair this phone" kind="danger" onPress={onUnpair} />
          </> : pairing === null ? (
            <>
              <Text style={[s.muted, s.sectionDetail]}>Use the same Wi-Fi or Tailscale network as your computer. On the desktop, go to Settings → Phone, turn on Allow phones to connect, and show a pairing code.</Text>
              <Button title="Connect a computer" onPress={onConnect} />
              <Text style={[s.muted, s.sectionDetail]}>Pairing uses the QR code and requires no account.</Text>
            </>
          ) : <Text style={s.muted}>Loading connection…</Text>}
          <Text style={[s.section, s.nextSection]}>About</Text>
          <View style={[s.card, s.line]}>
            <Text style={[s.title, { flex: 1 }]}>Spacron</Text>
            <Text style={s.muted}>{Constants.expoConfig?.version}</Text>
          </View>
        </ScrollView>
      ) : (
        <FlatList style={s.body} data={pairing ? rows : []} keyExtractor={(r) => r.id} refreshing={false} onRefresh={pairing ? () => load(view, projectId) : undefined}
          contentContainerStyle={rows.length ? s.pad : { flexGrow: 1 }}
          ListEmptyComponent={<View style={s.center}>
            <View style={s.emptyIcon}><Ionicons name={view === 'bots' ? 'hardware-chip-outline' : activeTab.icon} size={26} color={t.textSecondary} /></View>
            <Text style={[s.muted, { textAlign: 'center' }]}>
            {pairing ? empty : pairing === undefined ? 'Loading connection…' : 'Connect a computer in Settings to see its activity.'}
          </Text></View>}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          renderItem={({ item }) => tab === 'chats' ? (
            <Pressable style={[s.card, s.line]} accessibilityRole="button" onPress={() => setOpenChat(item)}>
              <View style={s.rowCopy}><Text style={s.title}>{item.title}</Text><Text style={s.muted}>{item.sub}</Text></View>
              <Ionicons name="chevron-forward" size={18} color={t.textSecondary} />
            </Pressable>
          ) : (
            <View style={[s.card, s.line]}>
              {item.tone && <View style={[s.dot, { backgroundColor: toneColor[item.tone], marginRight: 12 }]} />}
              <View style={{ flex: 1 }}><Text style={s.title}>{item.title}</Text>{item.sub ? <Text style={s.muted}>{item.sub}</Text> : null}</View>
            </View>
          )} />
      )}

      <Modal visible={openChat !== null} animationType="slide" onRequestClose={() => setOpenChat(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
          <View style={s.line}>
            <Pressable accessibilityRole="button" accessibilityLabel="Back to chats" onPress={() => setOpenChat(null)} hitSlop={12}>
              <Ionicons name="arrow-back" size={24} color={t.text} />
            </Pressable>
            <Text style={[s.title, s.rowCopy]} numberOfLines={1}>{openChat?.title}</Text>
          </View>
          <FlatList data={messages} keyExtractor={(message) => message.id} contentContainerStyle={s.pad}
            ListHeaderComponent={historyStatus ? <Text style={s.muted}>{historyStatus}</Text> : null}
            ListEmptyComponent={historyStatus ? null : <Text style={s.muted}>No messages yet.</Text>}
            ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
            renderItem={({ item }) => (
              <View style={[s.card, s.pad]}>
                <Text style={s.muted}>{item.kind === 'user' ? 'You' : 'Agent'}</Text>
                <Text selectable style={s.title}>{item.text}</Text>
              </View>
            )} />
        </SafeAreaView>
      </Modal>

      <View style={s.tabBar} accessibilityRole="tablist">
        {TABS.map((x) => (
          <Pressable key={x.key} style={s.tab} onPress={() => setTab(x.key)}
            accessibilityRole="tab" accessibilityLabel={x.title ?? x.label} accessibilityState={{ selected: x.key === tab }}>
            <View style={[s.tabIcon, x.key === tab && s.tabActive]}>
              <Ionicons name={x.icon} size={21} color={x.key === tab ? t.text : t.textSecondary} />
            </View>
            <Text numberOfLines={1} style={[s.tabText, x.key === tab && { color: t.text }]}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  const [pairing, setPairing] = useState<PairingPayload | null | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [themePreference, setThemePreference] = useState<ThemePreference>('system');
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const pendingPreferenceWrite = useRef(Promise.resolve());
  const systemTheme = useColorScheme();
  const isLight = (themePreference === 'system' ? systemTheme : themePreference) === 'light';
  const theme = isLight ? lightTheme : darkTheme;
  const appearance = useMemo(() => ({ t: theme, s: createStyles(theme) }), [theme]);

  useEffect(() => { void loadPairing().then(setPairing, () => setPairing(null)); }, []);
  useEffect(() => {
    void loadTheme().then(setThemePreference, () => {});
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
        <Main pairing={pairing} onConnect={() => setScanning(true)}
          onUnpair={() => { void clearPairing().then(() => setPairing(null)); }}
          themePreference={themePreference} onThemeChange={(value) => {
            setThemePreference(value);
            persistPreference(() => saveTheme(value));
          }} notificationsEnabled={notificationsEnabled} onNotificationsChange={(enabled) => {
            setNotificationsEnabled(enabled);
            persistPreference(() => saveNotificationsEnabled(enabled));
          }} settingsError={settingsError} />
        <Modal visible={scanning} animationType="slide" onRequestClose={() => setScanning(false)}>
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

function createStyles(t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg },
    body: { flex: 1, minHeight: 0 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    pad: { padding: 16 },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 14, paddingBottom: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
    h1: { color: t.text, fontSize: 24, fontWeight: '600', marginBottom: 4 },
    title: { color: t.text, fontSize: 15, fontWeight: '500' },
    section: { color: t.textMuted, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
    sectionDetail: { marginVertical: 8 },
    nextSection: { marginTop: 22 },
    segment: { flexDirection: 'row', gap: 4, marginHorizontal: 16, marginTop: 12, padding: 4, backgroundColor: t.card, borderRadius: t.radius.lg },
    segmentItem: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 36, borderRadius: t.radius.md },
    muted: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
    connectionValue: { color: t.textSecondary, fontSize: 13, lineHeight: 18, maxWidth: '65%', textAlign: 'right' },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    statusText: { flexShrink: 1 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    card: { backgroundColor: t.card, borderRadius: t.radius.lg, borderWidth: 1, borderColor: t.border },
    line: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
    rowCopy: { flex: 1, minWidth: 0 },
    lineBorder: { borderTopWidth: 1, borderTopColor: t.border },
    btn: { borderRadius: t.radius.md, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center' },
    btnPrimary: { backgroundColor: t.accent },
    btnGhost: { backgroundColor: t.card, borderWidth: 1, borderColor: t.border },
    btnText: { color: t.text, fontSize: 15, fontWeight: '600' },
    scanFrame: { flex: 1, margin: 16, borderRadius: t.radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: t.border, backgroundColor: t.card },
    emptyIcon: { width: 56, height: 56, borderRadius: 16, backgroundColor: t.card, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
    tabBar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, backgroundColor: t.bg, paddingHorizontal: 4, paddingVertical: 6 },
    tab: { flex: 1, minWidth: 0, alignItems: 'center', gap: 3, paddingBottom: 3 },
    tabIcon: { width: 52, maxWidth: '100%', height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
    tabActive: { backgroundColor: t.active },
    tabText: { color: t.textSecondary, fontSize: 11, fontWeight: '600', maxWidth: '100%' },
  });
}
