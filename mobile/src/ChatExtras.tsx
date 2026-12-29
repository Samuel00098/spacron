import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { ChatContextInfo, ChatState, SubagentSummary } from './ChatComposer';
import { formatSubagentElapsed, formatTokenCount } from './secretMask';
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

const SUBAGENT_STATUS: Record<string, string> = {
  starting: 'Starting',
  running: 'Working',
  'needs-input': 'Needs input',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  exited: 'Exited',
  lost: 'Disconnected',
};

function isActiveSubagentStatus(status: string): boolean {
  return status === 'starting' || status === 'running' || status === 'needs-input';
}

export type SubagentTranscriptItem = {
  id: string;
  kind: string;
  text: string;
  toolName?: string;
  toolInput?: string;
  toolOutput?: string;
  toolStatus?: string;
  time?: string;
};

export type SubagentDetail = {
  id: string;
  name: string;
  provider?: string;
  brand?: string | null;
  model?: string | null;
  origin?: 'native' | 'spacron';
  branch?: string | null;
  status: string;
  startedAt?: number;
  completedAt?: number | null;
  assignment: string;
  exitDetail?: string | null;
  output?: string | null;
  question?: string | null;
  items: SubagentTranscriptItem[];
  log: { at: number; kind: string; text: string }[];
  canCancel?: boolean;
  canReply?: boolean;
};

function subagentStatusColor(status: string, t: Theme): string {
  if (status === 'needs-input') return t.warning;
  if (status === 'failed' || status === 'lost') return t.error;
  if (status === 'completed') return t.success;
  return t.textSecondary;
}

function SubagentToolItem({ item, theme: t }: { item: SubagentTranscriptItem; theme: Theme }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={[s.drillItem, { borderColor: t.border, backgroundColor: t.raised }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={s.line}>
        <Ionicons name="terminal-outline" size={14} color={t.textSecondary} />
        <Text numberOfLines={1} style={[s.grow, s.small, { color: t.text, fontWeight: '600' }]}>{item.toolName || 'Tool'}</Text>
        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={t.textMuted} />
      </Pressable>
      {!!(item.toolInput || item.text) && (
        <Text numberOfLines={open ? undefined : 2} selectable style={[s.monoSmall, { color: t.textSecondary }]}>{item.toolInput || item.text}</Text>
      )}
      {open && !!item.toolOutput && (
        <View style={[s.drillOutputBox, { backgroundColor: t.bg, borderColor: t.border }]}>
          <Text selectable style={[s.monoSmall, { color: t.text }]}>{item.toolOutput}</Text>
        </View>
      )}
    </View>
  );
}

export function SubagentsSheet({ subagents, loadDetail, onCancel, onReply, theme: t, onClose }: {
  subagents: SubagentSummary[];
  loadDetail?: (subagentId: string) => Promise<SubagentDetail>;
  onCancel?: (subagentId: string) => Promise<void>;
  onReply?: (subagentId: string, answer: string) => Promise<void>;
  theme: Theme;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SubagentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [replyText, setReplyText] = useState('');
  const [acting, setActing] = useState<'cancel' | 'reply' | null>(null);
  const [now, setNow] = useState(Date.now);
  const loadDetailRef = useRef(loadDetail);
  loadDetailRef.current = loadDetail;

  const summary = selectedId ? subagents.find((entry) => entry.id === selectedId) ?? null : null;
  const activeDetail = detail?.id === selectedId ? detail : null;
  const currentStatus = activeDetail?.status ?? summary?.status ?? '';
  const isActive = isActiveSubagentStatus(currentStatus);

  useEffect(() => {
    if (!selectedId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId || !loadDetailRef.current) {
      setDetail(null);
      setLoading(false);
      return;
    }
    let alive = true;
    let first = true;
    const pull = async () => {
      if (first) setLoading(true);
      try {
        const res = await loadDetailRef.current!(selectedId);
        if (alive) {
          setDetail(res);
          setError('');
        }
      } catch (e) {
        if (alive && first) setError(e instanceof Error ? e.message : 'Could not load sub-agent details.');
      } finally {
        if (alive && first) { setLoading(false); first = false; }
      }
    };
    void pull();
    const timer = setInterval(() => {
      if (isActive) void pull();
    }, 1500);
    return () => { alive = false; clearInterval(timer); };
  }, [selectedId, isActive]);

  const handleCancel = async () => {
    if (!selectedId || !onCancel || acting) return;
    setActing('cancel');
    setError('');
    try {
      await onCancel(selectedId);
      if (loadDetailRef.current) setDetail(await loadDetailRef.current(selectedId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel this sub-agent.');
    } finally {
      setActing(null);
    }
  };

  const handleReply = async () => {
    const trimmed = replyText.trim();
    if (!selectedId || !onReply || !trimmed || acting) return;
    setActing('reply');
    setError('');
    try {
      await onReply(selectedId, trimmed);
      setReplyText('');
      if (loadDetailRef.current) setDetail(await loadDetailRef.current(selectedId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send reply.');
    } finally {
      setActing(null);
    }
  };

  if (selectedId && (summary || activeDetail)) {
    const name = activeDetail?.name ?? summary?.name ?? 'Sub-agent';
    const provider = activeDetail?.provider ?? summary?.provider;
    const brand = activeDetail?.brand ?? summary?.brand;
    const model = activeDetail?.model ?? summary?.model;
    const origin = activeDetail?.origin ?? summary?.origin;
    const branch = activeDetail?.branch ?? summary?.branch;
    const duration = formatSubagentElapsed(activeDetail?.startedAt ?? summary?.startedAt, activeDetail?.completedAt ?? summary?.completedAt, now);
    const assignment = activeDetail?.assignment ?? summary?.task ?? '';
    const exitDetail = activeDetail?.exitDetail ?? summary?.exitDetail;
    const items = activeDetail?.items ?? [];
    const lastAssistant = [...items].reverse().find((it) => it.kind === 'assistant' && it.text.trim())?.text.trim();
    const showOutput = Boolean(activeDetail?.output?.trim() && (!lastAssistant || lastAssistant !== activeDetail.output.trim()));
    const logs = activeDetail?.log ?? [];
    const canCancel = Boolean(onCancel && (activeDetail?.canCancel ?? summary?.canCancel ?? isActive));
    const canReply = Boolean(onReply && (activeDetail?.canReply ?? summary?.canReply ?? currentStatus === 'needs-input'));

    return <Sheet theme={t} onClose={onClose}>
      <ScrollView contentContainerStyle={s.sheet} keyboardShouldPersistTaps="handled" bounces={false}>
        <View style={s.line}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to sub-agents" onPress={() => { setSelectedId(null); setError(''); }}
            hitSlop={8} style={({ pressed }) => [s.backBtn, { backgroundColor: pressed ? t.active : t.pressed }]}>
            <Ionicons name="chevron-back" size={16} color={t.text} />
            <Text style={[s.small, { color: t.text, fontWeight: '600' }]}>Back</Text>
          </Pressable>
          <View style={s.grow} />
          <View style={[s.statusBadge, { backgroundColor: t.raised }]}>
            <Text style={[s.small, { color: subagentStatusColor(currentStatus, t), fontWeight: '600' }]}>{SUBAGENT_STATUS[currentStatus] ?? currentStatus}</Text>
          </View>
        </View>

        <View style={s.agent}>
          <AgentMark brand={brand} name={name} fallback size={24} color={t.text} />
          <View style={[s.grow, { gap: 4 }]}>
            <Text style={[s.title, { color: t.text }]}>{name}</Text>
            <View style={s.metaRow}>
              {provider && provider !== name && <Text style={[s.metaChip, { color: t.textSecondary, backgroundColor: t.raised }]}>{provider}</Text>}
              {!!model && <Text style={[s.metaChip, { color: t.textSecondary, backgroundColor: t.raised }]}>{model}</Text>}
              {!!origin && <Text style={[s.metaChip, { color: t.textSecondary, backgroundColor: t.raised }]}>{origin === 'native' ? 'Native' : 'Spacron'}</Text>}
              {!!branch && <Text style={[s.metaChip, { color: t.textSecondary, backgroundColor: t.raised }]}>{branch}</Text>}
              {!!duration && <Text style={[s.metaChip, { color: t.textSecondary, backgroundColor: t.raised }]}>{duration}</Text>}
            </View>
          </View>
        </View>

        {canCancel && (
          <View style={s.line}>
            <Pressable accessibilityRole="button" disabled={acting !== null} onPress={() => void handleCancel()}
              style={({ pressed }) => [s.drillBtn, { borderColor: t.borderStrong, opacity: acting ? 0.5 : 1 }, pressed && { backgroundColor: t.pressed }]}>
              {acting === 'cancel' ? <ActivityIndicator size="small" color={t.text} /> : <Ionicons name="stop-circle-outline" size={16} color={t.error} />}
              <Text style={[s.small, { color: t.error, fontWeight: '600' }]}>{acting === 'cancel' ? 'Cancelling…' : 'Cancel sub-agent'}</Text>
            </Pressable>
          </View>
        )}

        {!!error && <Text accessibilityRole="alert" style={[s.small, { color: t.error }]}>{error}</Text>}

        {!!assignment.trim() && (
          <View style={s.drillSection}>
            <Text style={[s.drillHeading, { color: t.textMuted }]}>ASSIGNMENT</Text>
            <Text selectable style={[s.small, { color: t.text }]}>{assignment}</Text>
          </View>
        )}

        {!!exitDetail && (
          <View style={s.drillSection}>
            <Text style={[s.drillHeading, { color: t.textMuted }]}>STATUS DETAIL</Text>
            <Text selectable style={[s.small, { color: t.textSecondary }]}>{exitDetail}</Text>
          </View>
        )}

        {loading && !activeDetail && (
          <View style={s.line}>
            <ActivityIndicator size="small" color={t.textSecondary} />
            <Text style={[s.small, { color: t.textSecondary }]}>Loading inspector…</Text>
          </View>
        )}

        {items.length > 0 && (
          <View style={s.drillSection}>
            <Text style={[s.drillHeading, { color: t.textMuted }]}>TRANSCRIPT ({items.length})</Text>
            <View style={{ gap: 8 }}>
              {items.map((item, idx) => item.kind === 'tool'
                ? <SubagentToolItem key={item.id || idx} item={item} theme={t} />
                : <View key={item.id || idx} style={[s.drillItem, { borderColor: t.border, backgroundColor: t.raised }]}>
                    <View style={s.line}>
                      <Text style={[s.drillRole, { color: t.textSecondary }]}>
                        {item.kind === 'assistant' ? name : item.kind === 'user' ? 'Prompt' : item.kind}
                      </Text>
                      <View style={s.grow} />
                      {!!item.time && <Text style={{ fontSize: 11, color: t.textMuted }}>{new Date(item.time).toLocaleTimeString()}</Text>}
                    </View>
                    <Text selectable style={[s.small, { color: t.text }]}>{item.text}</Text>
                  </View>)}
            </View>
          </View>
        )}

        {showOutput && activeDetail?.output && (
          <View style={s.drillSection}>
            <Text style={[s.drillHeading, { color: t.textMuted }]}>OUTPUT</Text>
            <View style={[s.drillOutputBox, { backgroundColor: t.bg, borderColor: t.border }]}>
              <Text selectable style={[s.monoSmall, { color: t.text }]}>{activeDetail.output}</Text>
            </View>
          </View>
        )}

        {logs.length > 0 && (
          <View style={s.drillSection}>
            <Text style={[s.drillHeading, { color: t.textMuted }]}>ACTIVITY TIMELINE ({logs.length})</Text>
            <View style={{ gap: 6 }}>
              {logs.map((entry, idx) => (
                <View key={`${entry.at}-${idx}`} style={s.logRow}>
                  <Text style={{ fontSize: 11, color: t.textMuted, minWidth: 56 }}>{new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</Text>
                  <Text style={[s.grow, s.small, { color: t.textSecondary }]}>{entry.text || entry.kind}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {!loading && !items.length && !showOutput && !logs.length && (
          <Text style={[s.small, { color: t.textSecondary }]}>
            {isActive ? 'Waiting for sub-agent output…' : 'No transcript or activity was recorded for this sub-agent.'}
          </Text>
        )}

        {canReply && (
          <View style={[s.drillSection, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, paddingTop: 10 }]}>
            <Text style={[s.small, { color: t.warning, fontWeight: '600' }]}>{activeDetail?.question || summary?.question || 'This sub-agent needs an answer.'}</Text>
            <View style={s.line}>
              <TextInput
                value={replyText}
                onChangeText={setReplyText}
                placeholder="Type a reply…"
                placeholderTextColor={t.textMuted}
                editable={acting === null}
                style={[s.grow, s.replyInput, { color: t.text, backgroundColor: t.raised, borderColor: t.border }]}
              />
              <Pressable accessibilityRole="button" disabled={!replyText.trim() || acting !== null} onPress={() => void handleReply()}
                style={({ pressed }) => [s.replySend, { backgroundColor: t.accent, opacity: !replyText.trim() || acting !== null ? 0.5 : pressed ? 0.8 : 1 }]}>
                <Text style={[s.small, { color: t.onAccent, fontWeight: '600' }]}>{acting === 'reply' ? 'Sending…' : 'Send'}</Text>
              </Pressable>
            </View>
          </View>
        )}
      </ScrollView>
    </Sheet>;
  }

  return <Sheet theme={t} onClose={onClose}>
    <ScrollView contentContainerStyle={s.sheet} bounces={false}>
      <Text style={[s.title, { color: t.text }]}>Sub-agents</Text>
      {!subagents.length && <Text style={{ color: t.textSecondary }}>No sub-agents in this chat yet.</Text>}
      {subagents.map((agent) => {
        const duration = formatSubagentElapsed(agent.startedAt, agent.completedAt);
        const inspectable = Boolean(loadDetail);
        return <Pressable key={agent.id} accessibilityRole={inspectable ? 'button' : undefined} disabled={!inspectable}
          onPress={() => { setError(''); setSelectedId(agent.id); }}
          style={({ pressed }) => [s.agent, s.agentRow, pressed && { backgroundColor: t.pressed }]}>
          <AgentMark brand={agent.brand} name={agent.name} fallback size={20} color={t.text} />
          <View style={[s.grow, { gap: 3 }]}>
            <View style={s.line}>
              <Text numberOfLines={1} style={[s.grow, s.name, { color: t.text }]}>{[agent.name, agent.model].filter(Boolean).join(' · ')}</Text>
              <Text style={[s.small, { color: subagentStatusColor(agent.status, t), fontWeight: '600' }]}>{SUBAGENT_STATUS[agent.status] ?? agent.status}</Text>
            </View>
            {!!agent.task && <Text numberOfLines={2} style={[s.small, { color: t.textSecondary }]}>{agent.task}</Text>}
            <View style={s.metaRow}>
              {!!agent.origin && <Text style={{ fontSize: 11, color: t.textMuted }}>{agent.origin === 'native' ? 'Native' : 'Spacron'}</Text>}
              {!!agent.branch && <Text style={{ fontSize: 11, color: t.textMuted }}>· {agent.branch}</Text>}
              {!!duration && <Text style={{ fontSize: 11, color: t.textMuted }}>· {duration}</Text>}
              {!!agent.logCount && <Text style={{ fontSize: 11, color: t.textMuted }}>· {agent.logCount} events</Text>}
            </View>
          </View>
          {inspectable && <Ionicons name="chevron-forward" size={16} color={t.textMuted} style={{ marginTop: 3 }} />}
        </Pressable>;
      })}
    </ScrollView>
  </Sheet>;
}

/** High-context warning / background compaction status strip above the composer. */
export function ContextBanner({ context, busy, onCompact, onCancelCompact, onInspect, theme: t }: {
  context: ChatContextInfo;
  busy: boolean;
  onCompact: () => void;
  onCancelCompact: () => void;
  onInspect: () => void;
  theme: Theme;
}) {
  const high = context.percent != null && context.percent >= 75;
  const activeCompact = context.compactStatus === 'running' || context.compactStatus === 'queued';
  if (!high && !activeCompact) return null;
  const critical = (context.percent ?? 0) >= 90;
  const accent = context.compactStatus === 'running' || context.compactStatus === 'queued'
    ? t.text
    : critical ? t.error : t.warning;
  const label = context.compactStatus === 'running'
    ? 'Compacting context in background…'
    : context.compactStatus === 'queued'
      ? 'Compaction queued for after this turn'
      : context.used != null && context.window != null
        ? `${context.percent}% context (${formatTokenCount(context.used)} / ${formatTokenCount(context.window)})`
        : `${context.percent}% context used`;

  return (
    <View style={[s.ctxBanner, { backgroundColor: t.card, borderColor: critical && !activeCompact ? t.error : t.border }]}>
      <Pressable accessibilityRole="button" onPress={onInspect} style={[s.grow, s.line]}>
        {context.compactStatus === 'running'
          ? <ActivityIndicator size="small" color={accent} />
          : <Ionicons name={activeCompact ? 'layers-outline' : 'warning-outline'} size={15} color={accent} />}
        <Text numberOfLines={1} style={[s.grow, s.small, { color: t.text, fontWeight: '500' }]}>{label}</Text>
      </Pressable>
      {context.compactStatus === 'queued' ? (
        <Pressable accessibilityRole="button" onPress={onCancelCompact}
          style={({ pressed }) => [s.view, { backgroundColor: pressed ? t.active : t.pressed }]}>
          <Text style={{ color: t.text, fontSize: 12, fontWeight: '600' }}>Cancel</Text>
        </Pressable>
      ) : context.canCompact && context.compactStatus !== 'running' ? (
        <Pressable accessibilityRole="button" onPress={onCompact}
          style={({ pressed }) => [s.view, { backgroundColor: pressed ? t.active : t.pressed }]}>
          <Text style={{ color: t.text, fontSize: 12, fontWeight: '600' }}>{busy ? 'Queue compact' : 'Compact'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Context token usage & background compaction sheet. */
export function ContextSheet({ context, busy, agentLabel, modelLabel, onCompact, onCancelCompact, theme: t, onClose }: {
  context: ChatContextInfo;
  busy: boolean;
  agentLabel?: string;
  modelLabel?: string | null;
  onCompact: () => Promise<void>;
  onCancelCompact: () => Promise<void>;
  theme: Theme;
  onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const pct = Math.max(0, Math.min(100, context.percent ?? 0));
  const barColor = pct >= 90 ? t.error : pct >= 75 ? t.warning : t.accent;
  const run = async (work: () => Promise<void>) => {
    if (working) return;
    setWorking(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not update compaction.'); }
    finally { setWorking(false); }
  };

  return (
    <Sheet theme={t} onClose={onClose}>
      <ScrollView contentContainerStyle={s.sheet} bounces={false}>
        <View style={s.line}>
          <Text style={[s.title, s.grow, { color: t.text }]}>Context tokens</Text>
          {!!(modelLabel || agentLabel) && (
            <Text numberOfLines={1} style={[s.small, { color: t.textSecondary, maxWidth: '50%' }]}>{modelLabel || agentLabel}</Text>
          )}
        </View>
        {context.used != null ? (
          <View style={{ gap: 8 }}>
            <View style={s.line}>
              <Text style={{ fontSize: 22, fontWeight: '700', color: t.text }}>
                {formatTokenCount(context.used)}
                {context.window != null && <Text style={{ fontSize: 15, fontWeight: '500', color: t.textSecondary }}> / {formatTokenCount(context.window)}</Text>}
              </Text>
              <View style={s.grow} />
              {context.percent != null && (
                <Text style={[s.small, { color: pct >= 90 ? t.error : pct >= 75 ? t.warning : t.textSecondary, fontWeight: '700' }]}>
                  {context.percent}% used
                </Text>
              )}
            </View>
            {context.window != null && (
              <View style={[s.ctxTrack, { backgroundColor: t.raised }]}>
                <View style={[s.ctxFill, { width: `${Math.max(pct > 0 ? 2 : 0, pct)}%`, backgroundColor: barColor }]} />
              </View>
            )}
          </View>
        ) : (
          <Text style={[s.small, { color: t.textSecondary }]}>Token usage has not been reported by this agent yet.</Text>
        )}

        <View style={[s.ctxCard, { backgroundColor: t.raised, borderColor: t.border }]}>
          <Text style={[s.name, { color: t.text }]}>Background compact</Text>
          <Text style={[s.small, { color: t.textSecondary }]}>
            {context.compactStatus === 'running'
              ? 'Compacting conversation history in the background without blocking your chat…'
              : context.compactStatus === 'queued'
                ? 'Queued to compact automatically once the current turn finishes.'
                : context.compactStatus === 'done'
                  ? `Last compacted${context.compactSavings ? ` (${context.compactSavings})` : ''}.`
                  : context.compactStatus === 'failed'
                    ? (context.compactError || 'Last compaction failed.')
                    : busy
                      ? 'Queue compaction to run automatically as soon as this turn finishes.'
                      : 'Trim conversation history in the background to free context window space.'}
          </Text>
          {!!error && <Text accessibilityRole="alert" style={[s.small, { color: t.error }]}>{error}</Text>}
          {context.compactStatus === 'queued' ? (
            <Pressable accessibilityRole="button" disabled={working} onPress={() => void run(onCancelCompact)}
              style={({ pressed }) => [s.drillBtn, { borderColor: t.borderStrong, alignSelf: 'flex-start' }, pressed && { backgroundColor: t.pressed }]}>
              <Text style={[s.small, { color: t.text, fontWeight: '600' }]}>Cancel queued compact</Text>
            </Pressable>
          ) : context.canCompact ? (
            <Pressable accessibilityRole="button" disabled={working || context.compactStatus === 'running'} onPress={() => void run(onCompact)}
              style={({ pressed }) => [s.replySend, { backgroundColor: t.accent, alignSelf: 'flex-start', opacity: working || context.compactStatus === 'running' ? 0.5 : pressed ? 0.8 : 1 }]}>
              <Text style={[s.small, { color: t.onAccent, fontWeight: '600' }]}>
                {context.compactStatus === 'running' ? 'Compacting…' : busy ? 'Queue compact' : 'Compact now'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </Sheet>
  );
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
  agentRow: { paddingVertical: 8, paddingHorizontal: 8, borderRadius: 12 },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 34, paddingHorizontal: 10, borderRadius: 10 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  metaChip: { fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  drillSection: { gap: 6 },
  drillHeading: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  drillItem: { padding: 10, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, gap: 6 },
  drillRole: { fontSize: 12, fontWeight: '600', textTransform: 'capitalize' },
  drillOutputBox: { padding: 8, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth },
  monoSmall: { fontFamily: MONO_FONT, fontSize: 11.5, lineHeight: 16 },
  logRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  drillBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1 },
  replyInput: { minHeight: 40, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, fontSize: 14 },
  replySend: { minHeight: 40, paddingHorizontal: 14, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  ctxBanner: { width: '100%', maxWidth: 780, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 8 },
  ctxTrack: { height: 8, borderRadius: 999, overflow: 'hidden' },
  ctxFill: { height: 8, borderRadius: 999 },
  ctxCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14, gap: 10 },
});
