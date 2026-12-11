import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Theme } from './theme';
import { IconMark } from './BrandIcons';
import { filterProjects, type ProjectEntry, type ProjectSort } from './projectFilter';
import { statusTone, type StatusTone } from './chatStatus';

export type ProjectChat = { id: string; title: string; sub?: string; status?: string; tone?: StatusTone; brand?: string; projectId?: string | null };

const SORTS: { key: ProjectSort; label: string }[] = [
  { key: 'desktop', label: 'Desktop order' }, { key: 'az', label: 'A–Z' }, { key: 'za', label: 'Z–A' }, { key: 'recent', label: 'Recent' },
];

/** The "All projects" page: every desktop project, filterable, each expandable to its chats. */
export default function ProjectsPage({ theme: t, projects, unavailable, canAct, canTerminal, loadIcon, fetchChats, onOpenChat, onNewChat, onTerminal, onRefresh, bottomInset = 40 }: {
  theme: Theme; projects: ProjectEntry[]; unavailable: boolean; canAct: boolean; canTerminal: boolean;
  loadIcon: (kind: 'project' | 'bot', id: string) => Promise<string | null>;
  fetchChats: (projectId: string) => Promise<ProjectChat[]>;
  onOpenChat: (chat: ProjectChat) => void; onNewChat: (projectId: string) => void; onTerminal: (projectId: string) => void;
  onRefresh?: () => void;
  bottomInset?: number;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ProjectSort>('desktop');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [chats, setChats] = useState<Record<string, ProjectChat[] | 'loading' | 'error'>>({});
  const visible = useMemo(() => filterProjects(projects, query, sort), [projects, query, sort]);
  const s = useMemo(() => styles(t), [t]);
  const toneColor: Record<StatusTone, string> = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };

  const load = useCallback((id: string) => {
    setChats((c) => ({ ...c, [id]: c[id] && c[id] !== 'error' ? c[id] : 'loading' }));
    fetchChats(id).then((list) => setChats((c) => ({ ...c, [id]: list })))
      .catch(() => setChats((c) => ({ ...c, [id]: 'error' })));
  }, [fetchChats]);

  const toggle = (id: string) => {
    const next = !open[id];
    setOpen((o) => ({ ...o, [id]: next }));
    if (next) load(id);
  };
  const searching = query.trim().length > 0;

  return (
    <ScrollView style={s.body} contentContainerStyle={[s.pad, { paddingBottom: bottomInset }]} keyboardShouldPersistTaps="handled">
      <View style={[s.card, s.search]}>
        <Ionicons name="search" size={17} color={t.textSecondary} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Filter projects and chats" placeholderTextColor={t.textMuted}
          autoCapitalize="none" autoCorrect={false} accessibilityLabel="Filter projects" style={s.input} />
        {query ? <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" hitSlop={8} onPress={() => setQuery('')}>
          <Ionicons name="close-circle" size={18} color={t.textSecondary} />
        </Pressable> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.sorts}>
        {SORTS.map((entry) => (
          <Pressable key={entry.key} accessibilityRole="button" accessibilityState={{ selected: sort === entry.key }}
            onPress={() => setSort(entry.key)} style={[s.chip, sort === entry.key && s.chipOn]}>
            <Text style={[s.chipText, sort === entry.key && s.chipTextOn]}>{entry.label}</Text>
          </Pressable>
        ))}
        {onRefresh ? <Pressable accessibilityRole="button" accessibilityLabel="Refresh projects" onPress={onRefresh} style={s.chip}>
          <Ionicons name="refresh" size={14} color={t.textSecondary} />
        </Pressable> : null}
      </ScrollView>
      {unavailable && <Text style={s.muted}>Project list requires an updated desktop app.</Text>}
      {!unavailable && visible.length === 0 && <View style={[s.card, s.empty]}>
        <Text style={s.title}>{searching ? 'No matching projects' : 'No projects yet'}</Text>
        <Text style={s.muted}>{searching ? 'Try a different filter.' : 'Add a project on the desktop and it shows up here.'}</Text>
      </View>}
      {visible.map((project) => {
        const expanded = Boolean(open[project.id]) || (searching && (project.chatTitles ?? []).some((title) => title.toLowerCase().includes(query.trim().toLowerCase())) && open[project.id] !== false);
        const list = chats[project.id];
        const needle = query.trim().toLowerCase();
        const shown: ProjectChat[] | undefined = !Array.isArray(list) ? undefined : needle && !project.name.toLowerCase().includes(needle)
          ? list.filter((chat) => chat.title.toLowerCase().includes(needle)) : list;
        return (
          <View key={project.id} style={[s.card, s.project]}>
            <View style={s.head}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={`${project.name}, ${expanded ? 'collapse' : 'expand'}`}
                style={s.headMain} onPress={() => { if (expanded && !open[project.id]) { setOpen((o) => ({ ...o, [project.id]: false })); } else toggle(project.id); }}>
                <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={16} color={t.textSecondary} />
                <IconMark kind="project" id={project.id} icon={project.icon} load={loadIcon} size={20} color={t.text} />
                <View style={s.copy}>
                  <Text numberOfLines={1} style={s.title}>{project.name}</Text>
                  {project.chatCount !== undefined ? <Text style={s.muted}>{project.chatCount} {project.chatCount === 1 ? 'chat' : 'chats'}</Text> : null}
                </View>
                {project.pinned ? <Ionicons name="pin" size={13} color={t.textMuted} /> : null}
              </Pressable>
              {canAct && <Pressable accessibilityRole="button" accessibilityLabel={`New chat in ${project.name}`} hitSlop={6}
                onPress={() => onNewChat(project.id)} style={s.action}>
                <Ionicons name="add" size={22} color={t.text} />
              </Pressable>}
              {canTerminal && <Pressable accessibilityRole="button" accessibilityLabel={`Terminals in ${project.name}`} hitSlop={6}
                onPress={() => onTerminal(project.id)} style={s.action}>
                <Ionicons name="terminal-outline" size={21} color={t.text} />
              </Pressable>}
            </View>
            {expanded && <View style={s.children}>
              {list === 'loading' || list === undefined ? <ActivityIndicator color={t.textSecondary} style={s.pad2} />
                : list === 'error' ? <Pressable onPress={() => load(project.id)} style={s.pad2}><Text style={s.muted}>Couldn't load chats. Tap to retry.</Text></Pressable>
                  : shown && shown.length === 0 ? <Text style={[s.muted, s.pad2]}>No chats yet. Tap + to start one.</Text>
                    : shown?.map((chat) => (
                      <Pressable key={chat.id} accessibilityRole="button" onPress={() => onOpenChat(chat)} style={({ pressed }) => [s.chat, pressed && s.pressed]}>
                        <Ionicons name="chatbubble-outline" size={16} color={t.textSecondary} />
                        <View style={s.copy}>
                          <Text numberOfLines={1} style={s.title}>{chat.title}</Text>
                          {chat.sub ? <Text numberOfLines={1} style={s.muted}>{chat.sub}</Text> : null}
                        </View>
                        {chat.status ? (
                          <View style={s.badge}>
                            <View style={[s.dot, { backgroundColor: toneColor[chat.tone ?? statusTone(chat.status)] }]} />
                            <Text style={s.badgeText}>{chat.status.replace(/[_-]/g, ' ')}</Text>
                          </View>
                        ) : null}
                        <Ionicons name="chevron-forward" size={14} color={t.textSecondary} />
                      </Pressable>
                    ))}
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
  input: { flex: 1, color: t.text, fontSize: 15, paddingVertical: 10 },
  sorts: { gap: 8, paddingVertical: 2 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, justifyContent: 'center' },
  chipOn: { backgroundColor: t.accent, borderColor: t.accent },
  chipText: { color: t.textSecondary, fontSize: 13, fontWeight: '600' },
  chipTextOn: { color: t.onAccent },
  project: { overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', paddingRight: 8, gap: 2 },
  headMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, minWidth: 0 },
  copy: { flex: 1, minWidth: 0 },
  action: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  children: { borderTopWidth: 1, borderTopColor: t.border },
  chat: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 16 },
  pressed: { backgroundColor: t.active },
  pad2: { padding: 14 },
  empty: { padding: 18, gap: 6, alignItems: 'center' },
  title: { color: t.text, fontSize: 15, fontWeight: '600' },
  muted: { color: t.textSecondary, fontSize: 13 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, backgroundColor: t.active },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { color: t.textSecondary, fontSize: 12, fontWeight: '600' },
});
