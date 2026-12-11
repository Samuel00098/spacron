import { useEffect, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { Theme } from './theme';

export type ChatState = {
  provider: string; author: string; brand?: string | null; model: string | null; effort?: string; busy: boolean; writable: boolean; canDelete?: boolean;
};
export type ChatAgent = { id: string; name: string; brand?: string | null };
export type ChatEffort = { id: string; label: string };
export type ChatModel = { id: string; label: string; efforts?: ChatEffort[] };

export default function ChatComposer({ chat, connected, theme, fixedProvider, agents, models, configure, send, stop }: {
  chat?: ChatState; connected: boolean; theme: Theme;
  stop?: () => Promise<void>;
  fixedProvider?: boolean;
  agents: () => Promise<ChatAgent[]>; models: (agent: string) => Promise<ChatModel[]>;
  configure: (agent: string, model: string | null | undefined, effort?: string) => Promise<void>; send: (text: string) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<ChatAgent[] | null>(null);
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [modelChoices, setModelChoices] = useState<ChatModel[]>([]);
  const [efforts, setEfforts] = useState<ChatEffort[] | null>(null);
  const [effortOpen, setEffortOpen] = useState(false);
  const disabled = !connected || !chat?.writable || chat.busy || working;
  const [stopping, setStopping] = useState(false);
  const canStop = Boolean(stop && connected && chat?.busy);
  const locked = working || Boolean(chat?.busy);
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
    <View style={[s.shell, { backgroundColor: theme.bg, borderColor: theme.border, paddingBottom: Math.max(insets.bottom, 8) }]}>
      {effortOpen && efforts && (
        <View style={s.picker}>
          <View style={s.row}>
            <Text style={[s.label, s.grow, { color: theme.text }]}>Reasoning level</Text>
            <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close reasoning picker" style={s.action}>
              <Ionicons name="close" color={theme.text} size={20} />
            </Pressable>
          </View>
          <ScrollView style={s.options} keyboardShouldPersistTaps="handled">
            {[{ id: 'default', label: 'Default' }, ...efforts].map((item) => {
              const selected = (chat?.effort ?? 'default') === item.id;
              return <Pressable key={item.id} disabled={disabled} onPress={() => void applyEffort(item.id)}
                accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                <Text style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
              </Pressable>;
            })}
          </ScrollView>
        </View>
      )}
      {choices && (
        <View style={s.picker}>
          <View style={s.row}>
            <Text style={[s.label, s.grow, { color: theme.text }]}>{agent ? `${agent.name} models` : 'Choose an agent'}</Text>
            {agent && <Pressable disabled={working} onPress={() => setAgent(null)} accessibilityRole="button" style={s.action}>
              <Text style={{ color: theme.text }}>Agents</Text>
            </Pressable>}
            <Pressable disabled={working} onPress={close} accessibilityRole="button" accessibilityLabel="Close model picker" style={s.action}>
              <Ionicons name="close" color={theme.text} size={20} />
            </Pressable>
          </View>
          <ScrollView style={s.options} keyboardShouldPersistTaps="handled">
            {agent ? <>
              {agent.id !== chat?.provider && <Pressable disabled={disabled} onPress={() => void apply(null)} style={s.option} accessibilityRole="button">
                <Text style={{ color: theme.text }}>Use agent default</Text>
              </Pressable>}
              {modelChoices.map((item) => {
                const selected = agent.id === chat?.provider && item.id === chat.model;
                return <Pressable key={item.id} disabled={disabled} onPress={() => void apply(item.id)}
                  accessibilityRole="button" accessibilityState={{ selected }} style={s.option}>
                  <Text style={[s.grow, { color: theme.text }]}>{item.label}</Text>
                  {selected && <Ionicons name="checkmark" size={18} color={theme.text} />}
                </Pressable>;
              })}
              {!modelChoices.length && <Text style={[s.note, { color: theme.textSecondary }]}>No models listed by the desktop.</Text>}
            </> : choices.map((item) => (
              <Pressable key={item.id} disabled={disabled} onPress={() => void choose(item)} style={s.option} accessibilityRole="button">
                <AgentMark brand={item.brand ?? undefined} color={theme.text} size={20} />
                <Text style={[s.grow, { color: theme.text }]}>{item.name}</Text>
                <Ionicons name="chevron-forward" size={15} color={theme.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      <TextInput accessibilityLabel="Message" placeholder="Message…" placeholderTextColor={theme.textSecondary}
        multiline maxLength={16000} editable={connected && Boolean(chat?.writable) && !working} value={draft} onChangeText={setDraft}
        onFocus={close}
        style={[s.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]} />
      {Boolean(error) && <Text accessibilityRole="alert" style={{ color: theme.error }}>{error}</Text>}
      <View style={s.row}>
        <Pressable style={[s.selector, s.grow, { backgroundColor: theme.raised, opacity: locked ? 0.4 : 1 }]} disabled={disabled || fixedProvider}
          accessibilityRole={fixedProvider ? undefined : "button"} accessibilityLabel={fixedProvider ? undefined : "Choose agent and model"} onPress={() => {
            Keyboard.dismiss();
            if (choices) close();
            else void run(async () => { setChoices(await agents()); });
          }}>
          {!fixedProvider && <AgentMark brand={chat?.brand ?? undefined} color={theme.text} size={16} />}
          <Text numberOfLines={1} style={[s.grow, s.label, { color: theme.text }]}>
            {chat ? [chat.author, chat.model || 'Default model'].join(' · ') : 'Loading chat'}
          </Text>
          {!fixedProvider && <Ionicons name="chevron-down" size={14} color={theme.textSecondary} />}
        </Pressable>
        {!fixedProvider && Boolean(efforts?.length) && <Pressable disabled={disabled} accessibilityRole="button"
          accessibilityLabel="Choose reasoning level" style={[s.selector, { backgroundColor: theme.raised, opacity: locked ? 0.4 : 1 }]}
          onPress={() => { Keyboard.dismiss(); setChoices(null); setAgent(null); setEffortOpen((open) => !open); }}>
          <Ionicons name="bulb-outline" size={16} color={theme.text} />
          <Text numberOfLines={1} style={[s.label, { color: theme.text }]}>{effortLabel(chat?.effort)}</Text>
        </Pressable>}
        {canStop ? <Pressable disabled={stopping} accessibilityRole="button" accessibilityLabel="Stop"
          style={[s.send, { backgroundColor: theme.accent, opacity: stopping ? 0.45 : 1 }]}
          onPress={() => {
            setStopping(true); setError('');
            stop!().catch((e) => setError(e instanceof Error ? e.message : 'Could not stop the turn.')).finally(() => setStopping(false));
          }}>
          <Ionicons name="square" color={theme.onAccent} size={16} />
        </Pressable> : <Pressable disabled={disabled || !draft.trim()} accessibilityRole="button" accessibilityLabel="Send message"
          style={[s.send, { backgroundColor: theme.accent, opacity: disabled || !draft.trim() ? 0.45 : 1 }]}
          onPress={() => {
            const text = draft.trim();
            setDraft(''); close(); Keyboard.dismiss();
            void run(async () => { try { await send(text); } catch (e) { setDraft((d) => d || text); throw e; } });
          }}>
          <Ionicons name="arrow-up" color={theme.onAccent} size={22} />
        </Pressable>}
      </View>
      {(!connected || working || chat?.busy || (chat && !chat.writable)) && <Text style={{ color: theme.textSecondary }}>
        {!connected ? 'Connect to the desktop to send.' : working ? 'Waiting for the desktop…' : chat?.busy ? `${chat.author} is working…` : 'Open this chat on the desktop to continue.'}
      </Text>}
    </View>
  );
}

const s = StyleSheet.create({
  shell: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 10, gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  picker: { paddingHorizontal: 6 },
  options: { maxHeight: 170 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  action: { minHeight: 42, paddingHorizontal: 6, justifyContent: 'center' },
  label: { fontWeight: '600' },
  note: { paddingVertical: 8 },
  input: { minHeight: 46, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, textAlignVertical: 'top', borderWidth: 1, borderRadius: 12 },
  selector: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, minHeight: 42, gap: 6, paddingHorizontal: 10 },
  send: { width: 44, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
