import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { WebView } from 'react-native-webview';
import type { GatewayClient } from './client';
import type { ProjectEntry } from './projectFilter';
import type { Theme } from './theme';
import { statusTone, type StatusTone } from './chatStatus';
import { AgentMark } from './BrandIcons';
import { Reply } from './Reply';
import { QuestionCard, type ChatAsk } from './QuestionCard';
import ChatComposer, { type ChatModel, type ChatState, type QueuedItem } from './ChatComposer';
import { ChangedFilesModal, TurnChangesStrip, type ChangedFileEntry, type ChangedFileSummary } from './ChangedFilesModal';
import { ImageLightbox } from './ImageLightbox';
import { buildVisualDocument } from './VisualCard';
import { newestFirst, reconcileRows, stableValue } from './threadRows';
import { panelHistory } from './panelHistory';
import { visibleUserMessage } from './messageFormat';
import { reportReply } from './legal';
import {
  arenaRunSummary,
  competitorLabel,
  formatArenaDuration,
  formatArenaMoney,
  formatArenaTimestamp,
  hasDuplicateSlots,
  type ArenaAgentOption,
  type ArenaCompetitorView,
  type ArenaPlacement,
  type ArenaRunView,
  type ArenaSlotDraft,
} from './arenaUtils';

type ChatMessage = {
  pastQuestions?: string[];
  images?: string[];
  visuals?: Record<string, string>;
  changes?: ChangedFileSummary[];
  calls?: ChatMessage[];
  id: string;
  kind: 'user' | 'assistant' | 'divider' | 'activity';
  text: string;
  author?: string;
  status?: 'running' | 'done' | 'error';
};

type ArenaFileResult =
  | { kind: 'folder'; entries: { name: string; folder: boolean }[] }
  | { kind: 'text'; text: string }
  | { kind: 'image'; uri: string };

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function Sep({ theme: t }: { theme: Theme }) {
  return <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 14, right: 14, height: StyleSheet.hairlineWidth, backgroundColor: t.border }} />;
}

function ArenaToolStrip({ calls, theme: t }: { calls: ChatMessage[]; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const running = calls.some((c) => c.status === 'running');
  const errors = calls.filter((c) => c.status === 'error').length;
  const summary = calls.length === 1
    ? calls[0].text
    : `${calls.length} actions${errors ? ` · ${errors} failed` : ''}`;
  return (
    <View style={{ backgroundColor: t.card, borderRadius: 12, borderWidth: 1, borderColor: t.border, padding: 12, gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        {running && <ActivityIndicator size="small" color={t.textSecondary} />}
        <Text numberOfLines={open ? undefined : 2} style={{ flex: 1, fontSize: 13, color: errors ? t.error : t.textSecondary }}>
          {summary}
        </Text>
        {calls.length > 1 && <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={t.textSecondary} />}
      </Pressable>
      {open && calls.length > 1 && calls.map((call) => (
        <Text selectable key={call.id} style={{ fontSize: 12.5, color: call.status === 'error' ? t.error : t.textSecondary }}>
          {call.status} · {call.text}
        </Text>
      ))}
    </View>
  );
}

/** Run history list for Agent Arena, rendered inside the Chats tab stage. */
export function ArenaList({
  theme: t,
  runs,
  loading,
  error,
  canCreate,
  activeRunId,
  splitLayout,
  hPad,
  topInset,
  bottomInset,
  onRefresh,
  onNewRun,
  onOpenRun,
  onDeleteRun,
}: {
  theme: Theme;
  runs: ArenaRunView[];
  loading: boolean;
  error: string | null;
  canCreate: boolean;
  activeRunId?: string | null;
  splitLayout: boolean;
  hPad: number;
  topInset: number;
  bottomInset: number;
  onRefresh?: () => void;
  onNewRun: () => void;
  onOpenRun: (run: ArenaRunView) => void;
  onDeleteRun?: (run: ArenaRunView) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const toneColor: Record<StatusTone, string> = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };
  const toneTint: Record<StatusTone, string> = { ok: t.successTint, warn: t.warningTint, bad: t.errorTint, idle: 'transparent' };

  return (
    <FlatList
      style={s.body}
      data={runs}
      keyExtractor={(run) => run.id}
      refreshControl={onRefresh ? <RefreshControl refreshing={loading} onRefresh={onRefresh} /> : undefined}
      contentContainerStyle={{ paddingHorizontal: hPad, paddingTop: topInset, paddingBottom: bottomInset }}
      ItemSeparatorComponent={() => <View style={s.cardGap} />}
      ListHeaderComponent={(
        <View style={{ marginBottom: 12, gap: 10 }}>
          {canCreate && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New Arena run"
              onPress={onNewRun}
              style={({ pressed }) => [s.card, s.newRunBanner, pressed && { backgroundColor: t.raised }]}
            >
              <View style={s.tile}>
                <Ionicons name="trophy-outline" size={20} color={t.text} />
              </View>
              <View style={s.rowCopy}>
                <Text style={s.itemTitle}>New Arena run</Text>
                <Text numberOfLines={1} style={s.muted}>Compare agents and models side by side</Text>
              </View>
              <View style={s.addPill}>
                <Ionicons name="add" size={18} color={t.onAccent} />
              </View>
            </Pressable>
          )}
          {!!error && <Text accessibilityRole="alert" style={[s.muted, { color: t.error, paddingHorizontal: 4 }]}>{error}</Text>}
        </View>
      )}
      ListEmptyComponent={
        loading ? (
          <View style={[s.card, s.emptyCard]}>
            <ActivityIndicator size="small" color={t.textSecondary} />
            <Text style={s.muted}>Loading Arena runs…</Text>
          </View>
        ) : (
          <View style={[s.card, s.emptyCard]}>
            <View style={s.tile}>
              <Ionicons name="trophy-outline" size={22} color={t.text} />
            </View>
            <Text style={s.itemTitle}>Agent Arena</Text>
            <Text style={s.muted}>
              Run two or more agents on the same task in isolated folders, compare their replies and outputs anonymously, then reveal who won.
            </Text>
            {canCreate && (
              <Pressable
                accessibilityRole="button"
                onPress={onNewRun}
                style={({ pressed }) => [s.btn, s.btnPrimary, pressed && { opacity: 0.78 }]}
              >
                <Text style={[s.btnText, { color: t.onAccent }]}>Start Arena run</Text>
              </Pressable>
            )}
          </View>
        )
      }
      renderItem={({ item }) => {
        const summary = arenaRunSummary(item);
        const quiet = summary.tone === 'idle';
        const selected = splitLayout && activeRunId === item.id;
        return (
          <Pressable
            accessibilityRole="button"
            onPress={() => onOpenRun(item)}
            style={({ pressed }) => [
              s.card,
              s.runCard,
              selected && { backgroundColor: t.active, borderColor: t.borderStrong },
              pressed && { backgroundColor: t.raised },
            ]}
          >
            <View style={s.runTopRow}>
              <View style={s.tile}>
                <Ionicons name="trophy-outline" size={19} color={summary.runningCount > 0 ? t.success : t.textSecondary} />
              </View>
              <View style={s.itemCopy}>
                <Text numberOfLines={2} style={s.itemTitle}>{item.task}</Text>
                <View style={s.metaLine}>
                  <Text numberOfLines={1} style={s.muted}>
                    {item.competitors.length} {item.competitors.length === 1 ? 'competitor' : 'competitors'}
                    {item.createdAt ? ` · ${formatArenaTimestamp(item.createdAt)}` : ''}
                  </Text>
                  {quiet && (
                    <>
                      <Text style={s.metaDot}>·</Text>
                      <View style={s.quietStatus}>
                        <View style={[s.dot, { backgroundColor: t.textMuted }]} />
                        <Text style={s.quietStatusText}>{summary.status}</Text>
                      </View>
                    </>
                  )}
                </View>
                {!quiet && (
                  <View style={[s.badge, { backgroundColor: toneTint[summary.tone] }]}>
                    <View style={[s.dot, { backgroundColor: toneColor[summary.tone] }]} />
                    <Text style={[s.badgeText, { color: toneColor[summary.tone] }]}>{summary.status}</Text>
                  </View>
                )}
              </View>
              {onDeleteRun && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Delete Arena run"
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation();
                    Alert.alert('Delete Arena run?', 'This removes the run and its competitor chats from Spacron.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => onDeleteRun(item) },
                    ]);
                  }}
                  style={({ pressed }) => [s.iconBtn, pressed && { backgroundColor: t.active }]}
                >
                  <Ionicons name="trash-outline" size={17} color={t.textSecondary} />
                </Pressable>
              )}
              <Ionicons name="chevron-forward" size={15} color={t.textMuted} />
            </View>
            <View style={s.runChipRow}>
              {item.competitors.map((comp) => {
                const cTone = comp.error ? 'bad' : statusTone(comp.phase);
                return (
                  <View key={comp.chatId ?? `c-${comp.index}`} style={s.compMiniChip}>
                    <View style={[s.dot, { backgroundColor: toneColor[cTone] }]} />
                    <Text numberOfLines={1} style={s.compMiniText}>Competitor {comp.index}</Text>
                    <Text style={s.compMiniTime}>{formatArenaDuration(comp.elapsedMs)}</Text>
                  </View>
                );
              })}
            </View>
          </Pressable>
        );
      }}
    />
  );
}

/** Modal form for launching a new Agent Arena run, styled with Spacron bento cards. */
export function ArenaSetupModal({
  visible,
  theme: t,
  agents,
  projects,
  selectedProjectId,
  client,
  preview,
  hPad,
  onClose,
  onStarted,
}: {
  visible: boolean;
  theme: Theme;
  agents: ArenaAgentOption[];
  projects: ProjectEntry[];
  selectedProjectId: string | null;
  client: GatewayClient | null;
  preview: boolean;
  hPad: number;
  onClose: () => void;
  onStarted: (run: ArenaRunView) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const [task, setTask] = useState('');
  const [placement, setPlacement] = useState<ArenaPlacement>('empty');
  const [projectId, setProjectId] = useState<string | null>(selectedProjectId);
  const [slots, setSlots] = useState<ArenaSlotDraft[]>([
    { id: 1, command: '', name: '' },
    { id: 2, command: '', name: '' },
  ]);
  const nextId = useRef(3);
  const [confirmed, setConfirmed] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState('');
  const [modelsByCommand, setModelsByCommand] = useState<Record<string, ChatModel[] | 'loading'>>({});
  const [picker, setPicker] = useState<
    | { kind: 'project' }
    | { kind: 'agent'; slotId: number }
    | { kind: 'model'; slotId: number }
    | { kind: 'effort'; slotId: number }
    | null
  >(null);

  useEffect(() => {
    if (!visible) return;
    setError('');
    setConfirmed(false);
    setProjectId((cur) => cur ?? selectedProjectId ?? projects[0]?.id ?? null);
  }, [visible, selectedProjectId, projects]);

  const loadModels = useCallback(async (command: string) => {
    if (!command) return;
    setModelsByCommand((prev) => (prev[command] ? prev : { ...prev, [command]: 'loading' }));
    if (preview) {
      const sample: ChatModel[] = command === 'claude'
        ? [
            { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
            { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', efforts: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
          ]
        : [
            { id: 'gpt-5.4', label: 'GPT-5.4', efforts: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
            { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', efforts: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
          ];
      setModelsByCommand((prev) => ({ ...prev, [command]: sample }));
      return;
    }
    if (!client) {
      setModelsByCommand((prev) => ({ ...prev, [command]: [] }));
      return;
    }
    try {
      const res = await client.call<{ models: ChatModel[] }>('arena.models', { command }, 65_000);
      setModelsByCommand((prev) => ({ ...prev, [command]: Array.isArray(res.models) ? res.models : [] }));
    } catch {
      setModelsByCommand((prev) => ({ ...prev, [command]: [] }));
    }
  }, [client, preview]);

  const updateSlots = (next: ArenaSlotDraft[]) => {
    setSlots(next);
    setConfirmed(false);
    setError('');
  };

  const duplicate = hasDuplicateSlots(slots);
  const allChosen = slots.length >= 2 && slots.every((slot) => Boolean(slot.command));
  const needsProject = placement !== 'empty';
  const chosenProject = projects.find((p) => p.id === projectId) ?? projects[0] ?? null;
  const canLaunch = !launching && confirmed && !duplicate && allChosen && Boolean(task.trim()) && (!needsProject || Boolean(chosenProject));

  const launch = async () => {
    if (!canLaunch) return;
    setLaunching(true);
    setError('');
    try {
      if (preview) {
        const now = Date.now();
        const run: ArenaRunView = {
          id: `sample-arena-${now}`,
          task: task.trim(),
          createdAt: now,
          competitors: slots.map((slot, idx) => ({
            index: idx + 1,
            chatId: `sample-arena-${now}-${idx + 1}`,
            command: slot.command,
            name: slot.name,
            brand: slot.brand,
            model: slot.model || null,
            effort: slot.effort || null,
            worktreePath: null,
            branch: null,
            hasFiles: false,
            error: null,
            running: false,
            phase: 'Idle',
            elapsedMs: 18_000,
            since: null,
            cost: { amount: 0.02, currency: 'USD' },
            estimatedUsd: 0.02,
            tokens: 4800,
            latestReply: 'Sample Arena run reply. Pair with Spacron desktop to run real competing agents.',
          })),
        };
        setTask('');
        setSlots([{ id: 1, command: '', name: '' }, { id: 2, command: '', name: '' }]);
        setConfirmed(false);
        onStarted(run);
        return;
      }
      if (!client) throw new Error('Connect to Spacron desktop first.');
      const res = await client.call<{ run: ArenaRunView }>('arena.start', {
        task: task.trim(),
        placement,
        projectId: needsProject ? chosenProject?.id : undefined,
        confirmed: true,
        agents: slots.map((slot) => ({
          command: slot.command,
          name: slot.name,
          ...(slot.model ? { model: slot.model } : {}),
          ...(slot.effort ? { effort: slot.effort } : {}),
        })),
      }, 65_000);
      setTask('');
      setSlots([{ id: 1, command: '', name: '' }, { id: 2, command: '', name: '' }]);
      setConfirmed(false);
      onStarted(res.run);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start Arena run.');
    } finally {
      setLaunching(false);
    }
  };

  const pickerSlot = picker && 'slotId' in picker ? slots.find((slot) => slot.id === picker.slotId) : undefined;
  const pickerModels = pickerSlot?.command ? modelsByCommand[pickerSlot.command] : undefined;
  const pickerModelObj = Array.isArray(pickerModels)
    ? pickerModels.find((m) => (pickerSlot?.model ? m.id === pickerSlot.model : false)) ?? pickerModels[0]
    : undefined;

  const placements: { value: ArenaPlacement; title: string; detail: string; disabled?: boolean }[] = [
    { value: 'empty', title: 'Empty folders', detail: 'Start fresh under Spacron Arena. No Git required.' },
    { value: 'copy', title: 'Copy project', detail: 'Copy project files without Git, .env or dependencies.', disabled: projects.length === 0 },
    { value: 'git', title: 'Git worktrees', detail: 'Start each competitor from the current Git commit.', disabled: projects.length === 0 },
  ];

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => { if (!launching) onClose(); }} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={s.root}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[s.header, { paddingHorizontal: hPad }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Arena setup"
              disabled={launching}
              onPress={onClose}
              style={s.tile}
              hitSlop={6}
            >
              <Ionicons name="arrow-back" size={22} color={t.text} />
            </Pressable>
            <View style={s.rowCopy}>
              <Text style={s.threadTitle}>New Arena run</Text>
              <Text style={s.muted}>Competitors stay anonymous until you reveal them</Text>
            </View>
          </View>

          <ScrollView
            style={s.body}
            contentContainerStyle={{ paddingHorizontal: hPad, paddingBottom: 36 }}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={s.section}>SHARED TASK</Text>
            <View style={[s.card, { padding: 12 }]}>
              <TextInput
                accessibilityLabel="Shared task"
                value={task}
                onChangeText={(value) => { setTask(value); setConfirmed(false); }}
                placeholder="What should every competitor build or solve?"
                placeholderTextColor={t.textMuted}
                multiline
                editable={!launching}
                maxLength={4000}
                style={s.taskInput}
              />
            </View>

            <Text style={[s.section, s.nextSection]}>WORKSPACE</Text>
            <View style={s.card}>
              {placements.map((opt, idx) => (
                <Pressable
                  key={opt.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: placement === opt.value, disabled: opt.disabled || launching }}
                  disabled={opt.disabled || launching}
                  onPress={() => { setPlacement(opt.value); setConfirmed(false); }}
                  style={({ pressed }) => [s.line, opt.disabled && { opacity: 0.4 }, pressed && { backgroundColor: t.pressed }]}
                >
                  {idx > 0 && <Sep theme={t} />}
                  <View style={s.rowCopy}>
                    <Text style={s.title}>{opt.title}</Text>
                    <Text style={s.muted}>{opt.detail}</Text>
                  </View>
                  {placement === opt.value && <Ionicons name="checkmark" size={19} color={t.text} />}
                </Pressable>
              ))}
              {needsProject && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Choose source project"
                  disabled={launching || projects.length === 0}
                  onPress={() => setPicker({ kind: 'project' })}
                  style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                >
                  <Sep theme={t} />
                  <Ionicons name="folder-open-outline" size={18} color={t.textSecondary} />
                  <View style={s.rowCopy}>
                    <Text style={s.title}>Source project</Text>
                    <Text numberOfLines={1} style={s.muted}>{chosenProject?.name ?? 'Choose a project'}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={t.textMuted} />
                </Pressable>
              )}
            </View>

            <View style={[s.sectionRow, s.nextSection]}>
              <Text style={[s.section, { marginBottom: 0 }]}>COMPETITORS</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add competitor"
                disabled={launching || slots.length >= 6}
                onPress={() => updateSlots([...slots, { id: nextId.current++, command: '', name: '' }])}
                style={({ pressed }) => [s.smallPill, (launching || slots.length >= 6) && { opacity: 0.45 }, pressed && { opacity: 0.7 }]}
              >
                <Ionicons name="add" size={15} color={t.text} />
                <Text style={s.smallPillText}>Add</Text>
              </Pressable>
            </View>

            <View style={{ gap: 10 }}>
              {slots.map((slot, idx) => {
                const modelsState = slot.command ? modelsByCommand[slot.command] : undefined;
                const modelList = Array.isArray(modelsState) ? modelsState : [];
                const activeModel = modelList.find((m) => (slot.model ? m.id === slot.model : false)) ?? modelList[0];
                const efforts = activeModel?.efforts ?? [];
                const modelText = !slot.command
                  ? 'Choose an agent first'
                  : modelsState === 'loading'
                    ? 'Loading models…'
                    : slot.model
                      ? (modelList.find((m) => m.id === slot.model)?.label ?? slot.model)
                      : 'CLI default';
                const effortText = !slot.command
                  ? 'Automatic'
                  : efforts.length === 0
                    ? 'Automatic'
                    : slot.effort
                      ? (efforts.find((e) => e.id === slot.effort)?.label ?? slot.effort)
                      : 'Default';

                return (
                  <View key={slot.id} style={s.card}>
                    <View style={s.slotHead}>
                      <Text style={s.slotTitle}>Competitor {idx + 1}</Text>
                      {slots.length > 2 && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Remove competitor ${idx + 1}`}
                          disabled={launching}
                          onPress={() => updateSlots(slots.filter((item) => item.id !== slot.id))}
                          hitSlop={8}
                        >
                          <Text style={[s.muted, { color: t.error }]}>Remove</Text>
                        </Pressable>
                      )}
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      disabled={launching}
                      onPress={() => setPicker({ kind: 'agent', slotId: slot.id })}
                      style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                    >
                      <Sep theme={t} />
                      {slot.command ? (
                        <AgentMark brand={slot.brand ?? slot.command} name={slot.name} size={19} color={t.text} fallback />
                      ) : (
                        <Ionicons name="sparkles-outline" size={18} color={t.textSecondary} />
                      )}
                      <View style={s.rowCopy}>
                        <Text style={s.fieldLabel}>Agent</Text>
                        <Text numberOfLines={1} style={slot.command ? s.title : s.muted}>
                          {slot.command ? slot.name : 'Choose agent'}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={t.textMuted} />
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      disabled={launching || !slot.command || modelsState === 'loading' || modelList.length === 0}
                      onPress={() => setPicker({ kind: 'model', slotId: slot.id })}
                      style={({ pressed }) => [
                        s.line,
                        (!slot.command || modelList.length === 0) && { opacity: 0.55 },
                        pressed && { backgroundColor: t.pressed },
                      ]}
                    >
                      <Sep theme={t} />
                      <Ionicons name="cube-outline" size={18} color={t.textSecondary} />
                      <View style={s.rowCopy}>
                        <Text style={s.fieldLabel}>Model</Text>
                        <Text numberOfLines={1} style={s.muted}>{modelText}</Text>
                      </View>
                      {modelsState === 'loading' ? (
                        <ActivityIndicator size="small" color={t.textSecondary} />
                      ) : (
                        <Ionicons name="chevron-forward" size={16} color={t.textMuted} />
                      )}
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      disabled={launching || efforts.length === 0}
                      onPress={() => setPicker({ kind: 'effort', slotId: slot.id })}
                      style={({ pressed }) => [
                        s.line,
                        efforts.length === 0 && { opacity: 0.55 },
                        pressed && { backgroundColor: t.pressed },
                      ]}
                    >
                      <Sep theme={t} />
                      <Ionicons name="options-outline" size={18} color={t.textSecondary} />
                      <View style={s.rowCopy}>
                        <Text style={s.fieldLabel}>Reasoning</Text>
                        <Text numberOfLines={1} style={s.muted}>{effortText}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={t.textMuted} />
                    </Pressable>
                  </View>
                );
              })}
            </View>

            {duplicate && (
              <Text accessibilityRole="alert" style={[s.muted, { color: t.error, marginTop: 10, paddingHorizontal: 4 }]}>
                Choose a different agent, model, or reasoning level for each competitor.
              </Text>
            )}

            <Text style={[s.section, s.nextSection]}>CONFIRMATION</Text>
            <View style={s.card}>
              <View style={s.line}>
                <View style={s.rowCopy}>
                  <Text style={s.title}>Launch isolated competitors</Text>
                  <Text style={s.muted}>
                    Each competitor runs in its own {placement === 'git' ? 'Git worktree' : 'Arena folder'}. Model usage may incur charges.
                  </Text>
                </View>
                <Switch
                  accessibilityLabel="Confirm launching Arena run"
                  disabled={launching}
                  value={confirmed}
                  onValueChange={setConfirmed}
                  trackColor={{ true: t.success, false: t.raised }}
                />
              </View>
            </View>

            {!!error && (
              <Text accessibilityRole="alert" style={[s.muted, { color: t.error, marginTop: 10, paddingHorizontal: 4 }]}>
                {error}
              </Text>
            )}

            <Pressable
              accessibilityRole="button"
              disabled={!canLaunch}
              onPress={() => void launch()}
              style={({ pressed }) => [
                s.btn,
                s.btnPrimary,
                { marginTop: 18, opacity: canLaunch ? (pressed ? 0.78 : 1) : 0.42 },
              ]}
            >
              {launching ? (
                <ActivityIndicator size="small" color={t.onAccent} />
              ) : (
                <Text style={[s.btnText, { color: t.onAccent }]}>Start arena</Text>
              )}
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>

        <Modal visible={picker !== null} animationType="slide" onRequestClose={() => setPicker(null)} supportedOrientations={['portrait', 'landscape']}>
          <SafeAreaView style={s.root}>
            <View style={[s.header, { paddingHorizontal: hPad }]}>
              <Pressable accessibilityRole="button" accessibilityLabel="Close picker" onPress={() => setPicker(null)} style={s.tile} hitSlop={6}>
                <Ionicons name="arrow-back" size={22} color={t.text} />
              </Pressable>
              <Text style={[s.threadTitle, s.rowCopy]}>
                {picker?.kind === 'project' ? 'Choose project' : picker?.kind === 'agent' ? 'Choose agent' : picker?.kind === 'model' ? 'Choose model' : 'Choose reasoning'}
              </Text>
            </View>
            <ScrollView style={s.body} contentContainerStyle={{ paddingHorizontal: hPad, paddingBottom: 32 }}>
              <View style={s.card}>
                {picker?.kind === 'project' && projects.map((proj, idx) => (
                  <Pressable
                    key={proj.id}
                    accessibilityRole="button"
                    onPress={() => { setProjectId(proj.id); setConfirmed(false); setPicker(null); }}
                    style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                  >
                    {idx > 0 && <Sep theme={t} />}
                    <Ionicons name="folder-open-outline" size={19} color={t.textSecondary} />
                    <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{proj.name}</Text>
                    {chosenProject?.id === proj.id && <Ionicons name="checkmark" size={19} color={t.text} />}
                  </Pressable>
                ))}
                {picker?.kind === 'agent' && agents.map((agent, idx) => (
                  <Pressable
                    key={agent.command}
                    accessibilityRole="button"
                    disabled={!agent.installed}
                    onPress={() => {
                      updateSlots(slots.map((slot) => (
                        slot.id === picker.slotId
                          ? { id: slot.id, command: agent.command, name: agent.name, brand: agent.brand }
                          : slot
                      )));
                      void loadModels(agent.command);
                      setPicker(null);
                    }}
                    style={({ pressed }) => [s.line, !agent.installed && { opacity: 0.45 }, pressed && { backgroundColor: t.pressed }]}
                  >
                    {idx > 0 && <Sep theme={t} />}
                    <AgentMark brand={agent.brand ?? agent.command} name={agent.name} size={20} color={t.text} fallback />
                    <View style={s.rowCopy}>
                      <Text numberOfLines={1} style={s.title}>{agent.name}</Text>
                      {!agent.installed && <Text style={s.muted}>Not installed</Text>}
                    </View>
                    {pickerSlot?.command === agent.command && <Ionicons name="checkmark" size={19} color={t.text} />}
                  </Pressable>
                ))}
                {picker?.kind === 'model' && pickerSlot && (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        updateSlots(slots.map((slot) => (slot.id === pickerSlot.id ? { ...slot, model: undefined, effort: undefined } : slot)));
                        setPicker(null);
                      }}
                      style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                    >
                      <Text style={[s.title, s.rowCopy]}>CLI default</Text>
                      {!pickerSlot.model && <Ionicons name="checkmark" size={19} color={t.text} />}
                    </Pressable>
                    {(Array.isArray(pickerModels) ? pickerModels : []).map((model) => (
                      <Pressable
                        key={model.id}
                        accessibilityRole="button"
                        onPress={() => {
                          updateSlots(slots.map((slot) => (slot.id === pickerSlot.id ? { ...slot, model: model.id, effort: undefined } : slot)));
                          setPicker(null);
                        }}
                        style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                      >
                        <Sep theme={t} />
                        <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{model.label}</Text>
                        {pickerSlot.model === model.id && <Ionicons name="checkmark" size={19} color={t.text} />}
                      </Pressable>
                    ))}
                  </>
                )}
                {picker?.kind === 'effort' && pickerSlot && (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        updateSlots(slots.map((slot) => (slot.id === pickerSlot.id ? { ...slot, effort: undefined } : slot)));
                        setPicker(null);
                      }}
                      style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                    >
                      <Text style={[s.title, s.rowCopy]}>Default</Text>
                      {!pickerSlot.effort && <Ionicons name="checkmark" size={19} color={t.text} />}
                    </Pressable>
                    {(pickerModelObj?.efforts ?? []).map((effort) => (
                      <Pressable
                        key={effort.id}
                        accessibilityRole="button"
                        onPress={() => {
                          updateSlots(slots.map((slot) => (slot.id === pickerSlot.id ? { ...slot, effort: effort.id } : slot)));
                          setPicker(null);
                        }}
                        style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                      >
                        <Sep theme={t} />
                        <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{effort.label}</Text>
                        {pickerSlot.effort === effort.id && <Ionicons name="checkmark" size={19} color={t.text} />}
                      </Pressable>
                    ))}
                  </>
                )}
              </View>
            </ScrollView>
          </SafeAreaView>
        </Modal>
      </SafeAreaView>
    </Modal>
  );
}

function ArenaOutputPanel({
  runId,
  competitor,
  client,
  theme: t,
  preview,
  onImagePress,
}: {
  runId: string;
  competitor: ArenaCompetitorView;
  client: GatewayClient | null;
  theme: Theme;
  preview: boolean;
  onImagePress: (img: { uri: string; label?: string }) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const [relPath, setRelPath] = useState('');
  const [result, setResult] = useState<ArenaFileResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showSource, setShowSource] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setRelPath('');
    setResult(null);
    setError('');
    setShowSource(false);
  }, [runId, competitor.chatId, competitor.index]);

  useEffect(() => {
    if (preview || !client || !competitor.hasFiles) {
      setResult(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    void client
      .call<ArenaFileResult>('arena.files', {
        runId,
        chatId: competitor.chatId ?? '',
        index: competitor.index - 1,
        relative: relPath,
      }, 65_000)
      .then((res) => { if (active) setResult(res); })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : 'Could not read outputs.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [runId, competitor.chatId, competitor.index, competitor.hasFiles, relPath, client, preview, revision]);

  const isHtml = /\.html?$/i.test(relPath);
  const htmlDoc = useMemo(
    () => (result?.kind === 'text' && isHtml ? buildVisualDocument(result.text, t, { interactive: true }) : ''),
    [result, isHtml, t],
  );

  if (preview || !competitor.hasFiles) {
    return (
      <ScrollView style={s.body} contentContainerStyle={{ padding: 16, gap: 12 }}>
        <View style={[s.card, { padding: 16, gap: 8 }]}>
          <Text style={s.section}>LATEST RESPONSE</Text>
          {competitor.latestReply ? (
            <Reply text={competitor.latestReply} theme={t} onImagePress={(uri, label) => onImagePress({ uri, label })} />
          ) : (
            <Text style={s.muted}>No files or final response yet. Switch to Chat to follow live progress.</Text>
          )}
        </View>
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={s.outputBar}>
        {relPath ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Up one folder"
            onPress={() => { setShowSource(false); setRelPath(relPath.split('/').slice(0, -1).join('/')); }}
            style={s.smallPill}
          >
            <Ionicons name="arrow-up" size={14} color={t.text} />
            <Text style={s.smallPillText}>Up</Text>
          </Pressable>
        ) : null}
        <Text numberOfLines={1} style={[s.muted, { flex: 1 }]}>{relPath || 'Output folder'}</Text>
        {isHtml && result?.kind === 'text' && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowSource((v) => !v)}
            style={s.smallPill}
          >
            <Text style={s.smallPillText}>{showSource ? 'Preview' : 'Source'}</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh outputs"
          onPress={() => setRevision((v) => v + 1)}
          style={s.smallPill}
        >
          <Ionicons name="refresh-outline" size={14} color={t.text} />
        </Pressable>
      </View>

      {loading ? (
        <View style={s.centerPad}>
          <ActivityIndicator size="small" color={t.textSecondary} />
          <Text style={s.muted}>Loading output…</Text>
        </View>
      ) : error ? (
        <View style={s.centerPad}>
          <Text style={[s.muted, { color: t.error, textAlign: 'center' }]}>{error}</Text>
        </View>
      ) : result?.kind === 'folder' ? (
        <ScrollView style={s.body} contentContainerStyle={{ padding: 16, gap: 12 }}>
          {result.entries.length > 0 ? (
            <View style={s.card}>
              {result.entries.map((entry, idx) => (
                <Pressable
                  key={entry.name}
                  accessibilityRole="button"
                  onPress={() => setRelPath(relPath ? `${relPath}/${entry.name}` : entry.name)}
                  style={({ pressed }) => [s.line, pressed && { backgroundColor: t.pressed }]}
                >
                  {idx > 0 && <Sep theme={t} />}
                  <Ionicons
                    name={entry.folder ? 'folder' : /\.html?$/i.test(entry.name) ? 'globe-outline' : 'document-text-outline'}
                    size={18}
                    color={t.textSecondary}
                  />
                  <Text numberOfLines={1} style={[s.title, s.rowCopy]}>{entry.name}</Text>
                  <Ionicons name="chevron-forward" size={15} color={t.textMuted} />
                </Pressable>
              ))}
            </View>
          ) : (
            <View style={[s.card, { padding: 16, gap: 8 }]}>
              <Text style={s.section}>NO FILES YET</Text>
              <Text style={s.muted}>
                {competitor.latestReply || 'Refresh after this competitor saves an output file.'}
              </Text>
            </View>
          )}
        </ScrollView>
      ) : result?.kind === 'image' ? (
        <ScrollView style={s.body} contentContainerStyle={{ padding: 16, alignItems: 'center' }}>
          <Pressable onPress={() => onImagePress({ uri: result.uri, label: relPath })}>
            <Image source={{ uri: result.uri }} resizeMode="contain" style={{ width: 300, height: 300, borderRadius: 12 }} />
          </Pressable>
        </ScrollView>
      ) : result?.kind === 'text' ? (
        isHtml && !showSource ? (
          <View style={{ flex: 1, margin: 12, borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: t.border }}>
            <WebView
              source={{ html: htmlDoc }}
              style={{ flex: 1, backgroundColor: t.card }}
              javaScriptEnabled
              allowFileAccess={false}
              domStorageEnabled={false}
              originWhitelist={['*']}
              onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
            />
          </View>
        ) : (
          <ScrollView style={s.body} contentContainerStyle={{ padding: 16 }}>
            <View style={[s.card, { padding: 14 }]}>
              <Text selectable style={{ color: t.text, fontFamily: MONO, fontSize: 12.5, lineHeight: 19 }}>
                {result.text}
              </Text>
            </View>
          </ScrollView>
        )
      ) : null}
    </View>
  );
}

/** Active Arena match viewer with anonymous competitor tabs, metrics, Reveal, Chat, and Output preview. */
export function ArenaMatchView({
  run,
  theme: t,
  client,
  online,
  preview,
  splitLayout,
  shortLandscape,
  detailWidth,
  catalogVersion,
  onClose,
  onDeleteRun,
  onDeleteCompetitor,
}: {
  run: ArenaRunView;
  theme: Theme;
  client: GatewayClient | null;
  online: boolean;
  preview: boolean;
  splitLayout: boolean;
  shortLandscape: boolean;
  detailWidth: number;
  catalogVersion: number;
  onClose: () => void;
  onDeleteRun?: (run: ArenaRunView) => void;
  onDeleteCompetitor?: (run: ArenaRunView, comp: ArenaCompetitorView) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const toneColor: Record<StatusTone, string> = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };
  const toneTint: Record<StatusTone, string> = { ok: t.successTint, warn: t.warningTint, bad: t.errorTint, idle: 'transparent' };

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [mode, setMode] = useState<'chat' | 'output'>('chat');
  const [now, setNow] = useState(Date.now);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [changedFiles, setChangedFiles] = useState<ChangedFileEntry[]>([]);
  const [changesSheet, setChangesSheet] = useState<{ open: boolean; focusPath?: string | null }>({ open: false });
  const [chatQueue, setChatQueue] = useState<QueuedItem[]>([]);
  const [chatState, setChatState] = useState<ChatState | undefined>();
  const [ask, setAsk] = useState<ChatAsk | undefined>();
  const [historyStatus, setHistoryStatus] = useState('');
  const [chatRefresh, setChatRefresh] = useState(0);
  const [sendingNow, setSendingNow] = useState(false);
  const [chatKeyboardOpen, setChatKeyboardOpen] = useState(false);
  const [answerFocused, setAnswerFocused] = useState(false);
  const [readingHistory, setReadingHistory] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ uri: string; label?: string } | null>(null);
  const [sampleExtra, setSampleExtra] = useState<Record<string, ChatMessage[]>>({});
  const threadList = useRef<FlatList<ChatMessage>>(null);
  const visualDraft = useRef<((text: string) => void) | null>(null);
  const pendingSendsRef = useRef<Map<string, ChatMessage[]>>(new Map());

  useEffect(() => {
    if (selectedIdx >= run.competitors.length) setSelectedIdx(Math.max(0, run.competitors.length - 1));
  }, [run.competitors.length, selectedIdx]);

  const active = run.competitors[selectedIdx] ?? run.competitors[0];
  const compKey = active ? (active.chatId ?? `idx-${active.index}`) : '';
  const revealed = Boolean(compKey && revealedKeys[compKey]);
  const summary = arenaRunSummary(run);

  useEffect(() => {
    if (!run.competitors.some((c) => c.running)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.competitors]);

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setChatKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setChatKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  const activeChatId = active?.chatId ?? null;

  useEffect(() => {
    setReadingHistory(false);
    setMessages([]);
    setChangedFiles([]);
    setChangesSheet({ open: false });
    setChatQueue([]);
    setChatState(undefined);
    setAsk(undefined);
    setSendingNow(false);
  }, [activeChatId]);

  useEffect(() => {
    if (!activeChatId || preview) return;
    if (!client || !online) {
      setHistoryStatus('Connecting to your computer…');
      return;
    }
    let alive = true;
    let loading = false;
    let dirty = false;
    let foreground = AppState.currentState !== 'background';
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const media = new Map<string, Pick<ChatMessage, 'images' | 'visuals'>>();
    setHistoryStatus('Loading conversation…');

    const scheduleRefresh = () => {
      if (!alive || !foreground || scheduled) return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (loading) dirty = true;
        else void refresh();
      }, 150);
    };

    const refresh = async () => {
      if (!alive || !foreground || loading) return;
      clearTimeout(scheduled);
      scheduled = undefined;
      loading = true;
      try {
        const result = await client.call<{
          messages: ChatMessage[];
          changedFiles?: ChangedFileEntry[];
          queue?: QueuedItem[];
          ask?: ChatAsk;
          chat?: ChatState;
        }>('chats.history', { id: activeChatId, cachedMedia: [...media.keys()] }, 65_000);
        if (!alive) return;
        setChangedFiles((old) => stableValue(old, Array.isArray(result.changedFiles) ? result.changedFiles : []));
        setChatQueue((old) => stableValue(old, Array.isArray(result.queue) ? result.queue : []));
        const { rows, ask: incoming } = panelHistory(result.messages, result.ask, Boolean(result.chat?.busy));
        setAsk((old) => stableValue(old, incoming));
        const merged = rows.map((msg) => {
          if (msg.images?.length || msg.visuals) {
            const prev = media.get(msg.id);
            media.set(msg.id, {
              images: msg.images?.length ? msg.images : prev?.images,
              visuals: msg.visuals ? { ...prev?.visuals, ...msg.visuals } : prev?.visuals,
            });
          }
          return media.has(msg.id) ? { ...msg, ...media.get(msg.id) } : msg;
        });
        const pendingList = pendingSendsRef.current.get(activeChatId);
        if (pendingList?.length) {
          const recentUsers = merged.filter((m) => m.kind === 'user').slice(-6).map((m) => visibleUserMessage(m.text));
          const remaining = pendingList.filter((p) => !recentUsers.some((text) => text === visibleUserMessage(p.text)));
          if (remaining.length) {
            pendingSendsRef.current.set(activeChatId, remaining);
            merged.push(...remaining);
          } else {
            pendingSendsRef.current.delete(activeChatId);
          }
        }
        setMessages((old) => reconcileRows(old, merged));
        if (result.chat) setChatState((old) => stableValue(old, result.chat));
        setHistoryStatus('');
      } catch {
        if (alive) setHistoryStatus('Could not load this competitor chat.');
      } finally {
        loading = false;
        if (dirty && alive) { dirty = false; scheduleRefresh(); }
      }
    };

    const off = client.on((event, data) => {
      if (event === 'desktop.changed' && Array.isArray(data?.scopes)
        && data.scopes.some((sc: string) => sc === 'thread' || sc === 'chats' || sc === 'arena')) {
        scheduleRefresh();
      }
    });
    const vis = AppState.addEventListener('change', (status) => {
      foreground = status === 'active';
      if (foreground) scheduleRefresh();
    });
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 1200);
    return () => {
      alive = false;
      off();
      vis.remove();
      clearTimeout(scheduled);
      clearInterval(timer);
    };
  }, [activeChatId, client, online, preview, chatRefresh]);

  const sampleMessages: ChatMessage[] = useMemo(() => {
    if (!preview || !active) return [];
    const base: ChatMessage[] = [
      { id: `${compKey}-u`, kind: 'user', text: run.task },
      ...(active.latestReply ? [{ id: `${compKey}-a`, kind: 'assistant' as const, text: active.latestReply }] : []),
    ];
    return [...base, ...(sampleExtra[compKey] ?? [])];
  }, [preview, active, compKey, run.task, sampleExtra]);

  const activeBusy = Boolean(active?.running || chatState?.busy || sendingNow);
  const rawThread = preview ? sampleMessages : messages;
  const threadData = useMemo(() => {
    const grouped = newestFirst(rawThread);
    if (!preview && active && activeBusy) {
      const last = grouped[0];
      const hasRunning = last?.kind === 'activity' && (last.calls ?? [last]).some((c) => c.status === 'running');
      if (!hasRunning && !ask) {
        grouped.unshift({
          id: '__arena_working__',
          kind: 'activity',
          text: chatState?.activity || 'Working…',
          status: 'running',
        });
      }
    }
    return grouped;
  }, [rawThread, preview, active, activeBusy, chatState?.activity, ask]);

  const chatCall = <T,>(method: string, params: object = {}) => {
    if (!activeChatId || !client) throw new Error('Connect to the desktop first.');
    return client.call<T>(method, { ...params, id: activeChatId }, 65_000);
  };

  const liveElapsedMs = active
    ? active.elapsedMs + (active.running && active.since ? Math.max(0, now - active.since) : 0)
    : 0;

  const activeLabel = active ? competitorLabel(active, revealed) : 'Arena';
  const composerChat: ChatState | undefined = chatState ?? (preview && active ? {
    provider: active.command,
    author: activeLabel,
    brand: revealed ? active.brand : undefined,
    model: active.model,
    busy: false,
    writable: true,
  } : undefined);

  const jumpToLatest = () => {
    setReadingHistory(false);
    threadList.current?.scrollToOffset({ offset: 0, animated: false });
  };

  return (
    <KeyboardAvoidingView style={s.threadSurface} behavior="padding" enabled={Platform.OS === 'ios' || chatKeyboardOpen}>
      <View style={s.matchHeaderCard}>
        <View style={[s.header, shortLandscape && s.headerCompact, { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={splitLayout ? 'Close Arena run' : 'Back to Arena'}
            onPress={onClose}
            style={s.tile}
            hitSlop={6}
          >
            <Ionicons name={splitLayout ? 'close' : 'arrow-back'} size={22} color={t.text} />
          </Pressable>
          <View style={s.rowCopy}>
            <Text numberOfLines={shortLandscape ? 1 : 2} style={s.threadTitle}>{run.task}</Text>
            <Text numberOfLines={1} style={s.muted}>
              Agent Arena · {summary.status} · {run.competitors.length} competitors
            </Text>
          </View>
          {changedFiles.length > 0 && !preview && mode === 'chat' && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${changedFiles.length} changed files`}
              onPress={() => setChangesSheet({ open: true, focusPath: changedFiles[0]?.path })}
              style={({ pressed }) => [s.changesPill, pressed && { opacity: 0.75 }]}
            >
              <Ionicons name="git-compare-outline" size={15} color={t.text} />
              <Text style={s.changesPillText}>{changedFiles.length}</Text>
            </Pressable>
          )}
          {onDeleteRun && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Delete Arena run"
              onPress={() => {
                Alert.alert('Delete Arena run?', 'This removes this Arena run and all of its competitor chats.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Delete', style: 'destructive', onPress: () => onDeleteRun(run) },
                ]);
              }}
              style={s.iconBtn}
            >
              <Ionicons name="trash-outline" size={19} color={t.error} />
            </Pressable>
          )}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.competitorTabs}
        >
          {run.competitors.map((comp, idx) => {
            const key = comp.chatId ?? `idx-${comp.index}`;
            const isRevealed = Boolean(revealedKeys[key]);
            const isSelected = idx === selectedIdx;
            const cTone = comp.error ? 'bad' : statusTone(comp.phase);
            return (
              <Pressable
                key={key}
                accessibilityRole="tab"
                accessibilityState={{ selected: isSelected }}
                onPress={() => setSelectedIdx(idx)}
                style={[s.compTab, isSelected && s.compTabOn]}
              >
                {isRevealed ? (
                  <AgentMark brand={comp.brand ?? comp.command} name={comp.name} size={14} color={isSelected ? t.onAccent : t.text} fallback />
                ) : (
                  <View style={[s.dot, { backgroundColor: isSelected ? (cTone === 'idle' ? t.onAccent : toneColor[cTone]) : toneColor[cTone] }]} />
                )}
                <Text numberOfLines={1} style={[s.compTabText, isSelected && s.compTabTextOn]}>
                  {competitorLabel(comp, isRevealed)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {active && (
        <View style={[s.card, s.compInfoCard]}>
          <View style={s.compInfoTop}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
              {revealed ? (
                <AgentMark brand={active.brand ?? active.command} name={active.name} size={20} color={t.text} fallback />
              ) : (
                <View style={s.compNumBadge}>
                  <Text style={s.compNumText}>{active.index}</Text>
                </View>
              )}
              <View style={s.rowCopy}>
                <Text numberOfLines={1} style={s.itemTitle}>{activeLabel}</Text>
                <Text numberOfLines={1} style={s.muted}>
                  {revealed
                    ? [active.model || 'Default model', active.effort ? `Reasoning: ${active.effort}` : null].filter(Boolean).join(' · ')
                    : active.error ? 'Failed' : activeBusy ? 'Working…' : 'Anonymous until revealed'}
                </Text>
              </View>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {!revealed && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Reveal competitor ${active.index}`}
                  disabled={activeBusy}
                  onPress={() => setRevealedKeys((prev) => ({ ...prev, [compKey]: true }))}
                  style={({ pressed }) => [
                    s.revealBtn,
                    activeBusy && { opacity: 0.42 },
                    pressed && { opacity: 0.72 },
                  ]}
                >
                  <Ionicons name="eye-outline" size={14} color={t.onAccent} />
                  <Text style={s.revealBtnText}>Reveal</Text>
                </Pressable>
              )}
              {revealed && onDeleteCompetitor && run.competitors.length > 1 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${active.name} from run`}
                  onPress={() => {
                    Alert.alert('Delete competitor chat?', `Remove ${active.name} from this Arena run?`, [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => onDeleteCompetitor(run, active) },
                    ]);
                  }}
                  style={s.smallPill}
                >
                  <Ionicons name="trash-outline" size={14} color={t.error} />
                </Pressable>
              )}
              <View style={s.modeSegment}>
                {(['chat', 'output'] as const).map((tabMode) => (
                  <Pressable
                    key={tabMode}
                    accessibilityRole="button"
                    accessibilityState={{ selected: mode === tabMode }}
                    onPress={() => setMode(tabMode)}
                    style={[s.modeTab, mode === tabMode && s.modeTabOn]}
                  >
                    <Text style={[s.modeTabText, mode === tabMode && s.modeTabTextOn]}>
                      {tabMode === 'chat' ? 'Chat' : 'Output'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.metricsRow}>
            <View style={s.metricChip}>
              <Ionicons name="time-outline" size={12} color={t.textSecondary} />
              <Text style={s.metricText}>{formatArenaDuration(liveElapsedMs)}</Text>
            </View>
            <View style={s.metricChip}>
              <Text style={s.metricText}>
                Used {active.cost ? formatArenaMoney(active.cost.amount, active.cost.currency) : 'unreported'}
              </Text>
            </View>
            <View style={s.metricChip}>
              <Text style={s.metricText}>
                Est. {active.estimatedUsd != null ? `~${formatArenaMoney(active.estimatedUsd)}` : activeBusy ? 'waiting…' : 'n/a'}
              </Text>
            </View>
            {active.tokens != null && (
              <View style={s.metricChip}>
                <Text style={s.metricText}>{active.tokens.toLocaleString()} tok</Text>
              </View>
            )}
          </ScrollView>

          {active.error && (
            <View style={[s.errorBanner, { backgroundColor: toneTint.bad }]}>
              <Ionicons name="alert-circle-outline" size={15} color={t.error} />
              <Text style={{ flex: 1, fontSize: 12.5, color: t.error }}>
                {revealed ? active.error : 'This competitor failed. Reveal for details.'}
              </Text>
            </View>
          )}
        </View>
      )}

      {active && mode === 'output' ? (
        <ArenaOutputPanel
          runId={run.id}
          competitor={active}
          client={client}
          theme={t}
          preview={preview}
          onImagePress={setPreviewImage}
        />
      ) : active ? (
        <View style={{ flex: 1, minHeight: 0 }}>
          <FlatList
            inverted
            key={compKey}
            ref={threadList}
            data={threadData}
            keyExtractor={(item) => item.id}
            contentContainerStyle={[s.threadBody, detailWidth > 780 && s.threadBodyWide]}
            keyboardShouldPersistTaps="handled"
            bounces={false}
            overScrollMode="never"
            maintainVisibleContentPosition={readingHistory ? { minIndexForVisible: 0 } : undefined}
            scrollEventThrottle={16}
            onScroll={({ nativeEvent }) => setReadingHistory(nativeEvent.contentOffset.y > 8)}
            ListEmptyComponent={historyStatus ? null : <Text style={s.muted}>No messages yet.</Text>}
            ListFooterComponent={!preview && historyStatus ? <Text style={s.muted}>{historyStatus}</Text> : null}
            ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
            renderItem={({ item }) => item.kind === 'divider' ? (
              <View style={s.chatDivider}><Text style={s.muted}>{item.text}</Text></View>
            ) : item.kind === 'activity' ? (
              <ArenaToolStrip calls={item.calls ?? [item]} theme={t} />
            ) : item.kind === 'user' ? (
              <View style={[s.userMessage, splitLayout && { maxWidth: '78%' }]}>
                {item.images?.map((uri, idx) => (
                  <Pressable
                    key={idx}
                    accessibilityRole="button"
                    accessibilityLabel="View image"
                    onPress={() => setPreviewImage({ uri })}
                    style={{ borderRadius: 12, overflow: 'hidden' }}
                  >
                    <Image source={{ uri }} resizeMode="contain" style={{ width: 210, height: 180 }} />
                  </Pressable>
                ))}
                {visibleUserMessage(item.text) ? (
                  <Text selectable style={s.messageText}>{visibleUserMessage(item.text)}</Text>
                ) : null}
              </View>
            ) : (
              <View>
                {!!item.text && (
                  <Reply
                    text={item.text}
                    visuals={item.visuals}
                    theme={t}
                    onImagePress={(uri, label) => setPreviewImage({ uri, label })}
                    onVisualCompose={(text) => visualDraft.current?.(text)}
                  />
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Report this reply"
                  hitSlop={8}
                  onPress={reportReply}
                  style={({ pressed }) => ({ alignSelf: 'flex-start', paddingVertical: 4, opacity: pressed ? 0.5 : 1 })}
                >
                  <Ionicons name="flag-outline" size={14} color={t.textSecondary} />
                </Pressable>
                {item.changes && item.changes.length > 0 && (
                  <TurnChangesStrip
                    changes={item.changes}
                    theme={t}
                    onOpen={(focusPath) => setChangesSheet({ open: true, focusPath })}
                  />
                )}
              </View>
            )}
          />

          <View style={{ paddingHorizontal: detailWidth > 780 ? 16 : 8, gap: 8 }}>
            {ask && !preview && online && (
              <QuestionCard
                key={compKey + ask.key}
                ask={ask}
                onEditing={setAnswerFocused}
                theme={t}
                compact={shortLandscape || chatKeyboardOpen}
                submit={async (answers, text) => {
                  if (ask.requestId !== undefined) {
                    await chatCall('chats.answer', { key: ask.key, requestId: ask.requestId, answers });
                  } else {
                    await chatCall('chats.send', { text });
                  }
                  jumpToLatest();
                  setChatRefresh((v) => v + 1);
                }}
              />
            )}
            <View style={Boolean(ask && !preview && online && chatKeyboardOpen && answerFocused) ? { display: 'none' } : undefined}>
            {Boolean(activeChatId || preview) && (
              <ChatComposer
                visualDraft={visualDraft}
                catalogVersion={catalogVersion}
                key={compKey}
                keyboardOpen={chatKeyboardOpen}
                short={shortLandscape}
                paneWidth={detailWidth}
                queue={preview ? undefined : chatQueue}
                removeQueued={preview ? undefined : async (queueId) => {
                  const res = await chatCall<{ queue?: QueuedItem[] }>('chats.queue.remove', { queueId });
                  if (Array.isArray(res.queue)) setChatQueue(res.queue);
                  setChatRefresh((v) => v + 1);
                }}
                chat={composerChat}
                fixedProvider
                anonymousLabel={revealed ? `${active.name}${active.model ? ` · ${active.model}` : ''}` : `Competitor ${active.index}`}
                connected={preview || online}
                theme={t}
                agents={async () => []}
                models={async () => []}
                configure={async () => {}}
                stop={async () => {
                  if (preview) return;
                  await chatCall('chats.stop');
                  setChatRefresh((v) => v + 1);
                }}
                send={async (text, photo, file, shouldQueue) => {
                  const display = file ? `${text}\n\nAttached file: ${file.name}` : text;
                  const images = photo ? [`data:image/jpeg;base64,${photo}`] : undefined;
                  if (preview) {
                    const id = String(Date.now());
                    setSampleExtra((prev) => ({
                      ...prev,
                      [compKey]: [
                        ...(prev[compKey] ?? []),
                        { id, kind: 'user', text: display, images },
                        { id: `${id}-r`, kind: 'assistant', text: 'Sample Arena follow-up reply. Pair with Spacron desktop to message live competitors.' },
                      ],
                    }));
                    return;
                  }
                  if (!activeChatId) throw new Error('This competitor has no saved chat.');
                  const queueing = Boolean(shouldQueue || composerChat?.busy);
                  const pending: ChatMessage | null = queueing ? null : { id: `pending-${Date.now()}`, kind: 'user', text: display, images };
                  jumpToLatest();
                  if (pending) {
                    pendingSendsRef.current.set(activeChatId, [...(pendingSendsRef.current.get(activeChatId) ?? []), pending]);
                    setMessages((items) => [...items, pending]);
                    setSendingNow(true);
                  }
                  try {
                    let token: string | undefined;
                    if (file) {
                      for (let offset = 0; offset < file.data.length; offset += 180000) {
                        token = await chatCall<string>('chats.fileChunk', {
                          token,
                          offset,
                          chunk: file.data.slice(offset, offset + 180000),
                        });
                      }
                    }
                    const value = await chatCall<ChatState & { queued?: boolean; queue?: QueuedItem[] }>('chats.send', {
                      text,
                      photo,
                      queue: queueing || undefined,
                      upload: file && { token, name: file.name, length: file.data.length },
                    });
                    if (Array.isArray(value.queue)) setChatQueue(value.queue);
                    if (value.queued && pending) {
                      const next = (pendingSendsRef.current.get(activeChatId) ?? []).filter((item) => item.id !== pending.id);
                      if (next.length) pendingSendsRef.current.set(activeChatId, next);
                      else pendingSendsRef.current.delete(activeChatId);
                      setMessages((items) => items.filter((item) => item.id !== pending.id));
                    } else if (!value.queued) {
                      setChatState(value);
                    }
                    setChatRefresh((v) => v + 1);
                  } catch (err) {
                    if (pending) {
                      const next = (pendingSendsRef.current.get(activeChatId) ?? []).filter((item) => item.id !== pending.id);
                      if (next.length) pendingSendsRef.current.set(activeChatId, next);
                      else pendingSendsRef.current.delete(activeChatId);
                      setMessages((items) => items.filter((item) => item.id !== pending.id));
                    }
                    throw err;
                  } finally {
                    if (pending) setSendingNow(false);
                  }
                }}
              />
            )}
            </View>
          </View>
        </View>
      ) : null}

      <ChangedFilesModal
        visible={changesSheet.open}
        files={changedFiles}
        initialPath={changesSheet.focusPath}
        theme={t}
        onClose={() => setChangesSheet({ open: false })}
      />
      <ImageLightbox uri={previewImage?.uri} label={previewImage?.label} onClose={() => setPreviewImage(null)} />
    </KeyboardAvoidingView>
  );
}

function createStyles(t: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: t.bg, width: '100%', maxWidth: 960, alignSelf: 'center' },
    body: { flex: 1, minHeight: 0 },
    threadSurface: { flex: 1, minHeight: 0, backgroundColor: t.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 12, paddingBottom: 10 },
    headerCompact: { paddingTop: 6, paddingBottom: 6 },
    tile: { width: 38, height: 38, borderRadius: 11, flexShrink: 0, backgroundColor: t.raised, alignItems: 'center', justifyContent: 'center' },
    rowCopy: { flex: 1, minWidth: 0 },
    itemCopy: { flex: 1, minWidth: 0, gap: 4 },
    threadTitle: { color: t.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.3 },
    itemTitle: { color: t.text, fontSize: 15.5, fontWeight: '600', letterSpacing: -0.15 },
    title: { color: t.text, fontSize: 15, fontWeight: '500' },
    muted: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
    section: { color: t.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginStart: 4, marginBottom: 8 },
    sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
    nextSection: { marginTop: 22 },
    card: { backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.border },
    cardGap: { height: 9 },
    emptyCard: { padding: 20, gap: 12, alignItems: 'flex-start' },
    newRunBanner: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 12 },
    addPill: { width: 32, height: 32, borderRadius: 16, backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' },
    runCard: { padding: 12, gap: 10 },
    runTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    runChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 },
    compMiniChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: t.raised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
    },
    compMiniText: { color: t.text, fontSize: 12, fontWeight: '600' },
    compMiniTime: { color: t.textMuted, fontSize: 11.5 },
    badge: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 999 },
    badgeText: { fontSize: 12, fontWeight: '600' },
    quietStatus: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    quietStatusText: { color: t.textMuted, fontSize: 12, fontWeight: '500' },
    metaLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    metaDot: { color: t.textMuted, fontSize: 12 },
    dot: { width: 6.5, height: 6.5, borderRadius: 4 },
    iconBtn: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    btn: { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center' },
    btnPrimary: { backgroundColor: t.accent },
    btnText: { fontSize: 15, fontWeight: '600' },
    line: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
    fieldLabel: { color: t.textMuted, fontSize: 11.5, fontWeight: '600', marginBottom: 1 },
    taskInput: { color: t.text, fontSize: 15, lineHeight: 22, minHeight: 96, textAlignVertical: 'top' },
    slotHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 11 },
    slotTitle: { color: t.text, fontSize: 14, fontWeight: '700' },
    smallPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.borderStrong,
    },
    smallPillText: { color: t.text, fontSize: 12.5, fontWeight: '600' },
    matchHeaderCard: {
      marginHorizontal: 8,
      marginTop: 6,
      backgroundColor: t.card,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: t.border,
      overflow: 'hidden',
    },
    competitorTabs: { flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingBottom: 10 },
    compTab: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
      backgroundColor: t.raised,
      borderWidth: 1,
      borderColor: t.border,
    },
    compTabOn: { backgroundColor: t.accent, borderColor: t.accent },
    compTabText: { color: t.text, fontSize: 13, fontWeight: '600', maxWidth: 140 },
    compTabTextOn: { color: t.onAccent },
    compInfoCard: { marginHorizontal: 8, marginTop: 8, padding: 12, gap: 10 },
    compInfoTop: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    compNumBadge: { width: 26, height: 26, borderRadius: 8, backgroundColor: t.raised, alignItems: 'center', justifyContent: 'center' },
    compNumText: { color: t.text, fontSize: 13, fontWeight: '700' },
    revealBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: t.accent,
    },
    revealBtnText: { color: t.onAccent, fontSize: 12.5, fontWeight: '700' },
    modeSegment: {
      flexDirection: 'row',
      backgroundColor: t.raised,
      borderRadius: 999,
      padding: 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
    },
    modeTab: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
    modeTabOn: { backgroundColor: t.card },
    modeTabText: { color: t.textSecondary, fontSize: 12, fontWeight: '600' },
    modeTabTextOn: { color: t.text },
    metricsRow: { flexDirection: 'row', gap: 6 },
    metricChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: t.raised,
    },
    metricText: { color: t.textSecondary, fontSize: 11.5, fontWeight: '600' },
    errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 12 },
    outputBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
    centerPad: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
    threadBody: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, flexGrow: 1, justifyContent: 'flex-end' },
    threadBodyWide: { width: '100%', maxWidth: 780, alignSelf: 'center' },
    userMessage: {
      alignSelf: 'flex-end',
      maxWidth: '88%',
      backgroundColor: t.raised,
      borderRadius: 22,
      borderBottomRightRadius: 6,
      paddingHorizontal: 16,
      paddingVertical: 11,
      gap: 6,
    },
    messageText: { color: t.text, fontSize: 15.5, lineHeight: 23 },
    chatDivider: { alignItems: 'center', paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    changesPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      height: 34,
      paddingHorizontal: 10,
      borderRadius: 999,
      backgroundColor: t.raised,
      borderWidth: 1,
      borderColor: t.borderStrong,
    },
    changesPillText: { color: t.text, fontSize: 13, fontWeight: '700' },
  });
}
