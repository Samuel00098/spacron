import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { ChatState } from './ChatComposer';
import Sheet from './Sheet';
import type { Theme } from './theme';

export type ChatTodo = { text: string; status: 'pending' | 'in_progress' | 'completed' };
export type AwaySummary = {
  headline?: string; duration?: string; more: number;
  rows: { key: string; outcome: 'needs' | 'failed' | 'done'; label: string; title: string; agentName: string; project?: string; projectId?: string; detail: string; chatId?: string }[];
};

/** The agent's live to-do list, docked above the composer. Auto-opens while work
 *  is in progress and folds down once every item is completed. */
export function TodoDock({ todos, busy = false, short, theme: t }: { todos: ChatTodo[]; busy?: boolean; short: boolean; theme: Theme }) {
  const done = todos.filter(({ status }) => status === 'completed').length;
  const allDone = done === todos.length;
  const [open, setOpen] = useState(() => !short && (busy || !allDone));
  const prevAllDoneRef = useRef(allDone);
  useEffect(() => {
    const justFinished = !prevAllDoneRef.current && allDone && !busy;
    const becameActive = prevAllDoneRef.current && !allDone;
    prevAllDoneRef.current = allDone;
    if (justFinished) setOpen(false);
    else if (becameActive && !short) setOpen(true);
  }, [allDone, busy, short]);
  const current = todos.find(({ status }) => status === 'in_progress') ?? todos.find(({ status }) => status === 'pending');
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;
  return <View style={[s.dock, { backgroundColor: t.card, borderColor: t.border }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`To-do list, ${done} of ${todos.length} done`}
      onPress={() => setOpen((v) => !v)} style={s.head}>
      <Ionicons name={allDone ? 'checkmark-done-outline' : 'list-outline'} size={16} color={allDone ? t.success : t.textSecondary} />
      <Text numberOfLines={1} style={[s.small, { color: allDone ? t.textSecondary : t.text, fontWeight: '600' }]}>
        {allDone ? `All ${todos.length} tasks done` : `${done} of ${todos.length} done`}
      </Text>
      {!open && current && !allDone && <Text numberOfLines={1} style={[s.grow, s.small, { color: t.textSecondary }]}>{current.text}</Text>}
      {(open || !current || allDone) && <View style={s.grow} />}
      <Ionicons name={open ? 'chevron-down' : 'chevron-up'} size={14} color={t.textMuted} />
    </Pressable>
    {!allDone && <View style={[s.progressTrack, { backgroundColor: t.border }]}>
      <View style={[s.progressFill, { width: `${pct}%`, backgroundColor: t.success }]} />
    </View>}
    {open && <ScrollView style={{ maxHeight: short ? 100 : 220 }} contentContainerStyle={s.items} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      {todos.map((todo, index) => <View key={index} accessible accessibilityLabel={`${todo.text}, ${todo.status.replace('_', ' ')}`} style={s.item}>
        <View style={s.todoIcon}>
          {todo.status === 'in_progress' && busy
            ? <ActivityIndicator size={13} color={t.text} />
            : <Ionicons name={todo.status === 'completed' ? 'checkmark-circle' : todo.status === 'in_progress' ? 'ellipse' : 'ellipse-outline'}
                size={16} color={todo.status === 'completed' ? t.success : todo.status === 'in_progress' ? t.text : t.textMuted} />}
        </View>
        <Text style={[s.grow, s.small, {
          color: todo.status === 'in_progress' ? t.text : todo.status === 'completed' ? t.textMuted : t.textSecondary,
          fontWeight: todo.status === 'in_progress' ? '600' : '400',
        }, todo.status === 'completed' && { textDecorationLine: 'line-through' }]}>{todo.text}</Text>
      </View>)}
    </ScrollView>}
  </View>;
}

const SUBAGENT_STATUS: Record<string, string> = { starting: 'Starting', running: 'Running', 'needs-input': 'Needs input' };

export function SubagentsSheet({ subagents, theme: t, onClose }: { subagents: NonNullable<ChatState['subagents']>; theme: Theme; onClose: () => void }) {
  return <Sheet theme={t} onClose={onClose}>
    <ScrollView contentContainerStyle={s.sheet} bounces={false}>
      <Text style={[s.title, { color: t.text }]}>Sub-agents</Text>
      {!subagents.length && <Text style={{ color: t.textSecondary }}>No sub-agents are working now.</Text>}
      {subagents.map((agent) => <View key={agent.id} style={s.agent}>
        <AgentMark brand={agent.brand} name={agent.name} fallback size={20} color={t.text} />
        <View style={[s.grow, { gap: 3 }]}>
          <View style={s.line}>
            <Text numberOfLines={1} style={[s.grow, s.name, { color: t.text }]}>{[agent.name, agent.model].filter(Boolean).join(' · ')}</Text>
            <Text style={[s.small, { color: agent.status === 'needs-input' ? t.warning : t.textSecondary }]}>{SUBAGENT_STATUS[agent.status] ?? agent.status}</Text>
          </View>
          {!!agent.task && <Text selectable style={[s.small, { color: t.textSecondary }]}>{agent.task}</Text>}
        </View>
      </View>)}
    </ScrollView>
  </Sheet>;
}

/** What finished, failed or needs the user since they last had the app open. */
export function AwayCard({ summary, theme: t, onOpen, onClose }: {
  summary: AwaySummary; theme: Theme; onOpen: (row: AwaySummary['rows'][number]) => void; onClose: () => void;
}) {
  const color = { needs: t.warning, failed: t.error, done: t.success };
  return <View style={[s.away, { backgroundColor: t.card, borderColor: t.border }]}>
    <View style={s.line}>
      <View style={s.grow}>
        <Text style={[s.name, { color: t.text }]}>While you were away</Text>
        <Text style={[s.small, { color: t.textSecondary }]}>{[summary.headline, summary.duration].filter(Boolean).join(' · ')}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={10} onPress={onClose}>
        <Ionicons name="close" size={18} color={t.textSecondary} />
      </Pressable>
    </View>
    {summary.rows.map((row) => <Pressable key={row.key} accessibilityRole={row.chatId ? 'button' : undefined} disabled={!row.chatId}
      onPress={() => onOpen(row)} style={({ pressed }) => [s.awayRow, { borderTopColor: t.border }, pressed && { opacity: 0.6 }]}>
      <View style={s.line}>
        <Text numberOfLines={1} style={[s.grow, s.small, { color: t.text, fontWeight: '600' }]}>{row.title}</Text>
        <Text style={[s.small, { color: color[row.outcome] }]}>{row.label}</Text>
      </View>
      <Text numberOfLines={2} style={[s.small, { color: t.textSecondary }]}>{[row.project, row.detail || row.agentName].filter(Boolean).join(' · ')}</Text>
    </Pressable>)}
    {summary.more > 0 && <Text style={[s.small, { color: t.textSecondary }]}>and {summary.more} more</Text>}
  </View>;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const TASK_POLL_MS = 1000;
const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

/** Live output of one background task, polled while expanded. */
function TaskOutput({ taskId, readOutput, theme: t }: {
  taskId: string; readOutput: (taskId: string) => Promise<{ text: string; running: boolean }>; theme: Theme;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const scrollRef = useRef<ScrollView>(null);
  const stickRef = useRef(true);
  const readRef = useRef(readOutput);
  readRef.current = readOutput;

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const res = await readRef.current(taskId);
        if (stopped) return;
        setText((res?.text ?? '').replace(ANSI_RE, ''));
        setError('');
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : 'Could not load output.');
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), TASK_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [taskId]);

  return <ScrollView
    ref={scrollRef}
    nestedScrollEnabled
    style={[s.outputBox, { backgroundColor: t.bg, borderColor: t.border }]}
    contentContainerStyle={s.outputContent}
    onContentSizeChange={() => { if (stickRef.current) scrollRef.current?.scrollToEnd({ animated: false }); }}
    onScroll={({ nativeEvent }) => {
      const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
      stickRef.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 28;
    }}
    scrollEventThrottle={32}
  >
    <Text selectable style={[s.outputText, { color: text ? t.text : t.textMuted }]}>
      {text || (error ? `Waiting for output… (${error})` : 'Waiting for output…')}
    </Text>
  </ScrollView>;
}

/** Work the agent left running, such as a server or a build. It outlives the reply that started it. */
export function BackgroundTasks({ tasks, list, view, readOutput, theme: t }: {
  tasks: string[];
  list?: ChatState['taskList'];
  view?: (taskId: string) => Promise<void>;
  readOutput?: (taskId: string) => Promise<{ text: string; running: boolean }>;
  theme: Theme;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState('');
  const toggle = (id: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const openTerminal = async (id: string) => {
    setOpening(id);
    setError('');
    try { await view!(id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not open this task.'); }
    finally { setOpening(null); }
  };
  return <View accessibilityLiveRegion="polite" style={[s.tasks, { backgroundColor: t.card, borderColor: t.borderStrong }]}>
    <View style={s.line}>
      <ActivityIndicator size="small" color={t.textSecondary} />
      <Text style={{ color: t.text, fontWeight: '600', fontSize: 13 }}>{tasks.length === 1 ? '1 background task running' : `${tasks.length} background tasks running`}</Text>
    </View>
    {list?.length && (readOutput || view) ? list.map((task) => {
      const isOpen = Boolean(readOutput && expanded.has(task.id));
      return <View key={task.id} style={s.taskItem}>
        <View style={s.line}>
          <Text numberOfLines={2} style={[s.grow, { color: t.textSecondary, fontSize: 12 }]}>{task.description}</Text>
          {readOutput ? (
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`${isOpen ? 'Hide' : 'View'} live output of ${task.description}`} hitSlop={6}
              onPress={() => toggle(task.id)} style={({ pressed }) => [s.view, { backgroundColor: pressed ? t.active : t.pressed }]}>
              <Ionicons name={isOpen ? 'chevron-up' : 'terminal-outline'} size={14} color={t.text} />
              <Text style={{ color: t.text, fontSize: 12 }}>{isOpen ? 'Hide' : 'View'}</Text>
            </Pressable>
          ) : null}
          {view && (!readOutput || isOpen) ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${task.description} in terminal`} disabled={opening !== null} hitSlop={6}
              onPress={() => void openTerminal(task.id)} style={({ pressed }) => [s.view, { backgroundColor: pressed ? t.active : t.pressed }]}>
              {opening === task.id ? <ActivityIndicator size="small" color={t.textSecondary} /> : <Ionicons name="open-outline" size={14} color={t.text} />}
              <Text style={{ color: t.text, fontSize: 12 }}>{readOutput ? 'Terminal' : 'View'}</Text>
            </Pressable>
          ) : null}
        </View>
        {isOpen && readOutput && <TaskOutput taskId={task.id} readOutput={readOutput} theme={t} />}
      </View>;
    }) : tasks.map((task, index) => <Text key={index} numberOfLines={2} style={{ color: t.textSecondary, fontSize: 12 }}>{task}</Text>)}
    {!!error && <Text accessibilityRole="alert" style={{ color: t.error, fontSize: 12 }}>{error}</Text>}
  </View>;
}

const s = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  small: { fontSize: 13, lineHeight: 18 },
  name: { fontSize: 15, fontWeight: '600' },
  title: { fontSize: 17, fontWeight: '600' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dock: { width: '100%', maxWidth: 780, alignSelf: 'center', borderWidth: 1, borderRadius: 14, marginBottom: 8, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12 },
  progressTrack: { height: 2, width: '100%' },
  progressFill: { height: 2 },
  items: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10, gap: 8 },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  todoIcon: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
  sheet: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 14 },
  agent: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  away: { borderWidth: 1, borderRadius: 16, padding: 14, gap: 10, marginBottom: 12 },
  awayRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 2 },
  tasks: { marginTop: 12, padding: 12, gap: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  taskItem: { gap: 6 },
  outputBox: { maxHeight: 220, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth },
  outputContent: { padding: 10 },
  outputText: { fontFamily: MONO_FONT, fontSize: 11, lineHeight: 16 },
  view: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 10, borderRadius: 15 },
});
