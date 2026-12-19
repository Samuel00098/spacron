import { useImperativeHandle, useEffect, useRef, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireOptionalNativeModule } from 'expo';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { ActivityIndicator, Alert, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import { useVoiceDictation } from './voiceInput';
import type { Theme } from './theme';

export type ChatState = {
  provider: string; author: string; brand?: string | null; model: string | null; effort?: string; busy: boolean; activity?: string; writable: boolean; botAttachments?: boolean; canDelete?: boolean;
  activeSubagents?: number;
  backgroundTasks?: string[];
};
export type ChatAgent = { id: string; name: string; brand?: string | null };
export type ChatEffort = { id: string; label: string };
export type ChatModel = { id: string; label: string; efforts?: ChatEffort[] };
export type QueuedItem = { id: string; text: string };

export default function ChatComposer({ visualDraft, catalogVersion, chat, connected, theme, fixedProvider, anonymousLabel, keyboardOpen, short = false, paneWidth, queue, removeQueued, agents, models, configure, send, stop }: {
  visualDraft?: React.Ref<(text: string) => void>;
  chat?: ChatState; connected: boolean; theme: Theme;
  stop?: () => Promise<void>;
  catalogVersion: number; fixedProvider?: boolean; anonymousLabel?: string; keyboardOpen?: boolean; short?: boolean; paneWidth?: number;
  queue?: QueuedItem[];
  removeQueued?: (queueId: string) => Promise<void>;
  agents: () => Promise<ChatAgent[]>; models: (agent: string) => Promise<ChatModel[]>;
  configure: (agent: string, model: string | null | undefined, effort?: string) => Promise<void>;
  send: (text: string, photo?: string, file?: {name:string; data:string}, queue?: boolean) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const effectiveWidth = paneWidth ?? width;
  const compact = effectiveWidth < 360;
  const optionsMaxHeight = Math.min(short ? 140 : 200, Math.max(96, Math.round(height * 0.28)));
  const [draft, setDraft] = useState('');
  useImperativeHandle(visualDraft, () => (text: string) => {
    setDraft(current => (current ? current + '\n' + text : text).slice(0, 16000));
  }, []);
  const draftRef = useRef('');
  draftRef.current = draft;
  const [working, setWorking] = useState(false);
  const [removingQueueId, setRemovingQueueId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<ChatAgent[] | null>(null);
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [modelChoices, setModelChoices] = useState<ChatModel[]>([]);
  const [efforts, setEfforts] = useState<ChatEffort[] | null>(null);
  const [effortOpen, setEffortOpen] = useState(false);
  const [file,setFile] = useState<{name:string; data:string}>();
  const [photo, setPhoto] = useState<string>();
  // Switching agent/model is locked while busy; composing & queueing stay open.
  const configLocked = !connected || !chat?.writable || Boolean(chat.busy);
  const configDisabled = configLocked || working;
  const composeLocked = !connected || !chat?.writable;
  const composeDisabled = composeLocked || working;
  const [stopping, setStopping] = useState(false);
  const canStop = Boolean(stop && connected && chat?.busy);
  const hasPayload = Boolean(draft.trim() || photo || file);
  const canQueue = Boolean(chat?.busy) && chat?.provider !== 'server';
  const voice = useVoiceDictation({
    getDraft: () => draftRef.current,
    setDraft,
    onError: setError,
  });
  useEffect(() => { if (configLocked) { setChoices(null); setAgent(null); setModelChoices([]); setEffortOpen(false); } }, [configLocked]);
  useEffect(() => { if (composeLocked && (voice.listening || voice.starting)) voice.cancel(); }, [composeLocked, voice]);

  const runConfig = async (work: () => Promise<void>) => {
    if (configDisabled) return;
    setWorking(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'The desktop did not respond.'); }
    finally { setWorking(false); }
  };
  const runCompose = async (work: () => Promise<void>) => {
    if (composeDisabled) return;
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
  const pickFile = () => runCompose(async () => {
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
  const pick = () => runCompose(async () => {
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
    if (!choices || configLocked) return;
    let active = true;
    void agents().then(list => {
      if (!active) return;
      setChoices(list);
      if (agent && !list.some(entry => entry.id === agent.id)) setAgent(null);
    }).catch(() => {});
    return () => { active = false; };
  }, [catalogVersion]);

  const applyEffort = (level: string) => runConfig(async () => { if (chat) await configure(chat.provider, undefined, level); close(); });
  const choose = (item: ChatAgent) => runConfig(async () => {
    const options = await models(item.id);
    setModelChoices(options);
    setAgent(item);
  });
  const apply = (model: string | null) => runConfig(async () => {
    if (agent) await configure(agent.id, model);
    close();
  });

  const submitMessage = (shouldQueue: boolean) => {
    if (voice.listening || voice.starting) voice.cancel();
    const text = draft.trim() || (file ? 'See attached file.' : 'See attached image.');
    setDraft(''); close(); Keyboard.dismiss();
    void runCompose(async () => {
      try {
        await send(text, photo, file, shouldQueue);
        setPhoto(undefined);
        setFile(undefined);
      } catch (e) {
        setDraft((d) => d || text);
        throw e;
      }
    });
  };

  return (
    <View style={[s.shell, short && s.shellShort, {
      backgroundColor: theme.bg,
      borderColor: theme.border,
      marginBottom: keyboardOpen ? 4 : Math.max(insets.bottom, short ? 4 : 6),
      paddingBottom: short ? 5 : 8,
      paddingLeft: 9,
      paddingRight: 9,
    }]}>
      {!configLocked && effortOpen && efforts && (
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
              return <Pressable key={item.id} disabled={configDisabled} onPress={() => void applyEffort(item.id)}
                accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
              </Pressable>;
            })}
          </ScrollView>
        </View>
      )}
      {!configLocked && choices && (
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
              {agent.id !== chat?.provider && <Pressable disabled={configDisabled} onPress={() => void apply(null)} style={s.option} accessibilityRole="button">
                <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                <Text style={{ color: theme.text }}>Use agent default</Text>
              </Pressable>}
              {modelChoices.map((item) => {
                const selected = agent.id === chat?.provider && item.id === chat.model;
                return <Pressable key={item.id} disabled={configDisabled} onPress={() => void apply(item.id)}
                  accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                  <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                  <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                  {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
                </Pressable>;
              })}
              {!modelChoices.length && <Text style={[s.note, { color: theme.textSecondary }]}>No models listed by the desktop.</Text>}
            </> : choices.map((item) => (
              <Pressable key={item.id} disabled={configDisabled} onPress={() => void choose(item)} accessibilityState={{selected:item.id===chat?.provider}} style={s.option} accessibilityRole="button">
                <AgentMark brand={item.brand ?? item.id} name={item.name} fallback color={theme.text} size={20} />
                <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                {item.id===chat?.provider && <Ionicons name="checkmark" size={18} color={theme.text}/>}
                <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      {Boolean(queue?.length) && (
        <View style={[s.queueBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.queueHead}>
            <Ionicons name="layers-outline" size={13} color={theme.textSecondary} />
            <Text style={[s.queueLabel, { color: theme.textSecondary }]}>
              {queue!.length === 1 ? 'Queued · sends next' : `${queue!.length} queued · sends in order`}
            </Text>
          </View>
          {queue!.slice(0, short ? 2 : 4).map((item) => (
            <View key={item.id} style={[s.queueRow, { borderTopColor: theme.border }]}>
              <Text numberOfLines={2} style={[s.queueText, { color: theme.text }]}>{item.text}</Text>
              {removeQueued && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Remove queued message"
                  disabled={removingQueueId === item.id}
                  onPress={() => {
                    setRemovingQueueId(item.id);
                    setError('');
                    void removeQueued(item.id)
                      .catch((e) => setError(e instanceof Error ? e.message : 'Could not remove queued message.'))
                      .finally(() => setRemovingQueueId(null));
                  }}
                  hitSlop={8}
                  style={s.queueRemove}
                >
                  <Ionicons name="close" size={16} color={theme.textSecondary} />
                </Pressable>
              )}
            </View>
          ))}
        </View>
      )}
      {(voice.listening || voice.starting) && (
        <View style={[s.voiceBanner, { backgroundColor: theme.errorTint, borderColor: theme.border }]}>
          <ActivityIndicator size="small" color={theme.error} />
          <Text style={[s.voiceText, { color: theme.error }]}>
            {voice.finishing ? 'Transcribing...' : voice.starting ? 'Starting microphone…' : 'Listening… speak now'}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Stop voice input" disabled={voice.finishing} onPress={voice.stop} hitSlop={8}>
            <Text style={[s.voiceStop, { color: theme.error }]}>Done</Text>
          </Pressable>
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
      {(!fixedProvider || chat?.botAttachments || Boolean(anonymousLabel)) && chat?.provider !== 'server' && <Pressable accessibilityRole="button" accessibilityLabel="Add attachment" disabled={composeDisabled}
        onPress={()=>{Keyboard.dismiss(); close(); Alert.alert('Add attachment', 'Files up to 5 MB', [
          {text:photo?'Replace photo':'Photo library',onPress:pick},
          {text:file?'Replace file':'Choose file',onPress:pickFile},
          {text:'Cancel',style:'cancel'},
        ]);}} style={s.action}>
        <Ionicons name="add" color={theme.text} size={22}/>
      </Pressable>}
      <TextInput accessibilityLabel="Message" placeholder={canQueue ? 'Queue a follow-up…' : 'Message…'} placeholderTextColor={theme.textSecondary}
        multiline maxLength={16000} editable={connected && Boolean(chat?.writable) && !working} value={draft} onChangeText={setDraft}
        onFocus={close}
        style={[s.input, short && s.inputShort, s.grow, { color: theme.text, backgroundColor: theme.card, borderColor: voice.listening ? theme.error : theme.border }]} />
      </View>
      {Boolean(error) && <Text accessibilityRole="alert" style={{ color: theme.error, fontSize: 13 }}>{error}</Text>}
      <View style={s.row}>
        <Pressable style={({ pressed }) => [s.selector, short && s.selectorShort, s.grow, { backgroundColor: theme.raised, borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth, opacity: configLocked ? 0.4 : pressed ? 0.75 : 1, paddingHorizontal: compact ? 8 : 11 }]} disabled={configDisabled || fixedProvider}
          accessibilityRole={fixedProvider ? undefined : "button"} accessibilityLabel={fixedProvider ? undefined : "Choose agent and model"} onPress={() => {
            Keyboard.dismiss();
            if (choices) close();
            else void runConfig(async () => { setChoices(await agents()); });
          }}>
          {!fixedProvider && <AgentMark brand={chat?.brand ?? chat?.provider} name={chat?.author} fallback color={theme.text} size={16} />}
          <Text numberOfLines={1} style={[s.grow, s.label, compact && { fontSize: 13 }, { color: theme.text }]}>
            {anonymousLabel ? anonymousLabel : chat ? [chat.author, chat.model || 'Default model'].join(' · ') : 'Loading chat'}
          </Text>
          {!fixedProvider && <Ionicons name="chevron-down" size={14} color={theme.textSecondary} />}
        </Pressable>
        {!fixedProvider && !chat?.busy && Boolean(efforts?.length) && <Pressable disabled={configDisabled} accessibilityRole="button"
          accessibilityLabel="Choose reasoning level" style={({ pressed }) => [s.selector, short && s.selectorShort, s.effortSelector, { backgroundColor: theme.raised, borderColor: theme.border, borderWidth: StyleSheet.hairlineWidth, opacity: configLocked ? 0.4 : pressed ? 0.75 : 1, paddingHorizontal: compact ? 8 : 10 }]}
          onPress={() => { Keyboard.dismiss(); setChoices(null); setAgent(null); setEffortOpen((open) => !open); }}>
          <Ionicons name="sparkles-outline" size={14} color={theme.text} />
          <Text numberOfLines={1} style={[s.label, compact && { fontSize: 13 }, { color: theme.text, flexShrink: 1 }]}>{effortLabel(chat?.effort)}</Text>
        </Pressable>}
        <Pressable
          disabled={composeDisabled || voice.finishing}
          accessibilityRole="button"
          accessibilityLabel={voice.listening ? 'Stop voice input' : 'Voice input'}
          onPress={() => { Keyboard.dismiss(); close(); voice.toggle(); }}
          style={({ pressed }) => [
            s.mic,
            short && s.actionBtnShort,
            {
              backgroundColor: voice.listening || voice.starting ? theme.errorTint : theme.raised,
              borderColor: voice.listening || voice.starting ? theme.error : theme.border,
              opacity: composeDisabled ? 0.35 : pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons
            name={voice.listening ? 'mic' : 'mic-outline'}
            size={19}
            color={voice.listening || voice.starting ? theme.error : theme.text}
          />
        </Pressable>
        {canStop && (
          <Pressable disabled={stopping} accessibilityRole="button" accessibilityLabel="Stop"
            style={({ pressed }) => [
              s.send,
              short && s.actionBtnShort,
              {
                backgroundColor: hasPayload && canQueue ? theme.raised : theme.accent,
                borderWidth: hasPayload && canQueue ? 1 : 0,
                borderColor: theme.borderStrong,
                opacity: stopping ? 0.45 : pressed ? 0.8 : 1,
              },
            ]}
            onPress={() => {
              setStopping(true); setError('');
              stop!().catch((e) => setError(e instanceof Error ? e.message : 'Could not stop the turn.')).finally(() => setStopping(false));
            }}>
            <Ionicons name="stop" color={hasPayload && canQueue ? theme.error : theme.onAccent} size={18} />
          </Pressable>
        )}
        {(!canStop || (canQueue && hasPayload)) && (
          <Pressable disabled={composeDisabled || voice.finishing || !hasPayload} accessibilityRole="button"
            accessibilityLabel={canQueue ? 'Queue message' : 'Send message'}
            style={({ pressed }) => [s.send, short && s.actionBtnShort, { backgroundColor: theme.accent, opacity: composeDisabled || !hasPayload ? 0.35 : pressed ? 0.8 : 1 }]}
            onPress={() => submitMessage(canQueue)}>
            <Ionicons name={canQueue ? 'return-down-forward' : 'arrow-up'} color={theme.onAccent} size={20} />
          </Pressable>
        )}
      </View>
      {(!connected || (chat && !chat.writable && !chat.busy)) && <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
        {!connected ? 'Connect to the desktop to send.' : 'Open this chat on the desktop to continue.'}
      </Text>}
    </View>
  );
}

const s = StyleSheet.create({
  shell: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6, width: '100%', maxWidth: 780, alignSelf: 'center' },
  shellShort: { borderRadius: 18, paddingTop: 5, gap: 4 },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  picker: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  action: { minHeight: 40, paddingHorizontal: 6, justifyContent: 'center' },
  label: { fontWeight: '600' },
  note: { paddingVertical: 8 },
  input: { minHeight: 46, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, textAlignVertical: 'top', borderWidth: 1, borderRadius: 14 },
  inputShort: { minHeight: 38, maxHeight: 72, paddingVertical: 7, fontSize: 15, borderRadius: 12 },
  selector: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, minHeight: 42, gap: 6, paddingHorizontal: 10, minWidth: 0 },
  selectorShort: { minHeight: 36, borderRadius: 9 },
  effortSelector: { maxWidth: '38%', flexShrink: 1 },
  mic: { width: 42, height: 42, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  send: { width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  actionBtnShort: { width: 36, height: 36, borderRadius: 10 },
  queueBox: { borderRadius: 14, borderWidth: 1, overflow: 'hidden' },
  queueHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6 },
  queueLabel: { fontSize: 11.5, fontWeight: '600' },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 7, borderTopWidth: StyleSheet.hairlineWidth },
  queueText: { flex: 1, fontSize: 13.5, lineHeight: 18 },
  queueRemove: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  voiceBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, borderWidth: 1 },
  voiceText: { flex: 1, fontSize: 13, fontWeight: '600' },
  voiceStop: { fontSize: 13, fontWeight: '700' },
});
