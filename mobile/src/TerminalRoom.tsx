import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Terminal } from '@xterm/headless';
import { AgentMark } from './BrandIcons';
import type { GatewayClient } from './client';
import { findMatches, highlight } from './terminalSearch';
import type { Theme } from './theme';

type Project = { id: string; name: string };
export type TerminalSession = { id: number; title: string; project?: string; brand?: string; running: boolean };
type Session = TerminalSession;
type Agent = { command: string; name: string; brand?: string };
type Frame = { output: string; cursor: number; reset: boolean; running: boolean; cols: number; rows: number };
type Span = { text: string; color: string; backgroundColor: string; bold: boolean };

const KEYS = [
  ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
  ['Tab', '\t'], ['Esc', '\x1b'], ['Ctrl+C', '\x03'],
] as const;
const PALETTE = ['#242424', '#ff6b6b', '#72d78e', '#f6cc74', '#75a7ff', '#d99df1', '#6cd9df', '#e4e4e7',
  '#76767b', '#ffa1a1', '#a3f1b3', '#ffe0a0', '#a3c4ff', '#e6b9ff', '#a0f0f2', '#fff'];
const INK = '#e4e4e7';
const PAPER = '#111113';
const LINE_HEIGHT = 18;

function createTerminal() {
  // xterm detects Node with process.title at import time. Use its timer-based
  // headless path, since React Native has no browser user agent or idle API.
  const hadTitle = 'title' in process;
  if (!hadTitle) process.title = 'Spacron';
  try {
    const { Terminal: HeadlessTerminal } = require('@xterm/headless') as typeof import('@xterm/headless');
    return new HeadlessTerminal({ allowProposedApi: true, scrollback: 180 });
  } finally {
    if (!hadTitle) Reflect.deleteProperty(process, 'title');
  }
}

function ansiColor(mode: number, color: number, rgb: boolean, fallback: string) {
  if (mode === 0) return fallback;
  if (rgb) return '#' + color.toString(16).padStart(6, '0');
  if (color < 16) return PALETTE[color] ?? fallback;
  if (color >= 232) {
    const shade = 8 + (color - 232) * 10;
    return `rgb(${shade},${shade},${shade})`;
  }
  const index = color - 16;
  const level = (step: number) => step ? 55 + step * 40 : 0;
  return `rgb(${level(Math.floor(index / 36))},${level(Math.floor(index / 6) % 6)},${level(index % 6)})`;
}

function screen(terminal: Terminal) {
  const buffer = terminal.buffer.active;
  const lines: Span[][] = [];
  const cell = buffer.getNullCell();
  for (let row = Math.max(0, buffer.length - terminal.rows - 180); row < buffer.length; row++) {
    const line = buffer.getLine(row);
    const spans: Span[] = [];
    if (line) for (let col = 0; col < line.length; col++) {
      line.getCell(col, cell);
      if (cell.getWidth() === 0) continue;
      const text = cell.isInvisible() ? ' ' : cell.getChars() || ' ';
      const fg = ansiColor(cell.getFgColorMode(), cell.getFgColor(), cell.isFgRGB(), INK);
      const bg = ansiColor(cell.getBgColorMode(), cell.getBgColor(), cell.isBgRGB(), PAPER);
      const inverse = cell.isInverse() || (row === buffer.baseY + buffer.cursorY && col === buffer.cursorX);
      const color = inverse ? bg : fg;
      const backgroundColor = inverse ? fg : bg;
      const bold = Boolean(cell.isBold());
      const last = spans.at(-1);
      if (last?.color === color && last.backgroundColor === backgroundColor && last.bold === bold) last.text += text;
      else spans.push({ text, color, backgroundColor, bold });
    }
    lines.push(spans);
  }
  return lines;
}

export function TerminalScreen({ session, client, online, theme }: { session: TerminalSession; client: GatewayClient; online: boolean; theme: Theme }) {
  const [lines, setLines] = useState<Span[][]>([]);
  const [columns, setColumns] = useState(80);
  const [running, setRunning] = useState(session.running);
  const [controlling, setControlling] = useState(false);
  const [controlPending, setControlPending] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [search, setSearch] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const matches = useMemo(() => findMatches(lines, search ?? ''), [lines, search]);
  const selected = matches[Math.min(current, matches.length - 1)];
  const grid = useRef<FlatList<Span[]>>(null);
  const across = useRef<ScrollView>(null);
  const follow = useRef(true);
  const controlEpoch = useRef(0);
  const controlBusy = useRef(false);
  const inputBusy = useRef(false);
  const terminalCursorPrefix = useRef('\x1b[');
  const connected = online && active;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!connected) return;
    const terminal = createTerminal();
    let cursor: number | undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const frame = await client.call<Frame>('terminals.read', { id: session.id, cursor }, 5000);
        if (cancelled) return;
        const resized = frame.cols !== terminal.cols || frame.rows !== terminal.rows;
        if (resized) {
          terminal.resize(frame.cols, frame.rows);
          setColumns(frame.cols);
        }
        if (frame.reset) terminal.reset();
        if (frame.output) await new Promise<void>((resolve) => terminal.write(frame.output, resolve));
        if (cancelled) return;
        terminalCursorPrefix.current = terminal.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
        if (frame.output || frame.reset || resized) setLines(screen(terminal));
        cursor = frame.cursor;
        setRunning(frame.running);
        setError('');
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Terminal unavailable.');
      } finally {
        if (!cancelled) timer = setTimeout(poll, 450);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      terminal.dispose();
      controlEpoch.current += 1;
      controlBusy.current = false;
      setControlling(false);
      setControlPending(false);
      void client.call('terminals.control', { id: null }).catch(() => {});
    };
  }, [client, session.id, connected]);

  const toggleControl = async () => {
    if (!connected || controlBusy.current) return;
    const epoch = controlEpoch.current;
    controlBusy.current = true;
    setControlPending(true);
    try {
      await client.call('terminals.control', { id: controlling ? null : session.id }, 5000);
      if (epoch === controlEpoch.current) setControlling(!controlling);
    } catch (e) {
      if (epoch === controlEpoch.current) setError(e instanceof Error ? e.message : 'Could not take control.');
    } finally {
      if (epoch === controlEpoch.current) {
        controlBusy.current = false;
        setControlPending(false);
      }
    }
  };

  const send = async (data: string, clear = false) => {
    if (!connected || !controlling || !running || inputBusy.current) return;
    inputBusy.current = true;
    setSending(true);
    try {
      await client.call('terminals.input', { id: session.id, data }, 5000);
      if (clear) setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send input.');
    } finally {
      inputBusy.current = false;
      setSending(false);
    }
  };

  const show = (index: number, found = matches) => {
    const match = found[index];
    setCurrent(Math.max(0, index));
    if (!match) return;
    follow.current = false;
    grid.current?.scrollToOffset({ offset: Math.max(0, match.line - 4) * LINE_HEIGHT, animated: false });
    across.current?.scrollTo({ x: Math.max(0, match.start * 8.1 - 80), animated: false });
  };
  // Newest first: the last match is the one closest to where the terminal is now.
  const searchFor = (text: string) => {
    const found = findMatches(lines, text);
    setSearch(text);
    show(found.length - 1, found);
  };
  const step = (by: number) => { if (matches.length) show((Math.min(current, matches.length - 1) + by + matches.length) % matches.length); };
  const closeSearch = () => {
    setSearch(null);
    follow.current = true;
    grid.current?.scrollToEnd({ animated: false });
    across.current?.scrollTo({ x: 0, animated: false });
  };
  const tool = (icon: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void, disabled = false) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={6} style={{ padding: 6, opacity: disabled ? 0.4 : 1 }}>
      <Ionicons name={icon} size={20} color={theme.text} />
    </Pressable>;

  return <>
    <View style={[styles.controls, { borderColor: theme.border }]}>
      <Text style={[styles.copy, { color: theme.textSecondary }]}>
        {!online ? 'Desktop disconnected' : !running ? 'Terminal ended' : controlling ? 'Control enabled' : 'View only'}
      </Text>
      {search === null && tool('search', 'Search terminal', () => setSearch(''), !lines.length)}
      <Action theme={theme} title={controlling ? 'Release control' : 'Take control'} disabled={!connected || !running || controlPending} onPress={() => void toggleControl()} />
    </View>
    {search !== null && <View style={[styles.controls, { borderColor: theme.border, paddingTop: 8 }]}>
      <TextInput autoFocus value={search} onChangeText={searchFor} autoCorrect={false} autoCapitalize="none" maxLength={200}
        accessibilityLabel="Search terminal" placeholder="Search" placeholderTextColor={theme.textMuted} returnKeyType="search"
        submitBehavior="submit" onSubmitEditing={() => step(-1)}
        style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]} />
      {!!search.trim() && <Text accessibilityLiveRegion="polite" style={{ color: theme.textSecondary, fontSize: 13 }}>
        {matches.length ? `${Math.min(current, matches.length - 1) + 1}/${matches.length}` : 'None'}
      </Text>}
      {tool('chevron-up', 'Previous match', () => step(-1), !matches.length)}
      {tool('chevron-down', 'Next match', () => step(1), !matches.length)}
      {tool('close', 'Close search', closeSearch)}
    </View>}
    {error !== '' && <Text accessibilityRole="alert" style={[styles.notice, { color: theme.error }]}>{error}</Text>}
    <ScrollView ref={across} horizontal style={styles.terminal} contentContainerStyle={styles.terminalContent}>
      <FlatList ref={grid} style={{ width: Math.ceil(columns * 8.1) }} data={lines} extraData={selected} keyExtractor={(_, index) => String(index)}
        renderItem={({ item, index: line }) => <Text allowFontScaling={false} style={styles.line}>{highlight(item, matches.filter((match) => match.line === line)).map((span, index) =>
          <Text key={index} style={{ color: span.match ? PAPER : span.color, backgroundColor: !span.match ? span.backgroundColor : span.match === selected ? '#ff9f43' : '#f6cc74', fontWeight: span.bold ? 'bold' : 'normal' }}>{span.text}</Text>)}</Text>}
        onScroll={({ nativeEvent }) => {
          follow.current = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 36;
        }}
        onContentSizeChange={() => { if (follow.current) grid.current?.scrollToEnd({ animated: false }); }}
        scrollEventThrottle={32} keyboardShouldPersistTaps="handled" />
    </ScrollView>
    {controlling && connected && running && <View style={styles.inputArea}>
      <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={styles.keys}>
        {KEYS.map(([label, data]) => <Action key={label} theme={theme} title={label} disabled={sending}
          onPress={() => void send(data.replace(/^\x1b\[/u, terminalCursorPrefix.current))} />)}
      </ScrollView>
      <View style={styles.entry}>
        <TextInput style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
          value={draft} maxLength={7999} onChangeText={setDraft} autoCorrect={false} autoCapitalize="none" placeholder="Terminal input"
          placeholderTextColor={theme.textMuted} returnKeyType="send" accessibilityLabel="Terminal input" onSubmitEditing={() => void send(draft + '\r', true)} />
        {!!draft && <Action theme={theme} title="Type" disabled={sending} onPress={() => void send(draft, true)} />}
        <Action theme={theme} title="Enter" disabled={sending} onPress={() => void send(draft + '\r', true)} />
      </View>
    </View>}
  </>;
}

function Action({ theme, title, disabled, onPress }: { theme: Theme; title: string; disabled?: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.action, { backgroundColor: pressed ? theme.raised : theme.card, borderColor: theme.border, opacity: disabled ? 0.45 : 1 }]}>
    <Text style={{ color: theme.text, fontWeight: '600' }}>{title}</Text>
  </Pressable>;
}

export default function TerminalRoom({ catalogVersion, client, online, projects, initialProject, initialSession, theme, onClose }: {
  catalogVersion: number; client: GatewayClient; online: boolean; projects: Project[]; initialProject: string | null;
  /** Opens this terminal alone, without the list behind it. */
  initialSession?: TerminalSession; theme: Theme; onClose: () => void;
}) {
  const [project, setProject] = useState(initialProject);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [opened, setOpened] = useState<Session | undefined>(initialSession);
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState<Project>();
  const [agents, setAgents] = useState<Agent[]>();
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const launchingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!online || opened || picking) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    setSessions([]);
    const load = async () => {
      try {
        const result = await client.call<{ terminals: Session[] }>('terminals.list', { projectId: project ?? undefined });
        if (!cancelled) { setSessions(result.terminals); setError(''); }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load terminals.');
      } finally {
        if (!cancelled) {
          setLoading(false);
          timer = setTimeout(load, 3000);
        }
      }
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, online, opened, picking, project]);

  useEffect(() => {
    if (!online || !target) return;
    let cancelled = false;
    setAgents(undefined);
    client.call<{ agents: Agent[] }>('terminals.agents', { projectId: target.id })
      .then(({ agents }) => { if (!cancelled) setAgents(agents); })
      .catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [client, online, target, catalogVersion]);

  const launch = async (agent: Agent) => {
    if (!target || launchingRef.current) return;
    launchingRef.current = true;
    setLaunching(true);
    setError('');
    try {
      const session = await client.call<Session>('terminals.launch', { projectId: target.id, command: agent.command }, 65_000);
      if (!mounted.current) return;
      setProject(target.id);
      setOpened(session);
      setPicking(false);
      setTarget(undefined);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Could not start the terminal.');
    } finally {
      launchingRef.current = false;
      if (mounted.current) setLaunching(false);
    }
  };

  const back = () => {
    if (launchingRef.current) return;
    setError('');
    if (opened && opened === initialSession) onClose();
    else if (opened) setOpened(undefined);
    else if (target) { setTarget(undefined); setAgents(undefined); }
    else if (picking) setPicking(false);
    else onClose();
  };

  const row = (id: string | number, title: string, detail: string | undefined, select: () => void, brand?: string) =>
    <Pressable key={id} accessibilityRole="button" disabled={!online || launching} onPress={select}
      style={[styles.row, { backgroundColor: theme.card, borderColor: theme.border }]}>
      <AgentMark brand={brand} name={title} fallback size={21} color={theme.textSecondary} />
      <View style={styles.copy}>
        <Text style={[styles.label, { color: theme.text }]}>{title}</Text>
        {!!detail && <Text style={{ color: theme.textSecondary }}>{detail}</Text>}
      </View>
      <Ionicons name="chevron-forward" size={17} color={theme.textMuted} />
    </Pressable>;

  return <Modal visible animationType="slide" onRequestClose={back} supportedOrientations={['portrait', 'landscape']}>
    <SafeAreaView style={[styles.fill, { backgroundColor: theme.bg }]}>
      <KeyboardAvoidingView style={[styles.fill, styles.container]} behavior="padding" enabled={Platform.OS === 'ios'}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" disabled={launching} onPress={back} hitSlop={8}>
            <Ionicons name="arrow-back" size={24} color={theme.text} />
          </Pressable>
          <View style={styles.copy}>
            <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>{opened?.title ?? (target ? 'Choose a CLI' : picking ? 'Choose a project' : 'Terminals')}</Text>
            {(opened?.project || target) && <Text numberOfLines={1} style={{ color: theme.textSecondary }}>{opened?.project ?? target?.name}</Text>}
          </View>
          {!opened && !picking && <Action theme={theme} title="New terminal" disabled={!online || !projects.length} onPress={() => setPicking(true)} />}
        </View>
        {opened ? <TerminalScreen key={opened.id} session={opened} client={client} online={online} theme={theme} /> :
          <ScrollView contentContainerStyle={styles.list}>
            {!picking && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.keys}>
              <Action theme={theme} title="All projects" disabled={project === null} onPress={() => setProject(null)} />
              {projects.map(({ id, name }) => <Action key={id} theme={theme} title={name} disabled={id === project} onPress={() => setProject(id)} />)}
            </ScrollView>}
            {!!error && <Text accessibilityRole="alert" style={{ color: theme.error }}>{error}</Text>}
            {!online ? <Text style={{ color: theme.textSecondary }}>Connect to your desktop to use terminals.</Text>
              : launching ? <Text style={{ color: theme.textSecondary }}>Starting CLI in {target?.name}…</Text>
              : target ? agents?.length ? agents.map((agent) => row(agent.command, agent.name, undefined, () => void launch(agent), agent.brand))
                : !error && <Text style={{ color: theme.textSecondary }}>{agents ? 'No CLIs are available in the desktop launcher.' : 'Loading CLIs…'}</Text>
              : picking ? projects.map((item) => row(item.id, item.name, undefined, () => setTarget(item)))
              : sessions.length ? sessions.map((item) => row(item.id, item.title, [item.project, item.running ? 'Running' : 'Ended'].filter(Boolean).join(' · '), () => setOpened(item), item.brand))
              : !error && <Text style={{ color: theme.textSecondary }}>{loading ? 'Loading terminals…' : 'No terminals in this view. Tap New terminal to launch a CLI.'}</Text>}
          </ScrollView>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  container: { width: '100%', maxWidth: 900, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  copy: { flex: 1, minWidth: 0 },
  title: { fontSize: 22, fontWeight: '700' },
  label: { fontSize: 16, fontWeight: '600' },
  controls: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 10, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  list: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
  action: { paddingHorizontal: 12, minHeight: 40, justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 20 },
  notice: { paddingHorizontal: 16, paddingVertical: 6 },
  terminal: { flex: 1, backgroundColor: PAPER },
  terminalContent: { padding: 10 },
  line: { color: INK, fontSize: 13, lineHeight: LINE_HEIGHT, fontFamily: 'monospace', includeFontPadding: false },
  keys: { flexDirection: 'row', gap: 8 },
  inputArea: { gap: 8, padding: 10 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { flex: 1, padding: 10, minHeight: 42, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
});
