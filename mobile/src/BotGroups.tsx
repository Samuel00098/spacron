import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Theme } from './theme';

type Member = { id: string; name: string };
type Message = { from: string; name: string; text: string; ts: number };
type Group = { id: string; name: string; working: string | null; host: string; members: Member[]; messages: Message[] };
type PickBot = Member & { host: string };
type Result = { groups: Group[]; bots: PickBot[] };
type Call = <T>(method: string, params?: Record<string, unknown>, timeout?: number) => Promise<T>;

/** Group chats between the user's bots, shown from the phone. The desktop owns them. */
export default function BotGroups({ theme, call, onClose }: { theme: Theme; call: Call; onClose: () => void }) {
  const [data, setData] = useState<Result>({ groups: [], bots: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<FlatList<Message>>(null);
  const atEnd = useRef(true);

  const run = useCallback(async (method: string, params?: Record<string, unknown>) => {
    try {
      setData(await call<Result>(method, params, 65_000));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The desktop could not reach the groups.');
    } finally {
      setLoaded(true);
    }
  }, [call]);

  useEffect(() => { void run('bots.groups.list'); }, [run]);
  const group = data.groups.find((g) => g.id === openId) ?? null;
  const working = !!group?.working;
  useEffect(() => {
    if (!group) return;
    const timer = setInterval(() => void run('bots.groups.list'), working ? 2500 : 6000);
    return () => clearInterval(timer);
  }, [group?.id, working, run]);

  const act = async (method: string, params: Record<string, unknown>) => {
    setBusy(true);
    await run(method, params);
    setBusy(false);
  };
  const send = async () => {
    const message = text.trim();
    if (!message || !group || busy) return;
    setText('');
    await act('bots.groups.send', { id: group.id, text: message });
  };
  const create = async () => {
    if (!name.trim() || picked.length < 2) return;
    await act('bots.groups.save', { name: name.trim(), botIds: picked });
    setCreating(false); setName(''); setPicked([]);
  };
  // A group's bots must live in one place, so lock the picker to the first pick's host.
  const pickHost = data.bots.find((b) => b.id === picked[0])?.host;
  const choices = data.bots.filter((b) => !pickHost || b.host === pickHost);

  const c = {
    card: { backgroundColor: theme.card, borderColor: theme.border },
    text: { color: theme.text }, muted: { color: theme.textSecondary },
  };
  const back = group ? () => setOpenId(null) : creating ? () => setCreating(false) : onClose;
  const title = group ? group.name : creating ? 'New group' : 'Group chats';

  return (
    <Modal animationType="slide" onRequestClose={back} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={[s.root, { backgroundColor: theme.bg }]}>
        <View style={s.header}>
          <Pressable onPress={back} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back"><Ionicons name="arrow-back" size={22} color={theme.text} /></Pressable>
          <Text numberOfLines={1} style={[s.h1, c.text]}>{title}</Text>
          {group ? (
            <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear the group chat" onPress={() => void act('bots.groups.clear', { id: group.id })}>
              <Ionicons name="trash-outline" size={20} color={theme.textSecondary} /></Pressable>
          ) : !creating ? (
            <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="New group" onPress={() => setCreating(true)}>
              <Ionicons name="add" size={26} color={theme.text} /></Pressable>
          ) : <View style={{ width: 22 }} />}
        </View>
        {!!error && <Text style={[s.pad, { color: theme.error }]} accessibilityRole="alert">{error}</Text>}

        {group ? (
          <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
            <Text style={[s.pad, s.small, c.muted]}>
              {group.members.map((m) => m.name).join(', ')} — type @BotName to ask one bot, or just write to all.
            </Text>
            <FlatList ref={list} style={s.flex} data={group.messages} keyExtractor={(m, i) => `${m.ts}-${i}`}
              contentContainerStyle={s.pad}
              scrollEventThrottle={64}
              onScroll={(e) => { const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent; atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 80; }}
              onContentSizeChange={() => { if (atEnd.current) list.current?.scrollToEnd({ animated: false }); }}
              ListEmptyComponent={<Text style={c.muted}>No messages yet. Say something to start.</Text>}
              renderItem={({ item }) => item.from === 'system'
                ? <Text style={[s.small, s.center, c.muted]}>{item.text}</Text>
                : (
                  <View style={[s.bubble, item.from === 'user' ? { alignSelf: 'flex-end', backgroundColor: theme.raised } : [c.card, { alignSelf: 'flex-start' }]]}>
                    {item.from !== 'user' && <Text style={[s.small, { fontWeight: '600' }, c.text]}>{item.name}</Text>}
                    <Text selectable style={c.text}>{item.text}</Text>
                  </View>
                )}
              ListFooterComponent={group.working ? (
                <Text style={[s.small, c.muted]}>{group.members.find((m) => m.id === group.working)?.name ?? 'A bot'} is answering…</Text>
              ) : null} />
            <View style={[s.composer, { borderColor: theme.border }]}>
              <TextInput style={[s.input, c.card, c.text]} value={text} onChangeText={setText} multiline maxLength={16000}
                placeholder="Message the group" placeholderTextColor={theme.textMuted} />
              <Pressable disabled={!text.trim() || busy} onPress={() => void send()} accessibilityRole="button" accessibilityLabel="Send"
                style={[s.send, { backgroundColor: theme.accent, opacity: text.trim() && !busy ? 1 : 0.4 }]}>
                <Ionicons name="arrow-up" size={20} color={theme.onAccent} />
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        ) : creating ? (
          <View style={[s.flex, s.pad]}>
            <TextInput style={[s.field, c.card, c.text]} value={name} onChangeText={setName} maxLength={80}
              placeholder="Group name" placeholderTextColor={theme.textMuted} />
            <Text style={[s.small, c.muted, { marginVertical: 8 }]}>Pick at least two bots (from this PC or one box).</Text>
            <FlatList style={s.flex} keyboardShouldPersistTaps="handled" data={choices} keyExtractor={(b) => b.id} renderItem={({ item }) => {
              const on = picked.includes(item.id);
              return (
                <Pressable onPress={() => setPicked(on ? picked.filter((id) => id !== item.id) : [...picked, item.id])}
                  accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={[s.row, c.card]}>
                  <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={theme.text} />
                  <Text style={c.text}>{item.name}</Text>
                </Pressable>
              );
            }} ListEmptyComponent={<Text style={c.muted}>No bots available.</Text>} />
            <Pressable disabled={!name.trim() || picked.length < 2 || busy} onPress={() => void create()} accessibilityRole="button"
              style={[s.primary, { backgroundColor: theme.accent, opacity: name.trim() && picked.length > 1 && !busy ? 1 : 0.4 }]}>
              <Text style={{ color: theme.onAccent, fontWeight: '600' }}>Create group</Text>
            </Pressable>
          </View>
        ) : !loaded ? <ActivityIndicator style={{ marginTop: 40 }} color={theme.text} /> : (
          <FlatList data={data.groups} keyExtractor={(g) => g.id} contentContainerStyle={s.pad}
            ListEmptyComponent={<Text style={c.muted}>No group chats yet. Tap + to make one, or ask a bot to create one.</Text>}
            renderItem={({ item }) => (
              <View style={[s.row, s.groupRow, c.card]}>
                <Pressable onPress={() => { atEnd.current = true; setOpenId(item.id); }} accessibilityRole="button" style={s.groupOpen}>
                  <Ionicons name="people-outline" size={22} color={theme.text} />
                  <View style={s.flex}>
                    <Text numberOfLines={1} style={[{ fontWeight: '600' }, c.text]}>{item.name}</Text>
                    <Text numberOfLines={1} style={[s.small, c.muted]}>{item.members.map((m) => m.name).join(', ')}</Text>
                  </View>
                </Pressable>
                <Pressable style={s.groupDelete} accessibilityRole="button" accessibilityLabel={`Delete ${item.name}`}
                  onPress={() => void act('bots.groups.delete', { id: item.id })}>
                  <Ionicons name="close-circle-outline" size={22} color={theme.textSecondary} /></Pressable>
              </View>
            )} />
        )}
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 }, flex: { flex: 1 }, pad: { padding: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  h1: { flex: 1, fontSize: 20, fontWeight: '700' },
  small: { fontSize: 12 }, center: { textAlign: 'center', marginVertical: 6 },
  bubble: { maxWidth: '85%', borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: 'transparent', padding: 10, marginBottom: 8, gap: 2 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 10, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, maxHeight: 120, borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8 },
  send: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  field: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, marginBottom: 8 },
  groupRow: { padding: 0, gap: 0 },
  groupOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  groupDelete: { width: 52, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  primary: { alignItems: 'center', padding: 14, borderRadius: 12, marginTop: 8 },
});
