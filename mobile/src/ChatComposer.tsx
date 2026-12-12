import { useEffect, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireOptionalNativeModule } from 'expo';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { Alert, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { Theme } from './theme';

export type ChatState = {
  provider: string; author: string; brand?: string | null; model: string | null; effort?: string; busy: boolean; activity?: string; writable: boolean; botAttachments?: boolean; canDelete?: boolean;
};
export type ChatAgent = { id: string; name: string; brand?: string | null };
export type ChatEffort = { id: string; label: string };
export type ChatModel = { id: string; label: string; efforts?: ChatEffort[] };

export default function ChatComposer({ catalogVersion, chat, connected, theme, fixedProvider, keyboardOpen, agents, models, configure, send, stop }: {
  chat?: ChatState; connected: boolean; theme: Theme;
  stop?: () => Promise<void>;
  catalogVersion: number; fixedProvider?: boolean; keyboardOpen?: boolean;
  agents: () => Promise<ChatAgent[]>; models: (agent: string) => Promise<ChatModel[]>;
  configure: (agent: string, model: string | null | undefined, effort?: string) => Promise<void>; send: (text: string, photo?: string, file?: {name:string; data:string}) => Promise<void>;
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
  const [file,setFile] = useState<{name:string; data:string}>();
  const [photo, setPhoto] = useState<string>();
  // Fetching models disables taps but must not dismiss the open picker.
  const locked = !connected || !chat?.writable || Boolean(chat.busy);
  const disabled = locked || working;
  const [stopping, setStopping] = useState(false);
  const canStop = Boolean(stop && connected && chat?.busy);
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
  const pickFile = () => run(async () => {
    // Older development builds may receive this JS before the native picker is installed.
    if (!requireOptionalNativeModule('ExpoDocumentPicker')) {
      throw new Error('Update the Spacron mobile app to attach files. You can still send photos.');
    }
    const { getDocumentAsync } = await import('expo-document-picker');
    const { File } = await import('expo-file-system');
    const result = await getDocumentAsync({copyToCacheDirectory:true, multiple:false});
    if (result.canceled) return;
    const asset = result.assets[0];
    const doc = new File(asset.uri);
    if (doc.size > 5 * 1024 * 1024) throw new Error('Choose a file up to 5 MB.');
    if (!doc.size) throw new Error('This file is empty or unavailable.');
    const data = await doc.base64();
    setFile({name:asset.name, data});
  });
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
  useEffect(() => {
    if (!choices || locked) return;
    let active = true;
    void agents().then(list => {
      if (!active) return;
      setChoices(list);
      if (agent && !list.some(entry => entry.id === agent.id)) setAgent(null);
    }).catch(() => {});
    return () => { active = false; };
  }, [catalogVersion]);

  const applyEffort = (level: string) => run(async () => { if (chat) await configure(chat.provider, undefined, level); close(); });
  const choose = (item: ChatAgent) => run(async () => {
    const options = await models(item.id);
    setModelChoices(options);
    setAgent(item);
  });
  const apply = (model: string | null) => run(async () => {
    if (agent) await configure(agent.id, model);
    close();
  });

  return (
    <View style={[s.shell, {
      backgroundColor: theme.bg,
      borderColor: theme.border,
      marginBottom: keyboardOpen ? 6 : Math.max(insets.bottom, 6),
      paddingBottom: 8,
      paddingLeft: 9,
      paddingRight: 9,
    }]}>
      {!locked && effortOpen && efforts && (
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
      {!locked && choices && (
        <View style={[s.picker, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.row}>
            {agent && <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={22}/>}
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
                <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                <Text style={{ color: theme.text }}>Use agent default</Text>
              </Pressable>}
              {modelChoices.map((item) => {
                const selected = agent.id === chat?.provider && item.id === chat.model;
                return <Pressable key={item.id} disabled={disabled} onPress={() => void apply(item.id)}
                  accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                  <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                  <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                  {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
                </Pressable>;
              })}
              {!modelChoices.length && <Text style={[s.note, { color: theme.textSecondary }]}>No models listed by the desktop.</Text>}
            </> : choices.map((item) => (
              <Pressable key={item.id} disabled={disabled} onPress={() => void choose(item)} accessibilityState={{selected:item.id===chat?.provider}} style={s.option} accessibilityRole="button">
                <AgentMark brand={item.brand ?? item.id} name={item.name} fallback color={theme.text} size={20} />
                <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                {item.id===chat?.provider && <Ionicons name="checkmark" size={18} color={theme.text}/>}
                <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      {file && <Pressable disabled={working} accessibilityLabel={'Remove '+file.name} onPress={()=>setFile(undefined)}
        style={{flexDirection:'row',alignItems:'center',gap:8,backgroundColor:theme.card,borderRadius:12,padding:12}}>
        <Ionicons name="document-outline" color={theme.text} size={20}/>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{flex:1,color:theme.text}}>{file.name}</Text>
        <Ionicons name="close-circle" color={theme.textSecondary} size={20}/>
      </Pressable>}
      {photo && <Pressable disabled={working} accessibilityLabel="Remove image" onPress={() => setPhoto(undefined)}>
        <Image source={{uri:'data:image/jpeg;base64,'+photo}} style={{width:72,height:72,borderRadius:10}} />
        <Text style={{color:theme.textSecondary}}>Remove image</Text>
      </Pressable>}
      <View style={s.row}>
      {(!fixedProvider || chat?.botAttachments) && chat?.provider !== 'server' && <Pressable accessibilityRole="button" accessibilityLabel="Add attachment" disabled={disabled}
        onPress={()=>{Keyboard.dismiss(); close(); Alert.alert('Add attachment', 'Files up to 5 MB', [
          {text:photo?'Replace photo':'Photo library',onPress:pick},
          {text:file?'Replace file':'Choose file',onPress:pickFile},
          {text:'Cancel',style:'cancel'},
        ]);}} style={s.action}>
        <Ionicons name="add" color={theme.text} size={22}/>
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
          {!fixedProvider && <AgentMark brand={chat?.brand ?? chat?.provider} name={chat?.author} fallback color={theme.text} size={16} />}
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
        </Pressable> : <Pressable disabled={disabled || (!draft.trim() && !photo && !file)} accessibilityRole="button" accessibilityLabel="Send message"
          style={({ pressed }) => [s.send, { backgroundColor: theme.accent, opacity: disabled || (!draft.trim() && !photo && !file) ? 0.35 : pressed ? 0.8 : 1 }]}
          onPress={() => {
            const text = draft.trim() || (file ? 'See attached file.' : 'See attached image.');
            setDraft(''); close(); Keyboard.dismiss();
            void run(async () => { try { await send(text, photo, file); setPhoto(undefined); setFile(undefined); } catch (e) { setDraft((d) => d || text); throw e; } });
          }}>
          <Ionicons name="arrow-up" color={theme.onAccent} size={21} />
        </Pressable>}
      </View>
      {(!connected || (chat && !chat.writable && !chat.busy)) && <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
        {!connected ? 'Connect to the desktop to send.' : 'Open this chat on the desktop to continue.'}
      </Text>}
    </View>
  );
}

const s = StyleSheet.create({
  shell: { marginHorizontal: 8, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6 },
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
