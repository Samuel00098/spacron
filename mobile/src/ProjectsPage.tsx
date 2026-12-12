import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Theme } from './theme';
import { AgentMark, IconMark } from './BrandIcons';
import { filterProjects, type ProjectEntry, type ProjectSort } from './projectFilter';
import { statusTone, type StatusTone } from './chatStatus';

export type ProjectChat = { id: string; title: string; sub?: string; status?: string; tone?: StatusTone; brand?: string; projectId?: string | null };

const SORTS: { key: ProjectSort; label: string }[] = [
  { key: 'desktop', label: 'Desktop order' }, { key: 'az', label: 'A–Z' }, { key: 'za', label: 'Z–A' }, { key: 'recent', label: 'Recent' },
];

/** The "All projects" page: every desktop project, filterable, reorderable, each expandable to its chats. */
export default function ProjectsPage({ onFiles, revision, removed, theme: t, projects, unavailable, canAct, canTerminal, loadIcon, fetchChats, onOpenChat, onNewChat, onTerminal, onRefresh, onReorder, topInset = 16, bottomInset = 40, activeChatId, sidebarMode = false }: {
  theme: Theme; projects: ProjectEntry[]; unavailable: boolean; canAct: boolean; canTerminal: boolean;
  loadIcon: (kind: 'project' | 'bot', id: string) => Promise<string | null>;
  revision: number; removed: string[];
  fetchChats: (projectId: string) => Promise<ProjectChat[]>;
  onOpenChat: (chat: ProjectChat) => void; onNewChat: (projectId: string) => void; onTerminal: (projectId: string) => void;
  onFiles?: (project:ProjectEntry)=>void;
  onRefresh?: () => void;
  onReorder?: (projectId: string, direction: 'up' | 'down') => Promise<void>;
  topInset?: number;
  bottomInset?: number;
  activeChatId?: string;
  sidebarMode?: boolean;
}) {
  const { width } = useWindowDimensions();
  const compact = sidebarMode || width < 360;
  const wide = !sidebarMode && width >= 720;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ProjectSort>('desktop');
  const [reordering, setReordering] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [reorderError, setReorderError] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [chats, setChats] = useState<Record<string, ProjectChat[] | 'loading' | 'error'>>({});
  const visible = useMemo(() => filterProjects(projects, query, sort), [projects, query, sort]);
  const s = useMemo(() => styles(t), [t]);
  const toneColor: Record<StatusTone, string> = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };
  const toneTint: Record<StatusTone, string> = { ok: t.successTint, warn: t.warningTint, bad: t.errorTint, idle: 'transparent' };

  const versions = useRef<Record<string,number>>({});
  const load = useCallback((id: string) => {
    const version = versions.current[id] = (versions.current[id] ?? 0) + 1;
    setChats((c) => ({ ...c, [id]: c[id] && c[id] !== 'error' ? c[id] : 'loading' }));
    fetchChats(id).then((list) => versions.current[id] === version && setChats((c) => ({ ...c, [id]: list })))
      .catch(() => versions.current[id] === version && setChats((c) => ({ ...c, [id]: 'error' })));
  }, [fetchChats]);

  useEffect(() => {
    for (const id of Object.keys(open)) if (open[id]) load(id);
  }, [revision, load, open]);
  useEffect(() => {
    if (!removed.length) return;
    setChats(current => Object.fromEntries(Object.entries(current).map(([id,rows]) =>
      [id,Array.isArray(rows) ? rows.filter(chat => !removed.includes(chat.id)) : rows])));
  }, [removed]);

  const toggle = (id: string) => {
    const next = !open[id];
    setOpen((o) => ({ ...o, [id]: next }));

  };

  const searching = query.trim().length > 0;
  const canReorderNow = Boolean(onReorder && canAct && sort === 'desktop' && !searching && visible.length > 1);
  const reorderActive = reordering && canReorderNow;

  const move = async (id: string, direction: 'up' | 'down') => {
    if (!onReorder || movingId) return;
    setMovingId(id);
    setReorderError('');
    try {
      await onReorder(id, direction);
    } catch (e) {
      setReorderError(e instanceof Error ? e.message : 'Could not update project order on the desktop.');
    } finally {
      setMovingId(null);
    }
  };

  return (
    <ScrollView
      style={s.body}
      contentContainerStyle={[s.pad, { paddingTop: topInset, paddingBottom: bottomInset, paddingHorizontal: wide ? 24 : compact ? 12 : 16 }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[s.card, s.search]}>
        <Ionicons name="search-outline" size={17} color={t.textSecondary} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Filter projects and chats" placeholderTextColor={t.textMuted}
          autoCapitalize="none" autoCorrect={false} accessibilityLabel="Filter projects" style={s.input} />
        {query ? <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" hitSlop={8} onPress={() => setQuery('')}>
          <Ionicons name="close-circle" size={18} color={t.textSecondary} />
        </Pressable> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.sorts}>
        {SORTS.map((entry) => (
          <Pressable key={entry.key} accessibilityRole="button" accessibilityState={{ selected: sort === entry.key }}
            onPress={() => { setSort(entry.key); if (entry.key !== 'desktop') setReordering(false); }} style={[s.chip, sort === entry.key && s.chipOn]}>
            <Text style={[s.chipText, sort === entry.key && s.chipTextOn]}>{entry.label}</Text>
          </Pressable>
        ))}
        {onReorder && canAct && projects.length > 1 ? (
          <Pressable accessibilityRole="button" accessibilityState={{ selected: reorderActive }}
            accessibilityLabel={reorderActive ? 'Finish reordering projects' : 'Reorder projects'}
            onPress={() => { setSort('desktop'); setQuery(''); setReordering((v) => !v); setReorderError(''); }}
            style={[s.chip, s.chipIcon, reorderActive && s.chipOn]}>
            <Ionicons name="swap-vertical-outline" size={14} color={reorderActive ? t.onAccent : t.textSecondary} />
            <Text style={[s.chipText, reorderActive && s.chipTextOn]}>{reorderActive ? 'Done' : 'Reorder'}</Text>
          </Pressable>
        ) : null}
        {onRefresh ? <Pressable accessibilityRole="button" accessibilityLabel="Refresh projects" onPress={onRefresh} style={s.chip}>
          <Ionicons name="refresh-outline" size={15} color={t.textSecondary} />
        </Pressable> : null}
      </ScrollView>
      {reorderActive && <Text style={s.hint}>Moving a project here updates your desktop sidebar order too.</Text>}
      {!!reorderError && <Text accessibilityRole="alert" style={[s.hint, { color: t.error }]}>{reorderError}</Text>}
      {unavailable && <Text style={s.muted}>Project list requires an updated desktop app.</Text>}
      {!unavailable && visible.length === 0 && <View style={[s.card, s.empty]}>
        <Ionicons name="folder-open-outline" size={24} color={t.textSecondary} />
        <Text style={s.title}>{searching ? 'No matching projects' : 'No projects yet'}</Text>
        <Text style={s.muted}>{searching ? 'Try a different filter.' : 'Add a project on the desktop and it shows up here.'}</Text>
      </View>}
      {visible.map((project, index) => {
        const expanded = !reorderActive && (Boolean(open[project.id]) || (searching && (project.chatTitles ?? []).some((title) => title.toLowerCase().includes(query.trim().toLowerCase())) && open[project.id] !== false));
        const list = chats[project.id];
        const needle = query.trim().toLowerCase();
        const shown: ProjectChat[] | undefined = !Array.isArray(list) ? undefined : needle && !project.name.toLowerCase().includes(needle)
          ? list.filter((chat) => chat.title.toLowerCase().includes(needle)) : list;
        const canUp = index > 0 && visible[index - 1].pinned === project.pinned;
        const canDown = index < visible.length - 1 && visible[index + 1].pinned === project.pinned;
        return (
          <View key={project.id} style={[s.card, s.project]}>
            <View style={[s.head, compact && { paddingRight: 4 }]}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={`${project.name}, ${expanded ? 'collapse' : 'expand'}`}
                disabled={reorderActive}
                style={[s.headMain, compact && { padding: 11, gap: 8 }]} onPress={() => { if (expanded && !open[project.id]) { setOpen((o) => ({ ...o, [project.id]: false })); } else toggle(project.id); }}>
                {!reorderActive && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={15} color={t.textSecondary} />}
                <IconMark kind="project" id={project.id} icon={project.icon} load={loadIcon} size={20} color={t.text} />
                <View style={s.copy}>
                  <Text numberOfLines={1} style={s.title}>{project.name}</Text>
                  {project.chatCount !== undefined ? <Text style={s.muted}>{project.chatCount} {project.chatCount === 1 ? 'chat' : 'chats'}</Text> : null}
                </View>
                {project.pinned ? <Ionicons name="pin" size={13} color={t.textMuted} /> : null}
              </Pressable>
              {reorderActive ? (
                <View style={s.reorderActions}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Move ${project.name} up`}
                    disabled={!canUp || movingId !== null}
                    onPress={() => void move(project.id, 'up')}
                    style={[s.action, (!canUp || movingId !== null) && { opacity: 0.3 }]}>
                    <Ionicons name="arrow-up-outline" size={19} color={t.text} />
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Move ${project.name} down`}
                    disabled={!canDown || movingId !== null}
                    onPress={() => void move(project.id, 'down')}
                    style={[s.action, (!canDown || movingId !== null) && { opacity: 0.3 }]}>
                    <Ionicons name="arrow-down-outline" size={19} color={t.text} />
                  </Pressable>
                </View>
              ) : (
                <>
                  {canAct && <Pressable accessibilityRole="button" accessibilityLabel={`New chat in ${project.name}`} hitSlop={6}
                    onPress={() => onNewChat(project.id)} style={[s.action, compact && s.actionCompact]}>
                    <Ionicons name="add" size={21} color={t.text} />
                  </Pressable>}
                  {canTerminal && <Pressable accessibilityRole="button" accessibilityLabel={`Terminals in ${project.name}`} hitSlop={6}
                    onPress={() => onTerminal(project.id)} style={[s.action, compact && s.actionCompact]}>
                    <Ionicons name="terminal-outline" size={19} color={t.text} />
                  </Pressable>}
                </>
              )}
            </View>
            {expanded && <View style={s.children}>
              {onFiles && <Pressable onPress={()=>onFiles(project)} style={{flexDirection:'row',gap:10,padding:14}}>
                <Ionicons name="folder-open-outline" size={20} color={t.text}/><Text style={{color:t.text}}>Browse files</Text>
              </Pressable>}
              {list === 'loading' || list === undefined ? <ActivityIndicator color={t.textSecondary} style={s.pad2} />
                : list === 'error' ? <Pressable onPress={() => load(project.id)} style={s.pad2}><Text style={s.muted}>Couldn't load chats. Tap to retry.</Text></Pressable>
                  : shown && shown.length === 0 ? <Text style={[s.muted, s.pad2]}>No chats yet. Tap + to start one.</Text>
                    : shown?.map((chat, idx) => {
                      const cTone = chat.tone ?? statusTone(chat.status);
                      const quiet = cTone === 'idle';
                      return (
                        <Pressable key={chat.id} accessibilityRole="button" onPress={() => onOpenChat(chat)}
                          style={({ pressed }) => [s.chat, idx > 0 && s.chatBorder, compact && { paddingHorizontal: 12 }, activeChatId === chat.id && { backgroundColor: t.active }, pressed && s.pressed]}>
                          <View style={s.chatMark}>
                            {chat.brand
                              ? <AgentMark brand={chat.brand} name={chat.sub} size={15} color={t.textSecondary} fallback />
                              : <Ionicons name="chatbubble-ellipses-outline" size={15} color={t.textSecondary} />}
                          </View>
                          <View style={s.copy}>
                            <Text numberOfLines={1} style={s.title}>{chat.title}</Text>
                            {chat.sub ? <Text numberOfLines={1} style={s.muted}>{chat.sub}</Text> : null}
                          </View>
                          {chat.status ? (
                            quiet ? (
                              <View style={s.quietStatus}>
                                <View style={[s.dot, { backgroundColor: t.textMuted }]} />
                                <Text numberOfLines={1} style={s.quietStatusText}>{chat.status.replace(/[_-]/g, ' ')}</Text>
                              </View>
                            ) : (
                              <View style={[s.badge, { backgroundColor: toneTint[cTone] }]}>
                                <View style={[s.dot, { backgroundColor: toneColor[cTone] }]} />
                                <Text numberOfLines={1} style={[s.badgeText, { color: toneColor[cTone] }]}>{chat.status.replace(/[_-]/g, ' ')}</Text>
                              </View>
                            )
                          ) : null}
                          <Ionicons name="chevron-forward" size={14} color={t.textMuted} />
                        </Pressable>
                      );
                    })}
            </View>}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = (t: Theme) => StyleSheet.create({
  body: { flex: 1 },
  pad: { padding: 16, gap: 10, paddingBottom: 40 },
  card: { backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.border },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, minHeight: 46 },
  input: { flex: 1, minWidth: 0, color: t.text, fontSize: 15, paddingVertical: 10 },
  sorts: { gap: 8, paddingVertical: 2 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, justifyContent: 'center' },
  chipIcon: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  chipOn: { backgroundColor: t.accent, borderColor: t.accent },
  chipText: { color: t.textSecondary, fontSize: 13, fontWeight: '600' },
  chipTextOn: { color: t.onAccent },
  hint: { color: t.textSecondary, fontSize: 12, paddingHorizontal: 4 },
  project: { overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', paddingRight: 8, gap: 2 },
  headMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, minWidth: 0 },
  copy: { flex: 1, minWidth: 0 },
  action: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  actionCompact: { width: 36, height: 36 },
  reorderActions: { flexDirection: 'row', alignItems: 'center' },
  children: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  chat: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, paddingHorizontal: 14 },
  chatBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  chatMark: { width: 26, height: 26, borderRadius: 8, backgroundColor: t.raised, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  pressed: { backgroundColor: t.pressed },
  pad2: { padding: 14 },
  empty: { padding: 20, gap: 8, alignItems: 'center' },
  title: { color: t.text, fontSize: 15, fontWeight: '600', letterSpacing: -0.1 },
  muted: { color: t.textSecondary, fontSize: 12.5 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: t.active, flexShrink: 0, maxWidth: '38%' },
  quietStatus: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 },
  quietStatusText: { color: t.textMuted, fontSize: 12, fontWeight: '500' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { color: t.textSecondary, fontSize: 11.5, fontWeight: '600', flexShrink: 1 },
});
