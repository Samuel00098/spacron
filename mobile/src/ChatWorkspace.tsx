import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Sheet from './Sheet';
import type { Theme } from './theme';

export type WorkspaceOption = { id: string; label: string; main: boolean; selected: boolean };
/** Where a chat works, from the desktop. Everything past `project` is missing for a chat outside any project. */
export type ChatPlace = {
  project: boolean; snooze?: { id: string; label: string }[];
  worktree?: string | null; branch?: string | null; target?: string | null;
  unmerged?: boolean; show?: boolean; options?: WorkspaceOption[];
};

/** Under the composer of a chat that has started: its folder on the left, its branch on the right. */
export function WorkspaceRow({ place, theme: t }: { place: ChatPlace; theme: Theme }) {
  return (
    <View style={s.row}>
      <Ionicons name="folder-outline" size={13} color={t.textMuted} />
      <Text numberOfLines={1} style={[s.text, { color: t.textSecondary }]}>{place.worktree ? 'Worktree' : 'Main checkout'}</Text>
      <View style={s.spacer} />
      {!!place.branch && <>
        <Ionicons name="git-branch-outline" size={13} color={t.textMuted} />
        <Text numberOfLines={1} ellipsizeMode="middle" style={[s.text, s.branch, { color: t.textSecondary }]}>{place.branch}</Text>
      </>}
    </View>
  );
}

/** Under the composer before the first message: which checkout the chat will work in. */
export function WorkspaceBar({ place, theme: t, newWorktree, onNewWorktree, onChoose, disabled }: {
  place: ChatPlace; theme: Theme; newWorktree: boolean; disabled?: boolean;
  onNewWorktree: (value: boolean) => void; onChoose: (id: string) => Promise<void>;
}) {
  const [menu, setMenu] = useState<'place' | 'worktree' | null>(null);
  const [query, setQuery] = useState('');
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState('');
  const options = place.options ?? [];
  const main = options.find((option) => option.main);
  const label = options.find((option) => option.selected)?.label ?? place.branch ?? 'main';
  const shown = options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()));
  const locked = disabled || moving;
  const open = (next: 'place' | 'worktree') => { setQuery(''); setError(''); setMenu(next); };
  const choose = async (option: WorkspaceOption) => {
    setMenu(null);
    if (option.selected) return;
    setMoving(true);
    try { await onChoose(option.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the worktree.'); }
    finally { setMoving(false); }
  };
  const item = (key: string, icon: 'folder-outline' | 'git-branch-outline', title: string, note: string, selected: boolean, onPress: () => void) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={({ pressed }) => [s.option, (selected || pressed) && { backgroundColor: t.pressed }]}>
      <Ionicons name={icon} size={16} color={t.textSecondary} />
      <Text numberOfLines={1} style={[s.optionText, { color: t.text }]}>{title}</Text>
      {!!note && <Text style={[s.note, { color: t.textMuted }]}>{note}</Text>}
      {selected && <Ionicons name="checkmark" size={17} color={t.text} />}
    </Pressable>
  );
  return (
    <View>
      <View style={s.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Workspace" accessibilityValue={{ text: newWorktree ? 'New worktree' : 'Current checkout' }}
          disabled={locked} hitSlop={6} onPress={() => open('place')}
          style={({ pressed }) => [s.button, { backgroundColor: pressed ? t.active : t.pressed, opacity: locked ? 0.55 : 1 }]}>
          <Ionicons name="folder-outline" size={13} color={t.textSecondary} />
          <Text numberOfLines={1} style={[s.text, { color: t.textSecondary }]}>{newWorktree ? 'New worktree' : 'Current checkout'}</Text>
          <Ionicons name="chevron-down" size={11} color={t.textMuted} />
        </Pressable>
        <View style={s.spacer} />
        <Pressable accessibilityRole="button" accessibilityLabel="Choose the worktree to work in" accessibilityValue={{ text: newWorktree ? `from ${main?.label ?? 'main'}` : label }}
          disabled={locked || newWorktree} hitSlop={6} onPress={() => open('worktree')}
          style={({ pressed }) => [s.button, s.branch, { backgroundColor: newWorktree ? 'transparent' : pressed ? t.active : t.pressed }]}>
          {locked ? <ActivityIndicator size={12} color={t.textSecondary} /> : <Ionicons name="git-branch-outline" size={13} color={t.textSecondary} />}
          <Text numberOfLines={1} ellipsizeMode="middle" style={[s.text, { color: t.textSecondary }]}>
            {newWorktree ? disabled ? 'Creating worktree…' : `from ${main?.label ?? 'main'}` : label}
          </Text>
        </Pressable>
      </View>
      {!!error && <Text accessibilityRole="alert" style={[s.error, { color: t.error }]}>{error}</Text>}
      {menu && <Sheet theme={t} onClose={() => setMenu(null)}>
        {menu === 'place' ? <View style={s.menu}>
          {item('current', 'folder-outline', 'Current checkout', '', !newWorktree, () => { onNewWorktree(false); setMenu(null); })}
          {item('new', 'git-branch-outline', 'New worktree', `from ${main?.label ?? 'main'}`, newWorktree, () => { onNewWorktree(true); setMenu(null); })}
        </View> : <>
          <TextInput value={query} onChangeText={setQuery} placeholder="Search worktrees..." accessibilityLabel="Search worktrees"
            placeholderTextColor={t.textMuted} autoCapitalize="none" autoCorrect={false}
            style={[s.search, { color: t.text, borderBottomColor: t.border }]} />
          <ScrollView style={s.list} contentContainerStyle={s.menu} keyboardShouldPersistTaps="handled">
            {shown.map((option) => item(option.id, 'git-branch-outline', option.label, option.main ? 'current' : 'worktree', option.selected, () => void choose(option)))}
            {!shown.length && <Text style={[s.empty, { color: t.textSecondary }]}>No worktrees found</Text>}
          </ScrollView>
        </>}
      </Sheet>}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 24, paddingHorizontal: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, borderRadius: 8, paddingHorizontal: 9, flexShrink: 1, minWidth: 0 },
  text: { fontSize: 12, flexShrink: 1 },
  branch: { maxWidth: '60%' },
  spacer: { flex: 1 },
  error: { fontSize: 12, paddingHorizontal: 12, paddingTop: 6 },
  menu: { paddingHorizontal: 8, paddingVertical: 6, gap: 2 },
  list: { maxHeight: 340, flexShrink: 1 },
  search: { height: 48, marginHorizontal: 8, paddingHorizontal: 12, fontSize: 15, borderBottomWidth: StyleSheet.hairlineWidth },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, paddingHorizontal: 12, borderRadius: 10 },
  optionText: { flex: 1, minWidth: 0, fontSize: 15 },
  note: { fontSize: 12 },
  empty: { padding: 16, fontSize: 14, textAlign: 'center' },
});
