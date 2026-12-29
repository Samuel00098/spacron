import { useImperativeHandle, useEffect, useRef, useState, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActivityIndicator, Alert, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import { pickFile, pickPhoto } from './attachments';
import { buildSecretCommand, isValidSecretName, normalizeCustomModelSlug } from './secretMask';
import Sheet from './Sheet';
import { menuGroups, menuQuery, type MenuRow } from './slashMenu';
import { useVoiceDictation } from './voiceInput';
import type { Theme } from './theme';

export type ChatContextInfo = {
  used: number | null;
  window: number | null;
  percent: number | null;
  canCompact: boolean;
  compactStatus: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  compactSavings?: string | null;
  compactError?: string;
};

export type SubagentSummary = {
  id: string;
  name: string;
  provider?: string;
  brand?: string | null;
  model?: string | null;
  origin?: 'native' | 'spacron';
  branch?: string | null;
  startedAt?: number;
  completedAt?: number | null;
  task: string;
  status: string;
  question?: string;
  exitDetail?: string;
  hasTranscript?: boolean;
  logCount?: number;
  canCancel?: boolean;
  canReply?: boolean;
};

export type ChatState = {
  provider: string; author: string; brand?: string | null; model: string | null; effort?: string; access?: string; busy: boolean; activity?: string; writable: boolean; botAttachments?: boolean; canDelete?: boolean;
  view?: 'chat' | 'terminal';
  terminalSessionId?: number | null;
  terminalRunning?: boolean;
  canSwitchToChat?: boolean;
  canSwitchToTerminal?: boolean;
  context?: ChatContextInfo;
  activeSubagents?: number;
  backgroundTasks?: string[];
  subagents?: SubagentSummary[];
  /** The background tasks a terminal can show. */
  taskList?: { id: string; description: string }[];
};
export type ChatAgent = { id: string; command?: string; name: string; brand?: string | null };
export type TerminalAgent = { id: string; command: string; name: string; brand?: string | null };
export type ChatEffort = { id: string; label: string };
export type ChatModel = { id: string; label: string; custom?: boolean; efforts?: ChatEffort[] };
export type QueuedItem = { id: string; text: string };

export default function ChatComposer({ visualDraft, catalogVersion, chat, connected, theme, fixedProvider, anonymousLabel, keyboardOpen, short = false, paneWidth, queue, removeQueued, footer, menu, agents, terminalAgents, models, addCustomModel, removeCustomModel, configure, openTerminal, send, stop }: {
  visualDraft?: React.Ref<(text: string) => void>;
  chat?: ChatState; connected: boolean; theme: Theme;
  stop?: () => Promise<void>;
  catalogVersion: number; fixedProvider?: boolean; anonymousLabel?: string; keyboardOpen?: boolean; short?: boolean; paneWidth?: number;
  queue?: QueuedItem[];
  removeQueued?: (queueId: string) => Promise<void>;
  /** Drawn under the card, inside the composer's safe area. */
  footer?: ReactNode;
  menu?: () => Promise<MenuRow[]>;
  agents: () => Promise<ChatAgent[]>;
  terminalAgents?: () => Promise<TerminalAgent[]>;
  models: (agent: string) => Promise<ChatModel[]>;
  addCustomModel?: (agent: string, slug: string) => Promise<ChatModel[]>;
  removeCustomModel?: (agent: string, slug: string) => Promise<ChatModel[]>;
  configure: (agent: string, model: string | null | undefined, effort?: string) => Promise<void>;
  openTerminal?: (command?: string, model?: string | null) => Promise<void>;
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
  const [terminalChoices, setTerminalChoices] = useState<TerminalAgent[]>([]);
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [modelChoices, setModelChoices] = useState<ChatModel[]>([]);
  const [modelQuery, setModelQuery] = useState('');
  const [secretOpen, setSecretOpen] = useState(false);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretNote, setSecretNote] = useState('');
  const [secretError, setSecretError] = useState('');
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
  const [focused, setFocused] = useState(false);
  const canStop = Boolean(stop && connected && chat?.busy);
  const hasPayload = Boolean(draft.trim() || photo || file);
  const canQueue = Boolean(chat?.busy) && chat?.provider !== 'server';
  const voice = useVoiceDictation({
    getDraft: () => draftRef.current,
    setDraft,
    onError: setError,
  });
  useEffect(() => { if (configLocked) { setChoices(null); setTerminalChoices([]); setAgent(null); setModelChoices([]); setEffortOpen(false); } }, [configLocked]);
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
  const close = () => { setChoices(null); setTerminalChoices([]); setAgent(null); setModelChoices([]); setModelQuery(''); setEffortOpen(false); };
  const effortLabel = (id?: string) => (efforts?.find((e) => e.id === id)?.label ?? (id && id !== 'default' ? id : 'Default'));
  // The desktop sends a model id; show its name once the model list has arrived.
  const [namedModel, setNamedModel] = useState<{ id: string; label: string } | null>(null);
  const modelName = chat?.model && namedModel?.id === chat.model ? namedModel.label : chat?.model;
  // Reasoning levels depend on the chosen model, so ask the desktop for the current model's list.
  const loadEfforts = async () => {
    if (!chat) return;
    const list = await models(chat.provider);
    const found = list.find((m) => m.id === chat.model) ?? (chat.model ? undefined : list[0]);
    setEfforts(found?.efforts ?? []);
    setNamedModel(found && chat.model ? { id: found.id, label: found.label } : null);
  };
  useEffect(() => { setEfforts(null); if (connected && chat && !fixedProvider) void loadEfforts().catch(() => setEfforts([])); }, [chat?.provider, chat?.model, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const attachFile = () => runCompose(async () => {
    const picked = await pickFile();
    if (picked) setFile(picked);
  });
  const attachPhoto = () => runCompose(async () => {
    const picked = await pickPhoto();
    if (picked) setPhoto(picked);
  });
  // The desktop's `/` menu, read again each time it opens.
  const query = menu && !composeDisabled ? menuQuery(draft) : null;
  const menuOpen = query !== null;
  const [menuRows, setMenuRows] = useState<MenuRow[]>([]);
  useEffect(() => {
    if (!menuOpen || !menu) return;
    let active = true;
    // Older desktops do not answer this; typing a command still works.
    void menu().then((rows) => { if (active) setMenuRows(rows); }, () => {});
    return () => { active = false; };
  }, [menuOpen, chat?.provider]); // eslint-disable-line react-hooks/exhaustive-deps -- `menu` is new on every render
  const groups = query === null ? [] : menuGroups(menuRows, query);
  useEffect(() => {
    if (!choices || configLocked) return;
    let active = true;
    void Promise.all([agents(), terminalAgents ? terminalAgents().catch(() => []) : Promise.resolve([])]).then(([list, termList]) => {
      if (!active) return;
      setChoices(list);
      setTerminalChoices(termList);
      if (agent && !list.some(entry => entry.id === agent.id)) setAgent(null);
    }).catch(() => {});
    return () => { active = false; };
  }, [catalogVersion]);

  const applyEffort = (level: string) => runConfig(async () => { if (chat) await configure(chat.provider, undefined, level); close(); });
  const choose = (item: ChatAgent) => runConfig(async () => {
    const options = await models(item.id);
    setModelChoices(options);
    setModelQuery('');
    setAgent(item);
  });
  const apply = (model: string | null) => runConfig(async () => {
    if (agent) await configure(agent.id, model);
    close();
  });
  const addAndApplyCustomModel = (slug: string) => runConfig(async () => {
    if (!agent || !addCustomModel) return;
    const updated = await addCustomModel(agent.id, slug);
    setModelChoices(updated);
    setModelQuery('');
    await configure(agent.id, slug);
    close();
  });
  const deleteCustomModel = (slug: string) => runConfig(async () => {
    if (!agent || !removeCustomModel) return;
    const updated = await removeCustomModel(agent.id, slug);
    setModelChoices(updated);
  });
  const submitSecret = () => {
    if (!isValidSecretName(secretName)) {
      setSecretError('Use letters, digits, or underscores (e.g. STRIPE_KEY).');
      return;
    }
    if (!secretValue.trim()) {
      setSecretError('Enter a secret value.');
      return;
    }
    const command = buildSecretCommand(secretName, secretValue, secretNote);
    setSecretOpen(false);
    setSecretName('');
    setSecretValue('');
    setSecretNote('');
    setSecretError('');
    void runCompose(async () => {
      await send(command, undefined, undefined, canQueue);
    });
  };
  const trimmedModelQuery = modelQuery.trim().toLowerCase();
  const filteredModels = trimmedModelQuery
    ? modelChoices.filter((m) => m.label.toLowerCase().includes(trimmedModelQuery) || m.id.toLowerCase().includes(trimmedModelQuery))
    : modelChoices;
  const customSlugCandidate = (() => {
    if (!addCustomModel || !agent) return null;
    const slug = normalizeCustomModelSlug(modelQuery);
    if (!slug) return null;
    return modelChoices.some((m) => m.id === slug) ? null : slug;
  })();
  const launchInTerminal = (command?: string, model?: string | null) => runConfig(async () => {
    if (openTerminal) await openTerminal(command, model);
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

  const hasEffort = !fixedProvider && !chat?.busy && Boolean(efforts?.length);
  const recording = voice.listening || voice.starting;
  const canAttach = (!fixedProvider || chat?.botAttachments || Boolean(anonymousLabel)) && chat?.provider !== 'server';
  const showQueue = canQueue && hasPayload;
  const sendDisabled = composeDisabled || voice.finishing || !hasPayload;
  const fullLabel = anonymousLabel || (chat ? [chat.author, modelName || 'Default model'].join(' · ') : 'Loading chat');

  return (
    <View style={[s.dock, short && s.dockShort, { marginBottom: keyboardOpen ? 4 : Math.max(insets.bottom, short ? 4 : 6) }]}>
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
            {agent && <Pressable disabled={working} onPress={() => { setAgent(null); setModelQuery(''); }} accessibilityRole="button" style={s.action}>
              <Text style={{ color: theme.text, fontWeight: '600' }}>Agents</Text>
            </Pressable>}
            <Pressable disabled={working} onPress={close} accessibilityRole="button" accessibilityLabel="Close model picker" style={s.action}>
              <Ionicons name="close" color={theme.text} size={20} />
            </Pressable>
          </View>
          {agent && (
            <TextInput
              value={modelQuery}
              onChangeText={setModelQuery}
              placeholder={addCustomModel ? 'Filter or type custom model slug…' : 'Filter models…'}
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Filter or add custom model"
              style={[s.modelSearch, { color: theme.text, borderColor: theme.border, backgroundColor: theme.raised }]}
            />
          )}
          <ScrollView style={{ maxHeight: optionsMaxHeight }} keyboardShouldPersistTaps="handled">
            {agent ? <>
              {openTerminal && !trimmedModelQuery && <Pressable disabled={configDisabled} onPress={() => void launchInTerminal(agent.command ?? agent.id, agent.id === chat?.provider ? chat.model : null)} style={s.option} accessibilityRole="button">
                <Ionicons name="terminal-outline" size={18} color={theme.textSecondary} />
                <Text numberOfLines={1} style={[s.grow, { color: theme.text, fontWeight: '600' }]}>Open {agent.name} in terminal</Text>
                <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
              </Pressable>}
              {agent.id !== chat?.provider && !trimmedModelQuery && <Pressable disabled={configDisabled} onPress={() => void apply(null)} style={s.option} accessibilityRole="button">
                <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                <Text style={{ color: theme.text }}>Use agent default</Text>
              </Pressable>}
              {filteredModels.map((item) => {
                const selected = agent.id === chat?.provider && item.id === chat.model;
                return <View key={item.id} style={s.option}>
                  <Pressable disabled={configDisabled} onPress={() => void apply(item.id)}
                    accessibilityRole="button" accessibilityState={{ selected }} style={[s.grow, s.row, { minHeight: 40 }]}>
                    <AgentMark brand={agent.brand ?? agent.id} name={agent.name} fallback color={theme.text} size={20}/>
                    <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                    {item.custom && <View style={[s.termBadge, { backgroundColor: theme.active }]}>
                      <Text style={[s.termBadgeText, { color: theme.textSecondary }]}>Custom</Text>
                    </View>}
                    {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
                  </Pressable>
                  {item.custom && removeCustomModel && (
                    <Pressable disabled={configDisabled} accessibilityRole="button" accessibilityLabel={`Remove custom model ${item.id}`}
                      hitSlop={8} onPress={() => void deleteCustomModel(item.id)} style={s.customRemove}>
                      <Ionicons name="close" size={16} color={theme.textSecondary} />
                    </Pressable>
                  )}
                </View>;
              })}
              {customSlugCandidate && (
                <Pressable disabled={configDisabled} onPress={() => void addAndApplyCustomModel(customSlugCandidate)}
                  accessibilityRole="button" style={s.option}>
                  <Ionicons name="add-circle-outline" size={20} color={theme.text} />
                  <Text numberOfLines={1} style={[s.grow, { color: theme.text, fontWeight: '600' }]}>Use custom model “{customSlugCandidate}”</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600' }}>+ Save</Text>
                </Pressable>
              )}
              {!filteredModels.length && !customSlugCandidate && <Text style={[s.note, { color: theme.textSecondary }]}>
                {trimmedModelQuery ? `No models match “${modelQuery.trim()}”.` : 'No models listed by the desktop.'}
              </Text>}
            </> : <>
              {choices.map((item) => (
                <Pressable key={item.id} disabled={configDisabled} onPress={() => void choose(item)} accessibilityState={{selected:item.id===chat?.provider}} style={s.option} accessibilityRole="button">
                  <AgentMark brand={item.brand ?? item.id} name={item.name} fallback color={theme.text} size={20} />
                  <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                  {item.id===chat?.provider && <Ionicons name="checkmark" size={18} color={theme.text}/>}
                  <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
                </Pressable>
              ))}
              {openTerminal && terminalChoices.length > 0 && <>
                <View style={[s.sectionDivider, { borderTopColor: theme.border }]}>
                  <Text style={[s.sectionHeading, { color: theme.textMuted }]}>TERMINAL</Text>
                </View>
                {terminalChoices.map((item) => (
                  <Pressable key={`term:${item.command}`} disabled={configDisabled} onPress={() => void launchInTerminal(item.command, null)} style={s.option} accessibilityRole="button">
                    <AgentMark brand={item.brand ?? item.command} name={item.name} fallback color={theme.text} size={20} />
                    <Text numberOfLines={1} style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                    <View style={[s.termBadge, { backgroundColor: theme.active }]}>
                      <Text style={[s.termBadgeText, { color: theme.textSecondary }]}>&gt;_</Text>
                    </View>
                  </Pressable>
                ))}
              </>}
            </>}
          </ScrollView>
        </View>
      )}
      {groups.length > 0 && !choices && !effortOpen && (
        <View style={[s.picker, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <ScrollView style={{ maxHeight: optionsMaxHeight }} keyboardShouldPersistTaps="handled">
            {groups.map(({ title, rows }) => <View key={title}>
              <Text accessibilityRole="header" style={[s.sectionHeading, { color: theme.textMuted, paddingTop: 8 }]}>{title.toUpperCase()}</Text>
              {rows.map((row, index) => <Pressable key={`${row.name}:${index}`} accessibilityRole="button" style={s.option}
                onPress={() => setDraft((menuQuery(row.insert) === null ? row.insert : `${row.insert} `).slice(0, 16000))}>
                <View style={s.grow}>
                  <Text numberOfLines={1} style={{ color: theme.text }}>{row.name}</Text>
                  {!!row.description && <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 12 }}>{row.description}</Text>}
                </View>
                {!!row.source && <Text numberOfLines={1} style={{ color: theme.textMuted, fontSize: 11, maxWidth: '35%' }}>{row.source}</Text>}
              </Pressable>)}
            </View>)}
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
      {Boolean(error) && <Text accessibilityRole="alert" style={[s.status, { color: theme.error }]}>{error}</Text>}
      {(!connected || (chat && !chat.writable && !chat.busy)) && <Text style={[s.status, { color: theme.textSecondary }]}>
        {!connected ? 'Connect to the desktop to send.' : 'Open this chat on the desktop to continue.'}
      </Text>}
      <View style={[s.card, short && s.cardShort, { backgroundColor: theme.card, borderColor: recording ? theme.error : focused ? theme.textMuted : theme.borderStrong }]}>
        {(photo || file) && (
          <View style={s.attachments}>
            {photo && <Pressable disabled={working} accessibilityRole="button" accessibilityLabel="Remove image" onPress={() => setPhoto(undefined)}>
              <Image source={{ uri: 'data:image/jpeg;base64,' + photo }} style={short ? s.photoShort : s.photo} />
              <View style={[s.photoRemove, { backgroundColor: theme.accent }]}>
                <Ionicons name="close" color={theme.onAccent} size={12} />
              </View>
            </Pressable>}
            {file && <Pressable disabled={working} accessibilityRole="button" accessibilityLabel={'Remove ' + file.name} onPress={() => setFile(undefined)}
              style={[s.fileChip, { backgroundColor: theme.raised }]}>
              <Ionicons name="document-outline" color={theme.textSecondary} size={16} />
              <Text numberOfLines={1} ellipsizeMode="middle" style={[s.fileName, { color: theme.text }]}>{file.name}</Text>
              <Ionicons name="close" color={theme.textSecondary} size={15} />
            </Pressable>}
          </View>
        )}
        <TextInput accessibilityLabel="Message" placeholder={canQueue ? `Queue follow-up for ${anonymousLabel || chat?.author || 'agent'}…` : 'Ask anything…'} placeholderTextColor={theme.textMuted}
          multiline maxLength={16000} editable={connected && Boolean(chat?.writable) && !working} value={draft} onChangeText={setDraft}
          onFocus={() => { setFocused(true); close(); }} onBlur={() => setFocused(false)}
          style={[s.input, short && s.inputShort, { color: theme.text }]} />
        {recording && (
          <View style={s.voice}>
            <ActivityIndicator size="small" color={theme.error} />
            <Text style={[s.voiceText, { color: theme.error }]}>
              {voice.finishing ? 'Transcribing...' : voice.starting ? 'Starting microphone…' : 'Listening… speak now'}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Stop voice input" disabled={voice.finishing} onPress={voice.stop} hitSlop={10}>
              <Text style={[s.voiceStop, { color: theme.error }]}>Done</Text>
            </Pressable>
          </View>
        )}
        <View style={s.toolbar}>
          {canAttach && <Pressable accessibilityRole="button" accessibilityLabel="Add attachment" disabled={composeDisabled} hitSlop={4}
            onPress={() => {
              Keyboard.dismiss();
              close();
              const actions: Array<{ text: string; onPress?: () => void; style?: 'cancel' }> = [
                { text: photo ? 'Replace photo' : 'Photo library', onPress: attachPhoto },
                { text: file ? 'Replace file' : 'Choose file', onPress: attachFile },
              ];
              if (!fixedProvider) {
                actions.push({
                  text: 'Send private secret (/secret)',
                  onPress: () => { setSecretError(''); setSecretOpen(true); },
                });
              }
              actions.push({ text: 'Cancel', style: 'cancel' });
              Alert.alert('Add to message', 'Files up to 5 MB · Secrets are stored privately for 24h', actions);
            }}
            style={({ pressed }) => [s.round, { backgroundColor: pressed ? theme.pressed : 'transparent', opacity: composeDisabled ? 0.4 : 1 }]}>
            <Ionicons name="attach" color={theme.textSecondary} size={22} />
          </Pressable>}
          <View style={s.spacer} />
          <View style={[s.pills, { backgroundColor: theme.pressed }]}>
            <Pressable style={({ pressed }) => [s.pill, { backgroundColor: choices ? theme.active : pressed ? theme.pressed : 'transparent', opacity: configLocked && !fixedProvider ? 0.55 : 1 }]}
              disabled={configDisabled || fixedProvider} hitSlop={4}
              accessibilityRole={fixedProvider ? undefined : 'button'} accessibilityLabel={fixedProvider ? undefined : 'Choose agent and model'}
              accessibilityValue={fixedProvider ? undefined : { text: fullLabel }} onPress={() => {
                Keyboard.dismiss();
                if (choices) close();
                else void runConfig(async () => {
                  setEffortOpen(false);
                  const [list, termList] = await Promise.all([
                    agents(),
                    terminalAgents ? terminalAgents().catch(() => []) : Promise.resolve([]),
                  ]);
                  setChoices(list);
                  setTerminalChoices(termList);
                });
              }}>
              {!fixedProvider && <AgentMark brand={chat?.brand ?? chat?.provider} name={chat?.author} fallback color={theme.text} size={16} />}
              <Text numberOfLines={1} style={[s.pillText, { color: fixedProvider ? theme.textSecondary : theme.text }]}>
                {fixedProvider || !chat ? fullLabel : modelName || chat.author}
              </Text>
              {!fixedProvider && !hasEffort && <Ionicons name="chevron-down" size={12} color={theme.textMuted} />}
            </Pressable>
            {hasEffort && <Pressable disabled={configDisabled} accessibilityRole="button" hitSlop={4}
              accessibilityLabel="Choose reasoning level" accessibilityValue={{ text: effortLabel(chat?.effort) }}
              style={({ pressed }) => [s.pill, s.effortPill, { backgroundColor: effortOpen ? theme.active : pressed ? theme.pressed : 'transparent', opacity: configLocked ? 0.55 : 1 }]}
              onPress={() => { Keyboard.dismiss(); setChoices(null); setAgent(null); setEffortOpen((open) => !open); }}>
              <Text numberOfLines={1} style={[s.pillText, { color: theme.textSecondary }]}>{effortLabel(chat?.effort)}</Text>
              {!compact && <Ionicons name="chevron-down" size={12} color={theme.textMuted} />}
            </Pressable>}
          </View>
          <Pressable disabled={composeDisabled || voice.finishing} hitSlop={4} accessibilityRole="button"
            accessibilityLabel={voice.listening ? 'Stop voice input' : 'Voice input'}
            onPress={() => { Keyboard.dismiss(); close(); voice.toggle(); }}
            style={({ pressed }) => [s.round, { backgroundColor: recording ? theme.errorTint : pressed ? theme.pressed : 'transparent', opacity: composeDisabled ? 0.4 : 1 }]}>
            <Ionicons name={voice.listening ? 'mic' : 'mic-outline'} size={20} color={recording ? theme.error : theme.textSecondary} />
          </Pressable>
          {canStop && (
            <Pressable disabled={stopping} accessibilityRole="button" accessibilityLabel="Stop" hitSlop={4}
              style={({ pressed }) => [s.round, { backgroundColor: STOP_RED, opacity: stopping ? 0.45 : pressed ? 0.8 : 1 }]}
              onPress={() => {
                setStopping(true); setError('');
                stop!().catch((e) => setError(e instanceof Error ? e.message : 'Could not stop the turn.')).finally(() => setStopping(false));
              }}>
              <Ionicons name="stop" color="#FFFFFF" size={14} />
            </Pressable>
          )}
          {(!canStop || showQueue) && (
            <Pressable disabled={sendDisabled} accessibilityRole="button" hitSlop={4}
              accessibilityLabel={canQueue ? 'Queue message' : 'Send message'}
              style={({ pressed }) => [s.round, { backgroundColor: sendDisabled ? theme.raised : theme.accent, opacity: pressed ? 0.8 : 1 }]}
              onPress={() => submitMessage(canQueue)}>
              <Ionicons name={canQueue ? 'return-down-forward' : 'arrow-up'} color={sendDisabled ? theme.textMuted : theme.onAccent} size={19} />
            </Pressable>
          )}
        </View>
      </View>
      {footer}
      {secretOpen && (
        <Sheet theme={theme} onClose={() => setSecretOpen(false)}>
          <ScrollView contentContainerStyle={s.secretBody} keyboardShouldPersistTaps="handled">
            <View style={s.row}>
              <Ionicons name="lock-closed-outline" size={18} color={theme.text} />
              <Text style={[s.secretTitle, { color: theme.text }]}>Send private secret</Text>
            </View>
            <Text style={[s.secretNote, { color: theme.textSecondary }]}>
              Saved to an owner-only 24-hour file on your computer. Only the file path is sent to the agent — the raw value never enters chat history.
            </Text>
            <TextInput
              accessibilityLabel="Secret name"
              placeholder="Secret name (e.g. OPENAI_API_KEY)"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="characters"
              autoCorrect={false}
              value={secretName}
              onChangeText={(v) => { setSecretName(v); setSecretError(''); }}
              style={[s.secretInput, { color: theme.text, backgroundColor: theme.raised, borderColor: theme.border }]}
            />
            <TextInput
              accessibilityLabel="Secret value"
              placeholder="Secret value"
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={secretValue}
              onChangeText={(v) => { setSecretValue(v); setSecretError(''); }}
              style={[s.secretInput, { color: theme.text, backgroundColor: theme.raised, borderColor: theme.border }]}
            />
            <TextInput
              accessibilityLabel="Optional note"
              placeholder="Optional note for the agent"
              placeholderTextColor={theme.textMuted}
              value={secretNote}
              onChangeText={setSecretNote}
              style={[s.secretInput, { color: theme.text, backgroundColor: theme.raised, borderColor: theme.border }]}
            />
            {!!secretError && <Text accessibilityRole="alert" style={[s.secretNote, { color: theme.error }]}>{secretError}</Text>}
            <View style={s.secretActions}>
              <Pressable accessibilityRole="button" onPress={() => setSecretOpen(false)}
                style={({ pressed }) => [s.secretBtn, { borderColor: theme.borderStrong }, pressed && { backgroundColor: theme.pressed }]}>
                <Text style={{ color: theme.text, fontWeight: '600' }}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={submitSecret}
                style={({ pressed }) => [s.secretBtn, { backgroundColor: theme.accent, borderColor: theme.accent }, pressed && { opacity: 0.8 }]}>
                <Text style={{ color: theme.onAccent, fontWeight: '600' }}>Send privately</Text>
              </Pressable>
            </View>
          </ScrollView>
        </Sheet>
      )}
    </View>
  );
}

/** The desktop's stop button. */
const STOP_RED = '#D52D49';

const s = StyleSheet.create({
  dock: { gap: 8, width: '100%', maxWidth: 780, alignSelf: 'center' },
  dockShort: { gap: 5 },
  card: { borderRadius: 16, borderWidth: 1, padding: 8, gap: 6 },
  cardShort: { borderRadius: 14, padding: 5, gap: 0 },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  picker: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 14, borderWidth: 1 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  sectionDivider: { marginTop: 4, paddingTop: 8, paddingBottom: 2, borderTopWidth: StyleSheet.hairlineWidth },
  sectionHeading: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  termBadge: { borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2 },
  termBadgeText: { fontSize: 10.5, fontWeight: '600', fontFamily: 'monospace' },
  action: { minHeight: 40, paddingHorizontal: 6, justifyContent: 'center' },
  label: { fontWeight: '600' },
  note: { paddingVertical: 8 },
  input: { minHeight: 50, maxHeight: 160, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 6, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
  inputShort: { minHeight: 34, maxHeight: 72, paddingTop: 5, paddingBottom: 5, fontSize: 15, lineHeight: 20 },
  status: { fontSize: 13, paddingHorizontal: 12 },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingHorizontal: 4, paddingTop: 4, paddingBottom: 4 },
  photo: { width: 56, height: 56, borderRadius: 10 },
  photoShort: { width: 40, height: 40, borderRadius: 10 },
  photoRemove: { position: 'absolute', top: -5, right: -5, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  fileChip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36, maxWidth: 220, paddingHorizontal: 11, borderRadius: 12 },
  fileName: { flexShrink: 1, fontSize: 13.5, fontWeight: '500' },
  spacer: { flex: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pills: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', borderRadius: 17, overflow: 'hidden' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 11, minWidth: 0, flexShrink: 1 },
  effortPill: { flexShrink: 0, maxWidth: '50%', gap: 4, paddingLeft: 0 },
  pillText: { fontSize: 13.5, fontWeight: '500', flexShrink: 1 },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  queueBox: { borderRadius: 14, borderWidth: 1, overflow: 'hidden' },
  queueHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8 },
  queueLabel: { fontSize: 11.5, fontWeight: '600' },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderTopWidth: StyleSheet.hairlineWidth },
  queueText: { flex: 1, fontSize: 13.5, lineHeight: 18 },
  queueRemove: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  voice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingBottom: 8 },
  voiceText: { flex: 1, fontSize: 13, fontWeight: '600' },
  voiceStop: { fontSize: 13, fontWeight: '700' },
  modelSearch: { height: 38, borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, fontSize: 14, marginVertical: 6 },
  customRemove: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  secretBody: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8, gap: 10 },
  secretTitle: { fontSize: 17, fontWeight: '600' },
  secretNote: { fontSize: 13, lineHeight: 18 },
  secretInput: { minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 15 },
  secretActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  secretBtn: { minHeight: 42, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
