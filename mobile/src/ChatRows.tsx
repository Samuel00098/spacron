import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AgentMark, IconMark, type LoadIcon } from './BrandIcons';
import { chatAge, chatRowStatus, partitionChats, snoozeLabel } from './chatList';
import type { Theme } from './theme';

export type ChatListRow = {
  id: string; title: string; status?: string; brand?: string; author?: string; projectId?: string | null;
  view?: 'chat' | 'terminal'; terminalSessionId?: number | null; terminalRunning?: boolean;
  canSwitchToChat?: boolean; canSwitchToTerminal?: boolean;
  updatedAt?: number; pinned?: boolean; unread?: boolean; continueAt?: number | null;
  snoozedUntil?: number | null; settledAt?: number | null;
  model?: string | null; effort?: string; access?: string; worktree?: string | null;
  previousAgents?: { name: string; brand?: string; model?: string }[];
};
type Project = { id: string; name: string; icon?: string };
type Section = 'snoozed' | 'settled';
type Entry<T> =
  | { type: 'chat'; key: string; chat: T }
  | { type: 'divider'; key: string }
  | { type: 'section'; key: Section; count: number }
  | { type: 'slim'; key: string; chat: T; time: string };

/** Never an "interaction": lists wait for those to end before drawing more rows, and this one does not end. */
export function PulsingDot({ color, size = 6, delay = 0 }: { color: string; size?: number; delay?: number }) {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const pulse = Animated.loop(Animated.sequence([
      Animated.timing(opacity, { toValue: 0.3, duration: 600, delay, useNativeDriver: true, isInteraction: false }),
      Animated.timing(opacity, { toValue: 1, duration: 600, useNativeDriver: true, isInteraction: false }),
    ]));
    pulse.start();
    return () => pulse.stop();
  }, [delay, opacity]);
  return <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity }} />;
}

/** The phone's copy of the desktop sidebar: flat two-line rows, with Snoozed and Settled folded away below. */
export default function ChatList<T extends ChatListRow>({
  theme: t, chats, projects, searching, openId, loadIcon, onOpen, onDetails, onRefresh, header, empty, padding,
}: {
  theme: Theme; chats: T[]; projects: Project[]; searching: boolean; openId?: string; loadIcon: LoadIcon;
  onOpen: (chat: T) => void; onDetails: (chat: T) => void; onRefresh?: () => void; header: React.ReactElement | null; empty: React.ReactElement;
  padding: { paddingHorizontal: number; paddingTop: number; paddingBottom: number };
}) {
  const [shown, setShown] = useState<Record<Section, boolean>>({ snoozed: false, settled: false });
  // Ages and snoozes move on by themselves while the list is on screen.
  const [now, setNow] = useState(Date.now);
  useEffect(() => { setNow(Date.now()); }, [chats]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const entries = useMemo<Entry<T>[]>(() => {
    const { pinned, active, snoozed, settled } = partitionChats(chats, now, searching, openId);
    const row = (chat: T): Entry<T> => ({ type: 'chat', key: chat.id, chat });
    const folded = (key: Section, list: T[], time: (chat: T) => string): Entry<T>[] => list.length ? [
      { type: 'section', key, count: list.length },
      ...(shown[key] ? list.map((chat): Entry<T> => ({ type: 'slim', key: chat.id, chat, time: time(chat) })) : []),
    ] : [];
    return [
      ...pinned.map(row),
      ...(pinned.length && active.length ? [{ type: 'divider', key: 'divider' } as const] : []),
      ...active.map(row),
      ...folded('snoozed', snoozed, (chat) => snoozeLabel(chat.snoozedUntil ?? 0, now)),
      ...folded('settled', settled, (chat) => chat.updatedAt ? chatAge(chat.updatedAt, now) : ''),
    ];
  }, [chats, now, searching, openId, shown]);

  const projectOf = (chat: T) => projects.find((entry) => entry.id === chat.projectId);
  const glyph = (project?: Project) => project
    ? <IconMark kind="project" id={project.id} icon={project.icon} load={loadIcon} size={14} color={t.textSecondary} />
    : <View style={[s.noProject, { borderColor: t.textSecondary }]} />;

  const status = (chat: T) => {
    const value = chatRowStatus(chat);
    if (!value) return chat.updatedAt ? <Text style={[s.age, { color: t.textSecondary }]}>{chatAge(chat.updatedAt, now)}</Text> : null;
    if (value.kind === 'unread') return (
      <View style={s.done}>
        <Ionicons name="checkmark-circle" size={14} color={t.success} />
        <Text style={[s.doneText, { color: t.success }]}>Done</Text>
      </View>
    );
    const [label, color, tint] = value.kind === 'waiting'
      ? [`Continues ${new Date(value.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`, t.textSecondary, t.active]
      : value.kind === 'needs-input' ? ['Needs input', t.warning, t.warningTint]
        : value.kind === 'failed' ? ['Failed', t.error, t.errorTint] : ['Working', t.text, t.active];
    return (
      <View style={[s.chip, { backgroundColor: tint }]}>
        {value.kind === 'working' && <PulsingDot color={color} />}
        <Text style={[s.chipText, { color }, value.kind === 'needs-input' && { fontWeight: '600' }]}>{label}</Text>
      </View>
    );
  };

  const background = (chat: T, pressed: boolean) =>
    ({ backgroundColor: openId === chat.id ? t.active : pressed ? t.pressed : 'transparent' });

  return (
    <FlatList style={s.list} data={entries} keyExtractor={(entry) => entry.key} keyboardShouldPersistTaps="handled"
      refreshing={false} onRefresh={onRefresh} contentContainerStyle={padding}
      ListHeaderComponent={header} ListEmptyComponent={empty}
      renderItem={({ item }) => {
        if (item.type === 'divider') return <View style={[s.divider, { backgroundColor: t.border }]} />;
        if (item.type === 'section') {
          const open = shown[item.key];
          const label = item.key === 'snoozed' ? 'Snoozed' : 'Settled';
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${item.count}`} accessibilityState={{ expanded: open }}
              onPress={() => setShown((current) => ({ ...current, [item.key]: !current[item.key] }))} style={s.section}>
              <Text style={[s.sectionText, { color: t.textSecondary }]}>{label}</Text>
              <Text style={[s.sectionCount, { color: t.textMuted }]}>{item.count}</Text>
              <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={t.textMuted} />
            </Pressable>
          );
        }
        const { chat } = item;
        const project = projectOf(chat);
        if (item.type === 'slim') return (
          <Pressable accessibilityRole="button" accessibilityHint="Hold for details" onPress={() => onOpen(chat)} onLongPress={() => onDetails(chat)} style={({ pressed }) => [s.slim, background(chat, pressed)]}>
            {glyph(project)}
            <Text numberOfLines={1} style={[s.slimTitle, { color: t.textSecondary }]}>{chat.title}</Text>
            <Text style={[s.age, { color: t.textMuted }]}>{item.time}</Text>
          </Pressable>
        );
        return (
          <Pressable accessibilityRole="button" accessibilityHint="Hold for details" accessibilityState={{ selected: openId === chat.id }} onPress={() => onOpen(chat)} onLongPress={() => onDetails(chat)}
            style={({ pressed }) => [s.row, background(chat, pressed)]}>
            <View style={s.line}>
              {glyph(project)}
              {chat.pinned && <Ionicons name="pin" size={12} color={t.textSecondary} accessibilityLabel="Pinned" />}
              <Text numberOfLines={1} style={[s.project, { color: t.textSecondary }]}>{project?.name ?? 'No Project'}</Text>
              {status(chat)}
            </View>
            <View style={s.line}>
              <Text numberOfLines={1} style={[s.title, { color: t.text }]}>{chat.title}</Text>
              {/* Agents the chat was handed over from sit behind the one it has now. */}
              <View style={s.marks} accessible accessibilityLabel={[chat.author, chat.view === 'terminal' ? 'Terminal' : undefined, ...(chat.previousAgents ?? []).map((agent) => `handed over from ${agent.name}`)].filter(Boolean).join(', ')}>
                {[...(chat.previousAgents ?? []).slice(0, 2).reverse(), { name: chat.author, brand: chat.brand }].map((agent, index, all) => (
                  <View key={index} style={index < all.length - 1 && s.markBehind}>
                    <AgentMark brand={agent.brand} name={agent.name} size={index < all.length - 1 ? 15 : 17} color={t.text} fallback />
                  </View>
                ))}
                {chat.view === 'terminal' && (
                  <View style={[s.termTag, { backgroundColor: t.active }]}>
                    <Text style={[s.termTagText, { color: t.textSecondary }]}>&gt;_</Text>
                  </View>
                )}
              </View>
            </View>
            {!!chat.worktree && <View style={s.worktree} accessible accessibilityLabel={`Worktree ${chat.worktree}`}>
              <Ionicons name="git-branch-outline" size={12} color={t.isDark ? '#A78BFA' : '#6D45D9'} />
              <Text numberOfLines={1} style={[s.worktreeText, { color: t.isDark ? '#A78BFA' : '#6D45D9' }]}>{chat.worktree}</Text>
            </View>}
          </Pressable>
        );
      }} />
  );
}

const s = StyleSheet.create({
  list: { flex: 1, minHeight: 0 },
  row: { borderRadius: 10, paddingHorizontal: 11, paddingVertical: 11, gap: 7, marginBottom: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 20 },
  noProject: { width: 13, height: 13, borderRadius: 7, borderWidth: 1.2, borderStyle: 'dashed', opacity: 0.78 },
  project: { flex: 1, minWidth: 0, fontSize: 13 },
  title: { flex: 1, minWidth: 0, fontSize: 15.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15 },
  marks: { flexDirection: 'row', alignItems: 'center', gap: 4, opacity: 0.86 },
  markBehind: { opacity: 0.5 },
  termTag: { borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1.5 },
  termTagText: { fontSize: 10, fontWeight: '600', fontFamily: 'monospace' },
  worktree: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '75%', marginTop: -2 },
  worktreeText: { flexShrink: 1, fontSize: 12, fontWeight: '500' },
  age: { fontSize: 12, fontVariant: ['tabular-nums'] },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  chipText: { fontSize: 12, fontWeight: '500' },
  done: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  doneText: { fontSize: 13, fontWeight: '600' },
  divider: { height: 1, marginHorizontal: 8, marginTop: 4, marginBottom: 6 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 11, marginTop: 4 },
  sectionText: { fontSize: 13, fontWeight: '500' },
  sectionCount: { flex: 1, fontSize: 12, fontVariant: ['tabular-nums'] },
  slim: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderRadius: 10, paddingHorizontal: 11 },
  slimTitle: { flex: 1, minWidth: 0, fontSize: 14 },
});
