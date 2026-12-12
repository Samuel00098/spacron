import { useEffect, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { Theme } from './theme';

export type ChatState = {
  provider: string; author: string; brand?: string | null; model: string | null; effort?: string; busy: boolean; activity?: string; writable: boolean; canDelete?: boolean;
};
export type ChatAgent = { id: string; name: string; brand?: string | null };
export type ChatEffort = { id: string; label: string };
export type ChatModel = { id: string; label: string; efforts?: ChatEffort[] };

export default function ChatComposer({ chat, connected, theme, fixedProvider, agents, models, configure, send, stop }: {
  chat?: ChatState; connected: boolean; theme: Theme;
  stop?: () => Promise<void>;
  fixedProvider?: boolean;
  agents: () => Promise<ChatAgent[]>; models: (agent: string) => Promise<ChatModel[]>;
  configure: (agent: string, model: string | null | undefined, effort?: string) => Promise<void>; send: (text: string, photo?: string) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const compact = width < 360;
  const optionsMaxHeight = Math.min(200, Math.max(115, Math.round(height * 0.28)));
  const [draft, setDraft] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<ChatAgent[] | null>(null);
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [modelChoices, setModelChoices] = useState<ChatModel[]>([]);
  const [efforts, setEfforts] = useState<ChatEffort[] | null>(null);
  const [effortOpen, setEffortOpen] = useState(false);
  const [photo, setPhoto] = useState<string>();
  const [next, setNext] = useState<{agent: ChatAgent; model: string | null}>();
  const disabled = !connected || !chat?.writable || working;
  const [stopping, setStopping] = useState(false);
  const canStop = Boolean(stop && connected && chat?.busy);
  const locked = disabled;
  useEffect(() => { if (locked) { setChoices(null); setAgent(null); setModelChoices([]); setEffortOpen(false); } }, [locked]);

  const run = async (work: () => Promise<void>) => {
    if (disabled) return;
    setWorking(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'The desktop did not respond.'); }
    finally { setWorking(false); }
  };
  const close = () => { setChoices(null); setAgent(null); setModelChoices([]); setEffortOpen(false); };
  const effortLabel = (id?: string) => (efforts?.find((e) => e.id === id)?.label ?? (id && id !== 'default' ? id : 'Default'));
  // Reasoning levels depend on the chosen model, so ask the desktop for the current model's list.
  const loadEfforts = async () => {
    if (!chat) return;
    const list = await models(chat.provider);
    const found = list.find((m) => m.id === chat.model) ?? (chat.model ? undefined : list[0]);
    setEfforts(found?.efforts ?? []);
  };
  useEffect(() => { setEfforts(null); if (connected && chat && !fixedProvider) void loadEfforts().catch(() => setEfforts([])); }, [chat?.provider, chat?.model, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!next || disabled || chat?.busy) return;
    setNext(undefined);
    void run(() => configure(next.agent.id, next.model));
  }, [next, disabled, chat?.busy]);

  const pick = () => run(async () => {
    const result = await launchImageLibraryAsync({ mediaTypes: ['images'] });
    if (result.canceled) return;
    const { uri, width, height } = result.assets[0];
    for (const size of [1280, 900, 640, 440]) {
      const image = await manipulateAsync(uri, [{resize: width > height ? {width: Math.min(width,size)} : {height: Math.min(height,size)}}],
        {format: SaveFormat.JPEG, compress: 0.75, base64: true});
      if (image.base64 && image.base64.length <= 150000) {
        setPhoto(image.base64);
        return;
      }
    }
    throw new Error('Choose a smaller image.');
  });
  const applyEffort = (level: string) => run(async () => { if (chat) await configure(chat.provider, undefined, level); close(); });
  const choose = (item: ChatAgent) => run(async () => {
    const options = await models(item.id);
    setModelChoices(options);
    setAgent(item);
  });
  const apply = (model: string | null) => run(async () => {
    if (agent && chat?.busy) setNext({ agent, model });
    else if (agent) await configure(agent.id, model);
    close();
  });

  return (
    <View style={[s.shell, {
      backgroundColor: theme.bg,
      borderColor: theme.border,
      paddingBottom: Math.max(insets.bottom, 10),
      paddingLeft: Math.max(insets.left, 12),
      paddingRight: Math.max(insets.right, 12),
    }]}>
      {effortOpen && efforts && (
        <View style={[s.picker, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.row}>
            <Text style={[s.label, s.grow, { color: theme.text }]}>Reasoning level</Text>
            <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close reasoning picker" style={s.action}>
              <Ionicons name="close" color={theme.text} size={20} />
            </Pressable>
          </View>
          <ScrollView style={{ maxHeight: optionsMaxHeight }} keyboardShouldPersistTaps="handled">
            {[{ id: 'default', label: 'Default' }, ...efforts].map((item) => {
              const selected = (chat?.effort ?? 'default') === item.id;
              return <Pressable key={item.id} disabled={disabled} onPress={() => void applyEffort(item.id)}
                accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
              </Pressable>;
            })}
          </ScrollView>
        </View>
      )}
      {choices && (
        <View style={[s.picker, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.row}>
            <Text numberOfLines={1} style={[s.label, s.grow, { color: theme.text }]}>{agent ? `${agent.name} models` : 'Choose an agent'}</Text>
            {agent && <Pressable disabled={working} onPress={() => setAgent(null)} accessibilityRole="button" style={s.action}>
              <Text style={{ color: theme.text, fontWeight: '600' }}>Agents</Text>
            </Pressable>}
            <Pressable disabled={working} onPress={close} accessibilityRole="button" accessibilityLabel="Close model picker" style={s.action}>
              <Ionicons name="close" color={theme.text} size={20} />
            </Pressable>
          </View>
          <ScrollView style={{ maxHeight: optionsMaxHeight }} keyboardShouldPersistTaps="handled">
            {agent ? <>
              {agent.id !== chat?.provider && <Pressable disabled={disabled} onPress={() => void apply(null)} style={s.option} accessibilityRole="button">
                <Text style={{ color: theme.text }}>Use agent default</Text>
              </Pressable>}
              {modelChoices.map((item) => {
                const selected = agent.id === chat?.provider && item.id === chat.model;
                return <Pressable key={item.id} disabled={disabled} onPress={() => void apply(item.id)}
                  accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                  <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                  {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
                </Pressable>;
              })}
              {!modelChoices.length && <Text style={[s.note, { color: theme.textSecondary }]}>No models listed by the desktop.</Text>}
            </> : choices.map((item) => (
              <Pressable key={item.id} disabled={disabled} onPress={() => void choose(item)} style={s.option} accessibilityRole="button">
                <AgentMark brand={item.brand ?? undefined} color={theme.text} size={20} />
                <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      {next && <Pressable onPress={() => setNext(undefined)}><Text style={{color:theme.text}}>Next turn ? {next.agent.name} ? {next.model ?? 'Default'}  ?</Text></Pressable>}
      {photo && <Pressable disabled={working} accessibilityLabel="Remove image" onPress={() => setPhoto(undefined)}>
        <Image source={{uri:'data:image/jpeg;base64,'+photo}} style={{width:72,height:72,borderRadius:10}} />
        <Text style={{color:theme.textSecondary}}>Remove image</Text>
      </Pressable>}
      <View style={s.row}>
      {!fixedProvider && chat?.provider !== 'server' && <Pressable accessibilityLabel="Attach photo" disabled={disabled} onPress={pick} style={s.action}>
        <Ionicons name="image-outline" color={theme.text} size={22}/>
      </Pressable>}
      <TextInput accessibilityLabel="Message" placeholder="Message…" placeholderTextColor={theme.textSecondary}
        multiline maxLength={16000} editable={connected && Boolean(chat?.writable) && !working} value={draft} onChangeText={setDraft}
        onFocus={close}
        style={[s.input, s.grow, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]} />
      </View>
      {Boolean(error) && <Text accessibilityRole="alert" style={{ color: theme.error, fontSize: 13 }}>{error}</Text>}
      <View style={s.row}>
        <Pressable style={({ pressed }) => [s.selector, s.grow, { backgroundColor: theme.raised, borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth, opacity: locked ? 0.4 : pressed ? 0.75 : 1, paddingHorizontal: compact ? 8 : 11 }]} disabled={disabled || fixedProvider}
          accessibilityRole={fixedProvider ? undefined : "button"} accessibilityLabel={fixedProvider ? undefined : "Choose agent and model"} onPress={() => {
            Keyboard.dismiss();
            if (choices) close();
            else void run(async () => { setChoices(await agents()); });
          }}>
          {!fixedProvider && <AgentMark brand={chat?.brand ?? undefined} name={chat?.author} color={theme.text} size={16} />}
          <Text numberOfLines={1} style={[s.grow, s.label, compact && { fontSize: 13 }, { color: theme.text }]}>
            {chat ? [chat.author, chat.model || 'Default model'].join(' · ') : 'Loading chat'}
          </Text>
          {!fixedProvider && <Ionicons name="chevron-down" size={14} color={theme.textSecondary} />}
        </Pressable>
        {!fixedProvider && !chat?.busy && Boolean(efforts?.length) && <Pressable disabled={disabled} accessibilityRole="button"
          accessibilityLabel="Choose reasoning level" style={({ pressed }) => [s.selector, s.effortSelector, { backgroundColor: theme.raised, borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth, opacity: locked ? 0.4 : pressed ? 0.75 : 1, paddingHorizontal: compact ? 8 : 10 }]}
          onPress={() => { Keyboard.dismiss(); setChoices(null); setAgent(null); setEffortOpen((open) => !open); }}>
          <Ionicons name="sparkles-outline" size={14} color={theme.text} />
          <Text numberOfLines={1} style={[s.label, compact && { fontSize: 13 }, { color: theme.text, flexShrink: 1 }]}>{effortLabel(chat?.effort)}</Text>
        </Pressable>}
        {canStop ? <Pressable disabled={stopping} accessibilityRole="button" accessibilityLabel="Stop"
          style={({ pressed }) => [s.send, { backgroundColor: theme.accent, opacity: stopping ? 0.45 : pressed ? 0.8 : 1 }]}
          onPress={() => {
            setStopping(true); setError('');
            stop!().catch((e) => setError(e instanceof Error ? e.message : 'Could not stop the turn.')).finally(() => setStopping(false));
          }}>
          <Ionicons name="stop" color={theme.onAccent} size={18} />
        </Pressable> : <Pressable disabled={disabled || chat?.busy || !!next || (!draft.trim() && !photo)} accessibilityRole="button" accessibilityLabel="Send message"
          style={({ pressed }) => [s.send, { backgroundColor: theme.accent, opacity: disabled || chat?.busy || !!next || (!draft.trim() && !photo) ? 0.35 : pressed ? 0.8 : 1 }]}
          onPress={() => {
            const text = draft.trim() || 'See attached image.';
            setDraft(''); close(); Keyboard.dismiss();
            void run(async () => { try { await send(text, photo); setPhoto(undefined); } catch (e) { setDraft((d) => d || text); throw e; } });
          }}>
          <Ionicons name="arrow-up" color={theme.onAccent} size={21} />
        </Pressable>}
      </View>
      {(!connected || working || chat?.busy || (chat && !chat.writable)) && <Text numberOfLines={2} style={{ color: theme.textSecondary, fontSize: 13 }}>
        {!connected ? 'Connect to the desktop to send.' : working ? 'Waiting for the desktop…' : chat?.busy ? (chat.activity ? `${chat.author} · ${chat.activity}` : `${chat.author} is working…`) : 'Open this chat on the desktop to continue.'}
      </Text>}
    </View>
  );
}

const s = StyleSheet.create({
  shell: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  picker: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  action: { minHeight: 40, paddingHorizontal: 6, justifyContent: 'center' },
  label: { fontWeight: '600' },
  note: { paddingVertical: 8 },
  input: { minHeight: 46, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, textAlignVertical: 'top', borderWidth: 1, borderRadius: 14 },
  selector: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, minHeight: 42, gap: 6, paddingHorizontal: 10, minWidth: 0 },
  effortSelector: { maxWidth: '38%', flexShrink: 1 },
  send: { width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
