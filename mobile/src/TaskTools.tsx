import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { GatewayClient } from './client';
import type { ProjectEntry } from './projectFilter';
import type { Theme } from './theme';
import EdgeScrim from './EdgeScrim';
import { AgentMark } from './BrandIcons';
import { Reply } from './Reply';
import { ImageLightbox } from './ImageLightbox';

export type Section = 'tasks' | 'automations' | 'issues' | 'prs' | 'actions';

export type SendAgentDraft = {
  projectId: string;
  title: string;
  subtitle?: string;
  prompt: string;
};

export type DispatchedChat = {
  id: string;
  title: string;
  sub?: string;
  brand?: string;
  projectId?: string | null;
};

type LabelChip = { name: string; color: string };

type Entry = {
  id: number;
  number: number;
  title: string;
  status: string;
  state?: string;
  draft?: boolean;
  runStatus?: string;
  conclusion?: string;
  workflowName?: string;
  event?: string;
  headBranch?: string;
  baseBranch?: string;
  headSha?: string;
  author?: string;
  labels?: LabelChip[];
  commentsCount?: number;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  detail: string;
  url: string;
  created?: string;
  updated: string;
  body?: string;
};

type CommentEntry = {
  id: number;
  author: string;
  body: string;
  created: string;
  path?: string;
  line?: number;
};

type FileEntry = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
};

type CheckEntry = {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  htmlUrl?: string;
};

type ChecksSummary = {
  total: number;
  passed: number;
  failed: number;
  running: number;
  checks: CheckEntry[];
};

type JobStep = {
  number: number;
  name: string;
  status: string;
  conclusion?: string;
};

type JobEntry = {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  startedAt?: string;
  completedAt?: string;
  htmlUrl?: string;
  failureReason?: string;
  steps: JobStep[];
};

type DetailPayload = {
  issue?: Entry & { assignees?: string[] };
  pr?: Entry & { mergeable?: boolean; mergeableState?: string; mergedAt?: string };
  comments?: CommentEntry[];
  files?: FileEntry[];
  checks?: ChecksSummary | null;
  jobs?: JobEntry[];
};

type AgentOption = { id: string; name: string; brand?: string };

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

/** The Tasks side of the tab; Automations is the other side and has no sub-pages. */
const SECTIONS: { key: Section; label: string }[] = [
  { key: 'tasks', label: 'Tasks' },
  { key: 'issues', label: 'Issues' },
  { key: 'prs', label: 'PRs' },
  { key: 'actions', label: 'Actions' },
];

const ISSUE_FILTERS = [
  { key: 'open', label: 'Open' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
] as const;

const PR_FILTERS = [
  { key: 'open', label: 'Open' },
  { key: 'draft', label: 'Draft' },
  { key: 'merged', label: 'Merged' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
] as const;

const ACTION_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Running' },
  { key: 'failed', label: 'Failed' },
  { key: 'passed', label: 'Passed' },
  { key: 'cancelled', label: 'Cancelled' },
] as const;

function relativeTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function isRunActive(status?: string): boolean {
  const s = (status || '').toLowerCase();
  return s === 'queued' || s === 'in_progress' || s === 'waiting' || s === 'pending' || s === 'requested';
}

function isFailureStatus(status?: string): boolean {
  const s = (status || '').toLowerCase();
  return s === 'failure' || s === 'timed_out' || s === 'startup_failure' || s === 'action_required';
}

function statusMeta(status: string, t: Theme): { label: string; color: string; tint: string; icon: keyof typeof Ionicons.glyphMap } {
  const s = (status || '').toLowerCase();
  if (s === 'success' || s === 'open') {
    return { label: s === 'success' ? 'Passed' : 'Open', color: t.success, tint: t.successTint, icon: s === 'success' ? 'checkmark-circle' : 'radio-button-on' };
  }
  if (s === 'merged') {
    const color = t.isDark ? '#BF5AF2' : '#8944AB';
    const tint = t.isDark ? 'rgba(191,90,242,0.16)' : 'rgba(137,68,171,0.12)';
    return { label: 'Merged', color, tint, icon: 'git-merge-outline' };
  }
  if (s === 'draft') {
    return { label: 'Draft', color: t.warning, tint: t.warningTint, icon: 'document-outline' };
  }
  if (isRunActive(s)) {
    return { label: s.replace(/_/g, ' '), color: t.warning, tint: t.warningTint, icon: 'time-outline' };
  }
  if (isFailureStatus(s)) {
    return { label: s === 'failure' ? 'Failed' : s.replace(/_/g, ' '), color: t.error, tint: t.errorTint, icon: 'close-circle' };
  }
  if (s === 'closed') {
    return { label: 'Closed', color: t.textSecondary, tint: t.active, icon: 'checkmark-done-outline' };
  }
  if (s === 'cancelled' || s === 'skipped' || s === 'neutral') {
    return { label: s.charAt(0).toUpperCase() + s.slice(1), color: t.textSecondary, tint: t.active, icon: 'remove-circle-outline' };
  }
  return { label: (status || 'unknown').replace(/_/g, ' '), color: t.textSecondary, tint: t.active, icon: 'ellipse-outline' };
}

function buildAgentPrompt(
  section: Exclude<Section, 'tasks'>,
  entry: Entry,
  detail?: DetailPayload | null,
  jobLogs?: Record<number, string>,
): string {
  if (section === 'issues') {
    const issue = detail?.issue ?? entry;
    const labels = issue.labels?.map((l) => l.name).join(', ');
    return [
      `Investigate and resolve GitHub issue #${issue.number}: ${issue.title}`,
      issue.url ? `URL: ${issue.url}` : '',
      labels ? `Labels: ${labels}` : '',
      issue.body?.trim() ? `\nDescription:\n${issue.body.trim().slice(0, 6000)}` : '',
    ].filter(Boolean).join('\n');
  }
  if (section === 'prs') {
    const pr = detail?.pr ?? entry;
    const failedChecks = detail?.checks?.checks.filter((c) => isFailureStatus(c.conclusion || c.status)) ?? [];
    return [
      `Review pull request #${pr.number}: ${pr.title}`,
      pr.headBranch && pr.baseBranch ? `Branches: ${pr.headBranch} -> ${pr.baseBranch}` : '',
      pr.url ? `URL: ${pr.url}` : '',
      failedChecks.length ? `Failing checks: ${failedChecks.map((c) => c.name).join(', ')}` : '',
      pr.body?.trim() ? `\nDescription:\n${pr.body.trim().slice(0, 6000)}` : '',
    ].filter(Boolean).join('\n');
  }
  const failedJobs = detail?.jobs?.filter((j) => isFailureStatus(j.conclusion || j.status)) ?? [];
  const lines = [
    `Investigate GitHub Actions run #${entry.number} (${entry.workflowName || entry.title}): ${entry.status}`,
    `Title: ${entry.title}`,
    entry.headBranch ? `Branch: ${entry.headBranch}` : '',
    entry.headSha ? `Commit: ${entry.headSha.slice(0, 12)}` : '',
    entry.url ? `URL: ${entry.url}` : '',
  ].filter(Boolean);
  for (const job of failedJobs.slice(0, 4)) {
    lines.push('', `Failed job: ${job.name} (${job.conclusion || job.status})`);
    if (job.failureReason) lines.push(`Reason: ${job.failureReason}`);
    const failedSteps = job.steps.filter((st) => isFailureStatus(st.conclusion || st.status));
    for (const step of failedSteps) lines.push(`- Failed step: ${step.name}`);
    const log = jobLogs?.[job.id];
    if (log) lines.push('Log excerpt:', log.slice(-3000));
  }
  return lines.join('\n');
}

/** Floating glass top overlay + scrim for the Tasks tab, matching Chats' top overlay aesthetic. */
export function TaskTopOverlay({
  theme: t,
  projects,
  project,
  choose,
  files,
  section,
  change,
  canOpenFiles,
  sample = false,
  short = false,
  hPad,
  compact = false,
  onHeightChange,
}: {
  theme: Theme;
  projects: ProjectEntry[];
  project?: ProjectEntry;
  choose: (id: string | null) => void;
  files: (p: ProjectEntry) => void;
  section: Section;
  change: (s: Section) => void;
  canOpenFiles: boolean;
  /** Sample workspace: no project picker or GitHub pages, as they have no sample content. */
  sample?: boolean;
  /** Phone on its side: the project picker shrinks to a button beside the switch, to leave room for the list. */
  short?: boolean;
  hPad: number;
  compact?: boolean;
  onHeightChange?: (height: number) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const s = useMemo(() => createStyles(t), [t]);
  const automations = section === 'automations';
  const taskBars = !automations && !sample;
  // Coming back from Automations returns to the Tasks page that was open.
  const lastTaskSection = useRef<Section>('tasks');
  if (!automations) lastTaskSection.current = section;

  return (
    <>
      <EdgeScrim edge="top" height={taskBars ? (short ? 118 : 174) : 70} dark={t.isDark} />
      <View
        pointerEvents="box-none"
        style={[s.topOverlay, { paddingHorizontal: hPad }]}
        onLayout={(e) => {
          if (!menuOpen) onHeightChange?.(Math.ceil(e.nativeEvent.layout.height) + 12);
        }}
      >
        <View style={s.switchRow}>
          <View style={[s.sectionGlassBar, s.flex1]} accessibilityRole="tablist">
            {([false, true] as const).map((side) => {
              const active = side === automations;
              return (
                <Pressable
                  key={String(side)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    setMenuOpen(false);
                    if (!active) change(side ? 'automations' : lastTaskSection.current);
                  }}
                  style={[s.sectionTab, active && s.sectionTabActive]}
                >
                  <Text numberOfLines={1} style={[s.sectionTabText, active && s.sectionTabTextActive]}>
                    {side ? 'Automations' : 'Tasks'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {taskBars && short ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Choose project, ${project?.name || 'All projects'}`}
              accessibilityState={{ expanded: menuOpen }}
              hitSlop={4}
              onPress={() => setMenuOpen((v) => !v)}
              style={({ pressed }) => [s.roundButton, pressed && { opacity: 0.78 }]}
            >
              <Ionicons name={project ? 'folder-open' : 'folder-open-outline'} size={17} color={project ? t.text : t.textSecondary} />
            </Pressable>
          ) : null}
          {taskBars && short && project && canOpenFiles ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Browse files in ${project.name}`}
              hitSlop={4}
              onPress={() => {
                setMenuOpen(false);
                files(project);
              }}
              style={({ pressed }) => [s.roundButton, pressed && { opacity: 0.78 }]}
            >
              <Ionicons name="document-text-outline" size={17} color={t.text} />
            </Pressable>
          ) : null}
        </View>

        {taskBars && !short && <View style={s.glassBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Choose project"
            accessibilityState={{ expanded: menuOpen }}
            onPress={() => setMenuOpen((v) => !v)}
            style={({ pressed }) => [s.glassPicker, pressed && { opacity: 0.78 }]}
          >
            <Ionicons name="folder-open-outline" size={16} color={t.textSecondary} />
            <Text numberOfLines={1} style={[s.pickerTitle, s.flex1]}>
              {project?.name || 'All projects'}
            </Text>
            <Ionicons name={menuOpen ? 'chevron-up' : 'chevron-down'} size={16} color={t.textSecondary} />
          </Pressable>
          {project && canOpenFiles ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Browse files in ${project.name}`}
              onPress={() => {
                setMenuOpen(false);
                files(project);
              }}
              style={({ pressed }) => [s.filesPill, pressed && { opacity: 0.78 }]}
            >
              <Ionicons name="folder-outline" size={15} color={t.text} />
              <Text style={s.filesPillText}>Files</Text>
            </Pressable>
          ) : null}
        </View>}

        {taskBars && menuOpen ? (
          <View style={s.dropdownMenu}>
            <ScrollView style={{ maxHeight: short ? 150 : 300 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: !project }}
                onPress={() => {
                  choose(null);
                  setMenuOpen(false);
                }}
                style={({ pressed }) => [s.dropdownRow, pressed && { backgroundColor: t.pressed }]}
              >
                <Ionicons name="layers-outline" size={18} color={t.textSecondary} />
                <Text style={[s.dropdownTitle, s.flex1]}>All projects</Text>
                {!project ? <Ionicons name="checkmark" size={19} color={t.text} /> : null}
              </Pressable>
              {projects.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: item.id === project?.id }}
                  onPress={() => {
                    choose(item.id);
                    setMenuOpen(false);
                  }}
                  style={({ pressed }) => [s.dropdownRow, s.dropdownBorder, pressed && { backgroundColor: t.pressed }]}
                >
                  <Ionicons name="folder-outline" size={18} color={t.textSecondary} />
                  <View style={s.flex1}>
                    <Text numberOfLines={1} style={s.dropdownTitle}>{item.name}</Text>
                    {item.path ? <Text numberOfLines={1} ellipsizeMode="middle" style={s.dropdownSub}>{item.path}</Text> : null}
                  </View>
                  {item.id === project?.id ? <Ionicons name="checkmark" size={19} color={t.text} /> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        {taskBars && <View style={s.sectionGlassBar} accessibilityRole="tablist">
          {SECTIONS.map((tab) => {
            const active = tab.key === section;
            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setMenuOpen(false);
                  change(tab.key);
                }}
                style={[s.sectionTab, active && s.subTabActive]}
              >
                <Text numberOfLines={1} style={[s.sectionTabText, compact && { fontSize: 12 }, active && s.subTabTextActive]}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>}
      </View>
    </>
  );
}

/** Modal sheet for dispatching a task, issue, PR, or failed Action run to a desktop coding agent. */
export function SendToAgentModal({
  theme: t,
  draft,
  client,
  onClose,
  onSent,
}: {
  theme: Theme;
  draft: SendAgentDraft | null;
  client: GatewayClient | null;
  onClose: () => void;
  onSent: (chat: DispatchedChat) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<string>('');
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!draft) return;
    setPrompt(draft.prompt);
    setError('');
    setSending(false);
    if (!client) return;
    let active = true;
    setLoadingAgents(true);
    client
      .call<{ agents: AgentOption[] }>('tasks.agents', {}, 15000)
      .then((res) => {
        if (!active) return;
        const list = res.agents ?? [];
        setAgents(list);
        setSelectedAgent((prev) => (prev && list.some((a) => a.id === prev) ? prev : list[0]?.id ?? ''));
      })
      .catch((e) => {
        if (active) setError(String(e?.message || e));
      })
      .finally(() => {
        if (active) setLoadingAgents(false);
      });
    return () => {
      active = false;
    };
  }, [draft, client]);

  if (!draft) return null;

  async function submit() {
    if (!client || !draft || sending) return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Enter instructions for the agent.');
      return;
    }
    setSending(true);
    setError('');
    try {
      const res = await client.call<{ chat: DispatchedChat }>(
        'tasks.sendToAgent',
        { projectId: draft.projectId, agent: selectedAgent || undefined, prompt: trimmed, title: draft.title },
        65000,
      );
      onClose();
      onSent(res.chat);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSending(false);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={s.modalRoot}>
        <KeyboardAvoidingView style={s.flex1} behavior="padding" enabled={Platform.OS === 'ios'}>
          <View style={s.modalHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              disabled={sending}
              onPress={onClose}
              style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}
            >
              <Ionicons name="close" size={20} color={t.text} />
            </Pressable>
            <View style={s.flex1}>
              <Text style={s.modalTitle} numberOfLines={1}>Send to agent</Text>
              <Text style={s.modalSub} numberOfLines={1}>{draft.subtitle || draft.title}</Text>
            </View>
          </View>

          <ScrollView style={s.flex1} contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled">
            <Text style={s.fieldLabel}>AGENT</Text>
            {loadingAgents ? (
              <View style={s.inlineRow}>
                <ActivityIndicator size="small" color={t.textSecondary} />
                <Text style={s.mutedText}>Loading installed desktop agents…</Text>
              </View>
            ) : agents.length === 0 ? (
              <Text style={s.mutedText}>No installed coding agents found on the desktop.</Text>
            ) : (
              <View style={s.agentWrap}>
                {agents.map((agent) => {
                  const active = agent.id === selectedAgent;
                  return (
                    <Pressable
                      key={agent.id}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      disabled={sending}
                      onPress={() => setSelectedAgent(agent.id)}
                      style={[s.agentChip, active && s.agentChipActive]}
                    >
                      <AgentMark brand={agent.brand} name={agent.name} size={15} color={active ? t.onAccent : t.text} fallback />
                      <Text style={[s.agentChipText, active && s.agentChipTextActive]}>{agent.name}</Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            <Text style={[s.fieldLabel, { marginTop: 14 }]}>PROMPT</Text>
            <TextInput
              value={prompt}
              onChangeText={setPrompt}
              multiline
              editable={!sending}
              placeholder="What should the agent do?"
              placeholderTextColor={t.textMuted}
              style={s.promptInput}
            />
            {!!error && <Text accessibilityRole="alert" style={s.errorInline}>{error}</Text>}
          </ScrollView>

          <View style={s.modalFooter}>
            <Pressable
              accessibilityRole="button"
              disabled={sending || !client || !prompt.trim() || agents.length === 0}
              onPress={() => void submit()}
              style={({ pressed }) => [
                s.primaryCta,
                (sending || !client || !prompt.trim() || agents.length === 0) && { opacity: 0.5 },
                pressed && { opacity: 0.85 },
              ]}
            >
              {sending ? (
                <ActivityIndicator size="small" color={t.onAccent} />
              ) : (
                <Ionicons name="sparkles-outline" size={17} color={t.onAccent} />
              )}
              <Text style={s.primaryCtaText}>{sending ? 'Starting agent…' : 'Send & open chat'}</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

/** GitHub Issues, Pull Requests, and Actions feed with live sync, filtering, full details, and Send to Agent. */
export default function TaskTools({
  theme: t,
  project,
  section,
  client,
  topInset,
  bottom,
  hPad,
  onSendToAgent,
}: {
  theme: Theme;
  project?: ProjectEntry;
  section: Exclude<Section, 'tasks'>;
  client: GatewayClient | null;
  topInset: number;
  bottom: number;
  hPad: number;
  onSendToAgent: (draft: SendAgentDraft) => void;
}) {
  const s = useMemo(() => createStyles(t), [t]);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Entry[]>();
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<string>(section === 'actions' ? 'all' : 'open');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  // Detail modal state
  const [selected, setSelected] = useState<Entry | null>(null);
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const [jobLogs, setJobLogs] = useState<Record<number, string>>({});
  const [loadingLogId, setLoadingLogId] = useState<number | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ uri: string; label?: string } | null>(null);

  const id = project?.id;
  const reqSeq = useRef(0);
  const detailSeq = useRef(0);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setAppActive(next === 'active'));
    return () => sub.remove();
  }, []);

  // Reset filters when section or project changes
  useEffect(() => {
    setPage(1);
    setSearch('');
    setBranchFilter('all');
    setFilter(section === 'actions' ? 'all' : 'open');
    setSelected(null);
    setDetail(null);
    setItems(undefined);
    setError('');
  }, [section, id]);

  const fetchList = useCallback(
    async (mode: 'initial' | 'manual' | 'poll' = 'initial') => {
      if (!client || !id) return;
      const seq = ++reqSeq.current;
      if (mode === 'initial') {
        setLoading(true);
        setError('');
      } else if (mode === 'manual') {
        setRefreshing(true);
        setError('');
      }
      try {
        const stateParam =
          section === 'issues' && (filter === 'open' || filter === 'closed' || filter === 'all')
            ? filter
            : 'all';
        const result = await client.call<{ items: Entry[] }>(
          'tasks.github',
          {
            projectId: id,
            section,
            state: stateParam,
            page,
          },
          65000,
        );
        if (seq !== reqSeq.current) return;
        setItems(result.items ?? []);
        setLastSyncedAt(Date.now());
        setError('');
        setSelected((cur) => {
          if (!cur) return null;
          return (result.items ?? []).find((e) => e.id === cur.id) ?? cur;
        });
      } catch (e) {
        if (seq !== reqSeq.current) return;
        if (mode !== 'poll') setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === reqSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [client, id, section, filter, page],
  );

  // Initial load + desktop event listener
  useEffect(() => {
    if (!client || !id) return;
    void fetchList('initial');
    const off = client.on((event, data) => {
      if (event === 'desktop.changed' && data?.scopes?.includes('tasks')) {
        void fetchList('poll');
      }
    });
    return () => {
      reqSeq.current += 1;
      off();
    };
  }, [client, id, fetchList]);

  // Live background polling for list
  const hasActiveItems = useMemo(
    () => (items ?? []).some((item) => isRunActive(item.runStatus || item.status)),
    [items],
  );

  useEffect(() => {
    if (!client || !id || !appActive || loading || Boolean(error)) return;
    const interval = section === 'actions' && hasActiveItems ? 10000 : 30000;
    const timer = setInterval(() => {
      void fetchList('poll');
    }, interval);
    return () => clearInterval(timer);
  }, [client, id, appActive, loading, error, section, hasActiveItems, fetchList]);

  // Detail fetcher
  const fetchDetail = useCallback(
    async (entry: Entry, mode: 'initial' | 'poll' = 'initial') => {
      if (!client || !id) return;
      const seq = ++detailSeq.current;
      if (mode === 'initial') {
        setDetailLoading(true);
        setDetailError('');
      }
      try {
        const res = await client.call<DetailPayload>(
          'tasks.github.detail',
          {
            projectId: id,
            section,
            id: entry.id,
            number: entry.number,
            headSha: entry.headSha,
          },
          65000,
        );
        if (seq !== detailSeq.current) return;
        setDetail(res);
        setDetailError('');
      } catch (e) {
        if (seq !== detailSeq.current) return;
        if (mode !== 'poll') setDetailError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === detailSeq.current) setDetailLoading(false);
      }
    },
    [client, id, section],
  );

  useEffect(() => {
    if (!selected) {
      setDetail(null);
      setDetailError('');
      setShowFiles(false);
      setJobLogs({});
      setExpandedLogId(null);
      return;
    }
    void fetchDetail(selected, 'initial');
    return () => {
      detailSeq.current += 1;
    };
  }, [selected?.id, fetchDetail]);

  // Live polling inside the Detail Modal (watches CI checks and workflow jobs live!)
  const detailIsLive = useMemo(() => {
    if (!selected) return false;
    if (section === 'actions') {
      if (isRunActive(selected.runStatus || selected.status)) return true;
      return (detail?.jobs ?? []).some((j) => isRunActive(j.status));
    }
    if (section === 'prs') {
      return (detail?.checks?.running ?? 0) > 0;
    }
    return false;
  }, [selected, section, detail]);

  useEffect(() => {
    if (!selected || !client || !id || !appActive) return;
    const interval = detailIsLive ? 6000 : 25000;
    const timer = setInterval(() => {
      void fetchDetail(selected, 'poll');
    }, interval);
    return () => clearInterval(timer);
  }, [selected, client, id, appActive, detailIsLive, fetchDetail]);

  const uniqueBranches = useMemo(() => {
    if (section !== 'actions') return [];
    const set = new Set<string>();
    for (const item of items ?? []) {
      if (item.headBranch) set.add(item.headBranch);
    }
    return Array.from(set).sort();
  }, [items, section]);

  const filterCounts = useMemo(() => {
    const list = items ?? [];
    const counts: Record<string, number> = { all: list.length };
    if (section === 'prs') {
      counts.open = list.filter((e) => e.state === 'open' && !e.draft).length;
      counts.draft = list.filter((e) => e.draft || e.status === 'draft').length;
      counts.merged = list.filter((e) => e.state === 'merged' || e.status === 'merged').length;
      counts.closed = list.filter((e) => e.state === 'closed' && e.status !== 'merged').length;
    } else if (section === 'actions') {
      counts.active = list.filter((e) => isRunActive(e.runStatus || e.status)).length;
      counts.failed = list.filter((e) => isFailureStatus(e.conclusion || e.status)).length;
      counts.passed = list.filter((e) => (e.conclusion || e.status) === 'success').length;
      counts.cancelled = list.filter((e) => (e.conclusion || e.status) === 'cancelled').length;
    } else {
      counts.open = list.filter((e) => e.status === 'open').length;
      counts.closed = list.filter((e) => e.status === 'closed').length;
    }
    return counts;
  }, [items, section]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (items ?? []).filter((item) => {
      if (section === 'prs' && filter !== 'all') {
        if (filter === 'draft') {
          if (!item.draft && item.status !== 'draft') return false;
        } else if (filter === 'open') {
          if (item.state !== 'open' || item.draft) return false;
        } else if (filter === 'merged') {
          if (item.state !== 'merged' && item.status !== 'merged') return false;
        } else if (filter === 'closed') {
          if (item.state !== 'closed') return false;
        }
      } else if (section === 'actions') {
        if (filter === 'active' && !isRunActive(item.runStatus || item.status)) return false;
        if (filter === 'failed' && !isFailureStatus(item.conclusion || item.status)) return false;
        if (filter === 'passed' && (item.conclusion || item.status) !== 'success') return false;
        if (filter === 'cancelled' && (item.conclusion || item.status) !== 'cancelled') return false;
        if (branchFilter !== 'all' && item.headBranch !== branchFilter) return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        String(item.number).includes(q) ||
        (item.author || '').toLowerCase().includes(q) ||
        (item.headBranch || '').toLowerCase().includes(q) ||
        (item.baseBranch || '').toLowerCase().includes(q) ||
        (item.workflowName || '').toLowerCase().includes(q) ||
        (item.detail || '').toLowerCase().includes(q) ||
        (item.labels ?? []).some((l) => l.name.toLowerCase().includes(q))
      );
    });
  }, [items, section, filter, branchFilter, search]);

  async function toggleJobLog(jobId: number) {
    if (expandedLogId === jobId) {
      setExpandedLogId(null);
      return;
    }
    setExpandedLogId(jobId);
    if (jobLogs[jobId] !== undefined || !client || !id) return;
    setLoadingLogId(jobId);
    try {
      const res = await client.call<{ log: string }>(
        'tasks.github.detail',
        { projectId: id, section: 'actions', jobId },
        65000,
      );
      setJobLogs((prev) => ({ ...prev, [jobId]: res.log || '(Empty log)' }));
    } catch (e) {
      setJobLogs((prev) => ({ ...prev, [jobId]: `Could not load log: ${e instanceof Error ? e.message : String(e)}` }));
    } finally {
      setLoadingLogId((cur) => (cur === jobId ? null : cur));
    }
  }

  async function runWorkflowControl(action: 'rerun' | 'cancel', run: Entry) {
    if (!client || !id || actionBusy) return;
    setActionBusy(true);
    setDetailError('');
    try {
      await client.call('tasks.github.action', { projectId: id, action, runId: run.id }, 65000);
      void fetchList('poll');
      void fetchDetail(run, 'poll');
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  }

  function dispatchItem(entry: Entry, activeDetail?: DetailPayload | null) {
    if (!id) return;
    const prefix = section === 'issues' ? `Issue #${entry.number}` : section === 'prs' ? `PR #${entry.number}` : `Action #${entry.number}`;
    const prompt = buildAgentPrompt(section, entry, activeDetail, jobLogs);
    setSelected(null);
    onSendToAgent({
      projectId: id,
      title: `${prefix}: ${entry.title}`,
      subtitle: `${project?.name || 'Project'} · ${prefix}`,
      prompt,
    });
  }

  if (!client || !id) {
    return (
      <View style={[s.emptyStateWrap, { paddingTop: topInset + 12, paddingHorizontal: hPad }]}>
        <View style={s.emptyCard}>
          <Ionicons name={client ? 'folder-open-outline' : 'cloud-offline-outline'} size={24} color={t.textSecondary} />
          <Text style={s.emptyTitle}>{client ? 'Choose a project' : 'Desktop offline'}</Text>
          <Text style={s.emptyText}>
            {client
              ? `Select a project in the top bar to view its GitHub ${section === 'prs' ? 'pull requests' : section}.`
              : 'Connect to Spacron on your computer to view live GitHub activity.'}
          </Text>
        </View>
      </View>
    );
  }

  const filterChips = section === 'issues' ? ISSUE_FILTERS : section === 'prs' ? PR_FILTERS : ACTION_FILTERS;
  const searchPlaceholder =
    section === 'issues'
      ? 'Search issues, #number, label…'
      : section === 'prs'
      ? 'Search PRs, branch, author…'
      : 'Search runs, workflow, branch…';

  const activeDetailEntry = (section === 'issues' ? detail?.issue : section === 'prs' ? detail?.pr : selected) ?? selected;

  return (
    <View style={s.flex1}>
      <FlatList
        style={s.flex1}
        data={filteredItems}
        keyExtractor={(e) => String(e.id)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: topInset, paddingHorizontal: hPad, paddingBottom: bottom, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void fetchList('manual')} tintColor={t.textSecondary} />}
        ListHeaderComponent={
          <View style={s.filterHeader}>
            <View style={s.searchRow}>
              <View style={[s.searchBox, s.flex1]}>
                <Ionicons name="search-outline" size={16} color={t.textSecondary} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder={searchPlaceholder}
                  placeholderTextColor={t.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={s.searchInput}
                />
                {search ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8} onPress={() => setSearch('')}>
                    <Ionicons name="close-circle" size={17} color={t.textSecondary} />
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Refresh"
                onPress={() => void fetchList('manual')}
                style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}
              >
                <Ionicons name="refresh-outline" size={18} color={t.text} />
              </Pressable>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipsRow}>
              <View style={s.livePill}>
                <View style={[s.liveDot, { backgroundColor: hasActiveItems ? t.warning : t.success }]} />
                <Text style={s.liveText}>
                  {hasActiveItems ? 'Live · 10s' : lastSyncedAt ? 'Live' : 'Connecting'}
                </Text>
              </View>
              {filterChips.map((chip) => {
                const active = filter === chip.key;
                const count = filterCounts[chip.key];
                const showCount = section !== 'issues' || chip.key === filter;
                return (
                  <Pressable
                    key={chip.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setFilter(chip.key);
                      if (section === 'issues') setPage(1);
                    }}
                    style={[s.filterChip, active && s.filterChipActive]}
                  >
                    <Text style={[s.filterChipText, active && s.filterChipTextActive]}>
                      {chip.label}
                      {showCount && count !== undefined ? ` (${count})` : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {section === 'actions' && uniqueBranches.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipsRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: branchFilter === 'all' }}
                  onPress={() => setBranchFilter('all')}
                  style={[s.branchChip, branchFilter === 'all' && s.filterChipActive]}
                >
                  <Ionicons name="git-branch-outline" size={12} color={branchFilter === 'all' ? t.onAccent : t.textSecondary} />
                  <Text style={[s.branchChipText, branchFilter === 'all' && s.filterChipTextActive]}>All branches</Text>
                </Pressable>
                {uniqueBranches.map((branch) => {
                  const active = branchFilter === branch;
                  return (
                    <Pressable
                      key={branch}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setBranchFilter(branch)}
                      style={[s.branchChip, active && s.filterChipActive]}
                    >
                      <Text numberOfLines={1} style={[s.branchChipText, active && s.filterChipTextActive]}>{branch}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          loading && !items ? (
            <View style={s.emptyCard}>
              <ActivityIndicator color={t.textSecondary} />
              <Text style={s.emptyText}>Loading {section === 'prs' ? 'pull requests' : section}…</Text>
            </View>
          ) : error ? (
            <View style={s.errorCard}>
              <View style={s.inlineRow}>
                <Ionicons name="alert-circle-outline" size={19} color={t.error} />
                <Text selectable style={[s.errorInline, s.flex1]}>{error}</Text>
              </View>
              <Pressable onPress={() => void fetchList('manual')} style={s.smallPillBtn}>
                <Ionicons name="refresh-outline" size={14} color={t.text} />
                <Text style={s.smallPillText}>Try again</Text>
              </Pressable>
            </View>
          ) : (
            <View style={s.emptyCard}>
              <Ionicons name="checkmark-done-outline" size={22} color={t.textMuted} />
              <Text style={s.emptyTitle}>Nothing matching this filter</Text>
              <Text style={s.emptyText}>
                {search ? 'Try clearing your search or switching status filters.' : `No ${section === 'prs' ? 'pull requests' : section} found on this page.`}
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => {
          const meta = statusMeta(item.status, t);
          return (
            <Pressable
              accessibilityRole="button"
              onPress={() => setSelected(item)}
              style={({ pressed }) => [s.itemCard, pressed && { backgroundColor: t.raised }]}
            >
              <View style={s.cardTopRow}>
                <Text style={s.numberText}>#{item.number}</Text>
                <View style={[s.statusBadge, { backgroundColor: meta.tint }]}>
                  <Ionicons name={meta.icon} size={12} color={meta.color} />
                  <Text style={[s.statusText, { color: meta.color }]}>{meta.label}</Text>
                </View>
                <View style={s.flex1} />
                <Text style={s.timeText}>{relativeTime(item.updated)}</Text>
                <Ionicons name="chevron-forward" size={14} color={t.textMuted} />
              </View>

              <Text style={s.cardTitle} numberOfLines={2}>{item.title}</Text>

              {!!item.detail && <Text style={s.cardSub} numberOfLines={1} ellipsizeMode="middle">{item.detail}</Text>}

              {section === 'prs' && (item.additions !== undefined || item.changedFiles !== undefined) ? (
                <View style={s.statsRow}>
                  {item.additions !== undefined ? <Text style={[s.statAdd, { color: t.success }]}>+{item.additions}</Text> : null}
                  {item.deletions !== undefined ? <Text style={[s.statDel, { color: t.error }]}>-{item.deletions}</Text> : null}
                  {item.changedFiles !== undefined ? <Text style={s.statFiles}>{item.changedFiles} files</Text> : null}
                </View>
              ) : null}

              {item.labels && item.labels.length > 0 ? (
                <View style={s.labelsRow}>
                  {item.labels.slice(0, 4).map((lbl) => (
                    <View key={lbl.name} style={s.labelPill}>
                      <View style={[s.labelDot, { backgroundColor: lbl.color ? `#${lbl.color.replace(/^#/, '')}` : t.textMuted }]} />
                      <Text numberOfLines={1} style={s.labelText}>{lbl.name}</Text>
                    </View>
                  ))}
                </View>
              ) : null}

              <View style={s.cardActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Send #${item.number} to agent`}
                  onPress={(e) => {
                    e.stopPropagation();
                    dispatchItem(item);
                  }}
                  style={({ pressed }) => [s.smallPillBtn, pressed && s.iconBtnPressed]}
                >
                  <Ionicons name="sparkles-outline" size={13} color={t.text} />
                  <Text style={s.smallPillText}>Send to agent</Text>
                </Pressable>
                <View style={s.flex1} />
                <Text style={s.tapHint}>Details</Text>
              </View>
            </Pressable>
          );
        }}
        ListFooterComponent={
          (items?.length ?? 0) > 0 && (page > 1 || (items?.length ?? 0) >= 30) ? (
            <View style={s.pagerRow}>
              {page > 1 ? (
                <Pressable onPress={() => setPage((p) => Math.max(1, p - 1))} style={s.smallPillBtn}>
                  <Ionicons name="chevron-back" size={14} color={t.text} />
                  <Text style={s.smallPillText}>Previous</Text>
                </Pressable>
              ) : null}
              <Text style={s.timeText}>Page {page}</Text>
              {(items?.length ?? 0) >= 30 ? (
                <Pressable onPress={() => setPage((p) => p + 1)} style={s.smallPillBtn}>
                  <Text style={s.smallPillText}>Next</Text>
                  <Ionicons name="chevron-forward" size={14} color={t.text} />
                </Pressable>
              ) : null}
            </View>
          ) : null
        }
      />

      {/* Full Detail Modal for Issues, PRs, and Actions */}
      <Modal
        visible={Boolean(selected)}
        animationType="slide"
        onRequestClose={() => setSelected(null)}
        supportedOrientations={['portrait', 'landscape']}
      >
        <SafeAreaView style={s.modalRoot}>
          {activeDetailEntry ? (() => {
            const meta = statusMeta(activeDetailEntry.status, t);
            const activeRun = section === 'actions' && isRunActive(activeDetailEntry.runStatus || activeDetailEntry.status);
            return (
              <>
                <View style={s.modalHeader}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Back"
                    hitSlop={6}
                    onPress={() => setSelected(null)}
                    style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}
                  >
                    <Ionicons name="arrow-back" size={20} color={t.text} />
                  </Pressable>
                  <View style={s.flex1}>
                    <View style={s.inlineRow}>
                      <Text style={s.modalTitle}>
                        {section === 'issues' ? 'Issue' : section === 'prs' ? 'PR' : 'Run'} #{activeDetailEntry.number}
                      </Text>
                      <View style={[s.statusBadge, { backgroundColor: meta.tint }]}>
                        <Ionicons name={meta.icon} size={11} color={meta.color} />
                        <Text style={[s.statusText, { color: meta.color }]}>{meta.label}</Text>
                      </View>
                      {detailIsLive ? (
                        <View style={s.liveDotOnly}>
                          <View style={[s.liveDot, { backgroundColor: t.warning }]} />
                          <Text style={s.liveMini}>Live</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={s.modalSub} numberOfLines={1}>{project?.name}</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Refresh details"
                    hitSlop={6}
                    onPress={() => selected && void fetchDetail(selected, 'initial')}
                    style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}
                  >
                    <Ionicons name="refresh-outline" size={18} color={t.text} />
                  </Pressable>
                </View>

                <ScrollView style={s.flex1} contentContainerStyle={s.detailBody}>
                  <Text selectable style={s.detailTitle}>{activeDetailEntry.title}</Text>

                  <View style={s.metaWrap}>
                    {activeDetailEntry.author ? (
                      <View style={s.metaChip}>
                        <Ionicons name="person-outline" size={12} color={t.textSecondary} />
                        <Text style={s.metaChipText}>@{activeDetailEntry.author}</Text>
                      </View>
                    ) : null}
                    {activeDetailEntry.headBranch ? (
                      <View style={s.metaChip}>
                        <Ionicons name="git-branch-outline" size={12} color={t.textSecondary} />
                        <Text style={s.metaChipText} numberOfLines={1}>
                          {activeDetailEntry.baseBranch
                            ? `${activeDetailEntry.headBranch} → ${activeDetailEntry.baseBranch}`
                            : activeDetailEntry.headBranch}
                        </Text>
                      </View>
                    ) : null}
                    {activeDetailEntry.headSha ? (
                      <View style={s.metaChip}>
                        <Text style={[s.metaChipText, { fontFamily: MONO }]}>{activeDetailEntry.headSha.slice(0, 7)}</Text>
                      </View>
                    ) : null}
                    {activeDetailEntry.updated ? (
                      <View style={s.metaChip}>
                        <Ionicons name="time-outline" size={12} color={t.textSecondary} />
                        <Text style={s.metaChipText}>{relativeTime(activeDetailEntry.updated)}</Text>
                      </View>
                    ) : null}
                  </View>

                  {activeDetailEntry.labels && activeDetailEntry.labels.length > 0 ? (
                    <View style={s.labelsRow}>
                      {activeDetailEntry.labels.map((lbl) => (
                        <View key={lbl.name} style={s.labelPill}>
                          <View style={[s.labelDot, { backgroundColor: lbl.color ? `#${lbl.color.replace(/^#/, '')}` : t.textMuted }]} />
                          <Text style={s.labelText}>{lbl.name}</Text>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  {section === 'prs' && detail?.pr && (detail.pr.additions !== undefined || detail.pr.changedFiles !== undefined) ? (
                    <View style={s.infoCard}>
                      <View style={s.statsRow}>
                        {detail.pr.additions !== undefined ? <Text style={[s.statAdd, { color: t.success }]}>+{detail.pr.additions}</Text> : null}
                        {detail.pr.deletions !== undefined ? <Text style={[s.statDel, { color: t.error }]}>-{detail.pr.deletions}</Text> : null}
                        {detail.pr.changedFiles !== undefined ? <Text style={s.statFiles}>{detail.pr.changedFiles} changed files</Text> : null}
                        <View style={s.flex1} />
                        {detail.pr.mergeable !== undefined ? (
                          <Text style={[s.statFiles, { color: detail.pr.mergeable ? t.success : t.warning }]}>
                            {detail.pr.mergeable ? 'Mergeable' : detail.pr.mergeableState || 'Conflicts'}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  ) : null}

                  {section === 'actions' ? (
                    <View style={s.inlineRow}>
                      {activeRun ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={actionBusy}
                          onPress={() => void runWorkflowControl('cancel', activeDetailEntry)}
                          style={({ pressed }) => [s.smallPillBtn, pressed && s.iconBtnPressed, actionBusy && { opacity: 0.5 }]}
                        >
                          <Ionicons name="stop-circle-outline" size={15} color={t.error} />
                          <Text style={[s.smallPillText, { color: t.error }]}>Cancel run</Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          disabled={actionBusy}
                          onPress={() => void runWorkflowControl('rerun', activeDetailEntry)}
                          style={({ pressed }) => [s.smallPillBtn, pressed && s.iconBtnPressed, actionBusy && { opacity: 0.5 }]}
                        >
                          <Ionicons name="refresh-outline" size={15} color={t.text} />
                          <Text style={s.smallPillText}>Re-run workflow</Text>
                        </Pressable>
                      )}
                    </View>
                  ) : null}

                  {detailLoading && !detail ? (
                    <View style={s.inlineRow}>
                      <ActivityIndicator size="small" color={t.textSecondary} />
                      <Text style={s.mutedText}>Loading live details…</Text>
                    </View>
                  ) : null}

                  {!!detailError && <Text selectable style={s.errorInline}>{detailError}</Text>}

                  {/* PR Checks */}
                  {section === 'prs' && detail?.checks && detail.checks.total > 0 ? (
                    <View style={s.infoCard}>
                      <View style={s.sectionHeadRow}>
                        <Text style={s.fieldLabel}>CHECKS ({detail.checks.passed}/{detail.checks.total})</Text>
                        {detail.checks.failed > 0 ? <Text style={[s.statDel, { color: t.error }]}>{detail.checks.failed} failed</Text> : null}
                        {detail.checks.running > 0 ? <Text style={[s.statDel, { color: t.warning }]}>{detail.checks.running} running</Text> : null}
                      </View>
                      {detail.checks.checks.map((chk) => {
                        const cm = statusMeta(chk.conclusion || chk.status, t);
                        return (
                          <Pressable
                            key={chk.id}
                            disabled={!chk.htmlUrl}
                            onPress={() => chk.htmlUrl && void Linking.openURL(chk.htmlUrl).catch(() => {})}
                            style={s.checkRow}
                          >
                            <Ionicons name={cm.icon} size={15} color={cm.color} />
                            <Text numberOfLines={1} style={[s.checkName, s.flex1]}>{chk.name}</Text>
                            <Text style={[s.timeText, { color: cm.color }]}>{cm.label}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}

                  {/* PR Changed Files */}
                  {section === 'prs' && detail?.files && detail.files.length > 0 ? (
                    <View style={s.infoCard}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setShowFiles((v) => !v)}
                        style={s.sectionHeadRow}
                      >
                        <Text style={s.fieldLabel}>CHANGED FILES ({detail.files.length})</Text>
                        <View style={s.flex1} />
                        <Ionicons name={showFiles ? 'chevron-up' : 'chevron-down'} size={16} color={t.textSecondary} />
                      </Pressable>
                      {showFiles ? detail.files.map((f) => (
                        <View key={f.filename} style={s.checkRow}>
                          <Text style={[s.fileStatus, { color: f.status === 'added' ? t.success : f.status === 'removed' ? t.error : t.textSecondary }]}>
                            {f.status.slice(0, 1).toUpperCase()}
                          </Text>
                          <Text numberOfLines={1} ellipsizeMode="middle" style={[s.checkName, s.flex1, { fontFamily: MONO, fontSize: 12 }]}>
                            {f.filename}
                          </Text>
                          <Text style={[s.statAdd, { color: t.success, fontSize: 11.5 }]}>+{f.additions}</Text>
                          <Text style={[s.statDel, { color: t.error, fontSize: 11.5 }]}>-{f.deletions}</Text>
                        </View>
                      )) : null}
                    </View>
                  ) : null}

                  {/* Actions Jobs & Steps */}
                  {section === 'actions' && detail?.jobs ? (
                    <View style={{ gap: 10 }}>
                      <Text style={s.fieldLabel}>JOBS ({detail.jobs.length})</Text>
                      {detail.jobs.length === 0 ? (
                        <Text style={s.mutedText}>No jobs reported yet.</Text>
                      ) : detail.jobs.map((job) => {
                        const jm = statusMeta(job.conclusion || job.status, t);
                        const logOpen = expandedLogId === job.id;
                        return (
                          <View key={job.id} style={s.infoCard}>
                            <View style={s.sectionHeadRow}>
                              <Ionicons name={jm.icon} size={16} color={jm.color} />
                              <Text style={[s.cardTitle, s.flex1, { fontSize: 14.5 }]}>{job.name}</Text>
                              <Text style={[s.timeText, { color: jm.color }]}>{jm.label}</Text>
                            </View>
                            {job.failureReason ? <Text style={s.errorInline}>{job.failureReason}</Text> : null}
                            {job.steps.map((step) => {
                              const sm = statusMeta(step.conclusion || step.status, t);
                              return (
                                <View key={step.number} style={s.stepRow}>
                                  <Ionicons name={sm.icon} size={13} color={sm.color} />
                                  <Text numberOfLines={1} style={[s.stepName, s.flex1]}>{step.name}</Text>
                                </View>
                              );
                            })}
                            <View style={[s.inlineRow, { marginTop: 4 }]}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => void toggleJobLog(job.id)}
                                style={({ pressed }) => [s.smallPillBtn, pressed && s.iconBtnPressed]}
                              >
                                <Ionicons name="terminal-outline" size={13} color={t.text} />
                                <Text style={s.smallPillText}>{logOpen ? 'Hide log' : 'View log'}</Text>
                              </Pressable>
                            </View>
                            {logOpen ? (
                              loadingLogId === job.id ? (
                                <ActivityIndicator size="small" color={t.textSecondary} style={{ marginTop: 6 }} />
                              ) : (
                                <ScrollView horizontal style={s.logBox}>
                                  <Text selectable style={s.logText}>{jobLogs[job.id] ?? ''}</Text>
                                </ScrollView>
                              )
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {/* Issue / PR Description */}
                  {section !== 'actions' ? (
                    <View style={s.infoCard}>
                      <Text style={s.fieldLabel}>DESCRIPTION</Text>
                      {activeDetailEntry.body?.trim() ? (
                        <Reply
                          text={activeDetailEntry.body}
                          theme={t}
                          onImagePress={(uri, label) => setPreviewImage({ uri, label })}
                        />
                      ) : (
                        <Text style={s.mutedText}>No description provided.</Text>
                      )}
                    </View>
                  ) : null}

                  {/* Issue / PR Comments */}
                  {section !== 'actions' && detail?.comments && detail.comments.length > 0 ? (
                    <View style={{ gap: 10 }}>
                      <Text style={s.fieldLabel}>COMMENTS ({detail.comments.length})</Text>
                      {detail.comments.map((c) => (
                        <View key={c.id} style={s.infoCard}>
                          <View style={s.sectionHeadRow}>
                            <Text style={s.commentAuthor}>@{c.author || 'unknown'}</Text>
                            <View style={s.flex1} />
                            <Text style={s.timeText}>{relativeTime(c.created)}</Text>
                          </View>
                          {c.path ? (
                            <Text style={[s.timeText, { fontFamily: MONO }]} numberOfLines={1} ellipsizeMode="middle">
                              {c.path}{c.line ? `:${c.line}` : ''}
                            </Text>
                          ) : null}
                          <Reply
                            text={c.body}
                            theme={t}
                            onImagePress={(uri, label) => setPreviewImage({ uri, label })}
                          />
                        </View>
                      ))}
                    </View>
                  ) : null}
                </ScrollView>

                <View style={s.modalFooterRow}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => dispatchItem(activeDetailEntry, detail)}
                    style={({ pressed }) => [s.primaryCta, s.flex1, pressed && { opacity: 0.85 }]}
                  >
                    <Ionicons name="sparkles-outline" size={17} color={t.onAccent} />
                    <Text style={s.primaryCtaText}>Send to agent</Text>
                  </Pressable>
                  {/^https?:\/\//i.test(activeDetailEntry.url) ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open on GitHub"
                      onPress={() => void Linking.openURL(activeDetailEntry.url).catch(() => setDetailError('Cannot open link'))}
                      style={({ pressed }) => [s.secondaryCta, pressed && s.iconBtnPressed]}
                    >
                      <Ionicons name="open-outline" size={17} color={t.text} />
                      <Text style={s.secondaryCtaText}>GitHub</Text>
                    </Pressable>
                  ) : null}
                </View>

                <ImageLightbox uri={previewImage?.uri} label={previewImage?.label} onClose={() => setPreviewImage(null)} />
              </>
            );
          })() : null}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const createStyles = (t: Theme) => {
  const glassBg = t.isDark ? 'rgba(22,22,27,0.92)' : 'rgba(255,255,255,0.93)';
  const glassBorder = t.borderStrong;
  return StyleSheet.create({
    flex1: { flex: 1, minWidth: 0 },
    topOverlay: { position: 'absolute', top: 6, left: 0, right: 0, zIndex: 25, gap: 8 },
    glassBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      padding: 4,
      backgroundColor: glassBg,
      borderRadius: 26,
      borderWidth: 1,
      borderColor: glassBorder,
      shadowColor: '#000000',
      shadowOpacity: t.isDark ? 0.42 : 0.1,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    glassPicker: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: 38,
      borderRadius: 20,
      paddingHorizontal: 12,
      minWidth: 0,
    },
    pickerTitle: { color: t.text, fontSize: 15, fontWeight: '600' },
    filesPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 34,
      paddingHorizontal: 12,
      marginRight: 2,
      borderRadius: 18,
      backgroundColor: t.raised,
      borderWidth: 1,
      borderColor: t.border,
    },
    filesPillText: { color: t.text, fontSize: 13, fontWeight: '600' },
    dropdownMenu: {
      overflow: 'hidden',
      backgroundColor: glassBg,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: glassBorder,
      shadowColor: '#000000',
      shadowOpacity: t.isDark ? 0.5 : 0.14,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 14,
    },
    dropdownRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
    dropdownBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
    dropdownTitle: { color: t.text, fontSize: 15, fontWeight: '500' },
    dropdownSub: { color: t.textSecondary, fontSize: 12, marginTop: 1 },
    switchRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    roundButton: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: glassBg,
      borderWidth: 1,
      borderColor: glassBorder,
    },
    sectionGlassBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      padding: 3,
      backgroundColor: glassBg,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: glassBorder,
      shadowColor: '#000000',
      shadowOpacity: t.isDark ? 0.34 : 0.08,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    sectionTab: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 7,
      paddingHorizontal: 6,
      borderRadius: 999,
    },
    sectionTabActive: { backgroundColor: t.accent },
    sectionTabText: { color: t.textSecondary, fontSize: 13, fontWeight: '600' },
    sectionTabTextActive: { color: t.onAccent },
    // Quieter than the Tasks/Automations switch above it.
    subTabActive: { backgroundColor: t.pressed },
    subTabTextActive: { color: t.text },
    filterHeader: { gap: 8, paddingBottom: 4 },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: t.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: t.border,
      paddingHorizontal: 12,
      minHeight: 40,
    },
    searchInput: { flex: 1, minWidth: 0, color: t.text, fontSize: 14.5, paddingVertical: 7 },
    iconBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconBtnPressed: { backgroundColor: t.active },
    chipsRow: { gap: 7, alignItems: 'center', paddingVertical: 1 },
    livePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
    },
    liveDot: { width: 6.5, height: 6.5, borderRadius: 4 },
    liveText: { color: t.textSecondary, fontSize: 12, fontWeight: '600' },
    liveDotOnly: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    liveMini: { color: t.warning, fontSize: 11.5, fontWeight: '600' },
    filterChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
    },
    filterChipActive: { backgroundColor: t.accent, borderColor: t.accent },
    filterChipText: { color: t.textSecondary, fontSize: 12.5, fontWeight: '600' },
    filterChipTextActive: { color: t.onAccent },
    branchChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
      maxWidth: 180,
    },
    branchChipText: { color: t.textSecondary, fontSize: 12, fontWeight: '500' },
    itemCard: {
      backgroundColor: t.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: t.border,
      padding: 14,
      gap: 7,
    },
    cardTopRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    numberText: { color: t.textSecondary, fontSize: 12.5, fontWeight: '700', fontFamily: MONO },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
    },
    statusText: { fontSize: 11.5, fontWeight: '600', textTransform: 'capitalize' },
    timeText: { color: t.textMuted, fontSize: 12 },
    cardTitle: { color: t.text, fontSize: 15.5, fontWeight: '600', lineHeight: 21, letterSpacing: -0.15 },
    cardSub: { color: t.textSecondary, fontSize: 12.5 },
    statsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    statAdd: { fontSize: 12.5, fontWeight: '700', fontFamily: MONO },
    statDel: { fontSize: 12.5, fontWeight: '700', fontFamily: MONO },
    statFiles: { color: t.textSecondary, fontSize: 12.5, fontWeight: '500' },
    labelsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    labelPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      backgroundColor: t.raised,
      borderWidth: 1,
      borderColor: t.border,
      maxWidth: 160,
    },
    labelDot: { width: 7, height: 7, borderRadius: 4 },
    labelText: { color: t.textSecondary, fontSize: 11.5, fontWeight: '600' },
    cardActions: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingTop: 4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      marginTop: 2,
    },
    smallPillBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 5,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: t.raised,
      borderWidth: 1,
      borderColor: t.border,
    },
    smallPillText: { color: t.text, fontSize: 12.5, fontWeight: '600' },
    tapHint: { color: t.textMuted, fontSize: 12, fontWeight: '500' },
    pagerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, paddingTop: 6 },
    emptyStateWrap: { flex: 1 },
    emptyCard: {
      backgroundColor: t.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: t.border,
      padding: 22,
      alignItems: 'center',
      gap: 8,
    },
    emptyTitle: { color: t.text, fontSize: 15.5, fontWeight: '600' },
    emptyText: { color: t.textSecondary, fontSize: 13.5, textAlign: 'center', lineHeight: 19 },
    errorCard: {
      backgroundColor: t.errorTint,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: t.border,
      padding: 14,
      gap: 10,
    },
    errorInline: { color: t.error, fontSize: 13.5, lineHeight: 19 },
    modalRoot: { flex: 1, backgroundColor: t.bg },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 16,
      paddingVertical: 11,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.border,
    },
    modalTitle: { color: t.text, fontSize: 16.5, fontWeight: '700', letterSpacing: -0.2 },
    modalSub: { color: t.textSecondary, fontSize: 12.5 },
    detailBody: { padding: 16, gap: 14, paddingBottom: 36 },
    detailTitle: { color: t.text, fontSize: 19, fontWeight: '700', lineHeight: 25, letterSpacing: -0.3 },
    metaWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    metaChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
      maxWidth: '100%',
    },
    metaChipText: { color: t.textSecondary, fontSize: 12, fontWeight: '500' },
    infoCard: {
      backgroundColor: t.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: t.border,
      padding: 14,
      gap: 10,
    },
    sectionHeadRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    fieldLabel: { color: t.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
    checkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
    },
    checkName: { color: t.text, fontSize: 13.5 },
    fileStatus: { fontSize: 11.5, fontWeight: '700', fontFamily: MONO, width: 14, textAlign: 'center' },
    stepRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: 4 },
    stepName: { color: t.textSecondary, fontSize: 13 },
    logBox: {
      backgroundColor: t.bg,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      maxHeight: 260,
      padding: 10,
    },
    logText: { color: t.text, fontFamily: MONO, fontSize: 11.5, lineHeight: 17 },
    commentAuthor: { color: t.text, fontSize: 13.5, fontWeight: '600' },
    modalFooter: {
      padding: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      backgroundColor: t.bg,
    },
    modalFooterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      backgroundColor: t.bg,
    },
    primaryCta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 46,
      paddingHorizontal: 16,
      borderRadius: 14,
      backgroundColor: t.accent,
    },
    primaryCtaText: { color: t.onAccent, fontSize: 15, fontWeight: '600' },
    secondaryCta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 46,
      paddingHorizontal: 15,
      borderRadius: 14,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
    },
    secondaryCtaText: { color: t.text, fontSize: 14.5, fontWeight: '600' },
    sheetBody: { padding: 16, gap: 10, paddingBottom: 32, width: '100%', maxWidth: 820, alignSelf: 'center' },
    inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    mutedText: { color: t.textSecondary, fontSize: 13.5 },
    agentWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    agentChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 12,
      backgroundColor: t.card,
      borderWidth: 1,
      borderColor: t.border,
    },
    agentChipActive: { backgroundColor: t.accent, borderColor: t.accent },
    agentChipText: { color: t.text, fontSize: 14, fontWeight: '600' },
    agentChipTextActive: { color: t.onAccent },
    promptInput: {
      backgroundColor: t.card,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: t.border,
      color: t.text,
      fontSize: 14.5,
      lineHeight: 21,
      padding: 12,
      minHeight: 160,
      textAlignVertical: 'top',
    },
  });
};
