import { useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Theme } from './theme';

type Option = { id: string; label: string };
export type BotValues = {
  name: string; instructions: string; soul: string; starterPrompts: string[];
  agent: string; model: string; access: string; projectDir: string;
  enabled: boolean; schedule: string; time: string; day: number; mcpKeys: string[];
  browser: boolean; browserVisible: boolean; computerUse: boolean; canCreateBots: boolean;
  voiceOver: boolean; voiceOverProvider: string; voiceOverModel: string; imageProvider: string; videoProvider: string;
};
export type BotEdit = {
  values: BotValues; local: boolean; agents: { command: string; name: string }[];
  connectors: { key: string; name: string; usable: boolean }[]; folders: Option[];
  speechProviders: (Option & { local: boolean })[]; imageProviders: Option[]; videoProviders: Option[];
};

const SCHEDULES = [
  { id: 'manual', label: 'On demand' }, { id: 'hourly', label: 'Hourly' }, { id: 'daily', label: 'Daily' },
  { id: 'weekdays', label: 'Weekdays' }, { id: 'weekly', label: 'Weekly' },
];
const ACCESS = [
  { id: 'research', label: 'Research only' }, { id: 'folder', label: 'Work in its folder' }, { id: 'full', label: 'Full access' },
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label, id) => ({ id: String(id), label }));

export default function BotEditor({ theme, name, config, values, onChange, onAvatar, onClose, onSave, saving, error, loadModels }: {
  theme: Theme; name: string; config: BotEdit | null; values: BotValues | null;
  onChange: (values: BotValues) => void; onAvatar: () => void; onClose: () => void; onSave: () => void;
  saving: boolean; error: string; loadModels: (agent: string) => Promise<Option[]>;
}) {
  const [section, setSection] = useState('Identity');
  const [models, setModels] = useState<{ agent: string; options: Option[]; error?: boolean }>();
  const agent = values?.agent;
  const modelSection = section === 'Runtime';
  useEffect(() => {
    if (!modelSection || !agent) return;
    let active = true;
    setModels(undefined);
    void loadModels(agent).then(
      (options) => { if (active) setModels({ agent, options }); },
      () => { if (active) setModels({ agent, options: [], error: true }); },
    );
    return () => { active = false; };
  }, [agent, loadModels, modelSection]);

  const styles = {
    card: [s.card, { backgroundColor: theme.card, borderColor: theme.border }],
    text: { color: theme.text },
    muted: { color: theme.textSecondary },
  };
  const change = <K extends keyof BotValues>(key: K, value: BotValues[K]) => {
    if (values) onChange({ ...values, [key]: value });
  };
  const field = (label: string, value: string, update: (text: string) => void, maxLength: number, multiline = false, placeholder?: string) => (
    <View style={s.field}>
      <Text style={[s.label, styles.text]}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={update} maxLength={maxLength} multiline={multiline}
        editable={!saving} placeholder={placeholder} placeholderTextColor={theme.textMuted}
        style={[s.input, styles.text, { backgroundColor: theme.raised }, multiline && s.multiline]} />
    </View>
  );
  const choices = (label: string, value: string, options: Option[], pick: (id: string) => void) => (
    <View style={s.field}>
      <Text style={[s.label, styles.text]}>{label}</Text>
      <View style={s.options}>{options.map((option) => (
        <Pressable key={option.id} accessibilityRole="button" accessibilityState={{ selected: option.id === value }}
          disabled={saving} style={[s.chip, { backgroundColor: option.id === value ? theme.active : theme.raised }]}
          onPress={() => pick(option.id)}>
          {option.id === value && <Ionicons name="checkmark" size={15} color={theme.text} />}
          <Text style={styles.text}>{option.label}</Text>
        </Pressable>
      ))}</View>
    </View>
  );
  const toggle = (label: string, value: boolean, update: (value: boolean) => void, disabled = false) => (
    <View style={s.toggle}>
      <Text style={[s.label, styles.text, s.grow]}>{label}</Text>
      <Switch accessibilityLabel={label} value={value} disabled={saving || disabled} onValueChange={update} />
    </View>
  );
  const card = (title: string, icon: keyof typeof Ionicons.glyphMap, body: ReactNode) => section === title && (
    <View style={styles.card}>
      <View style={s.section}>
        <View style={[s.tile, { backgroundColor: theme.raised }]}><Ionicons name={icon} size={20} color={theme.text} /></View>
        <Text style={[s.sectionTitle, styles.text, s.grow]}>{title}</Text>
      </View>
      <View style={s.cardBody}>{body}</View>
    </View>
  );
  const agentOptions = config?.agents.map(({ command, name: label }) => ({ id: command, label })) ?? [];
  if (agent && !agentOptions.some(({ id }) => id === agent)) agentOptions.unshift({ id: agent, label: agent });
  const modelOptions = models?.agent === agent ? models?.options ?? [] : [];
  const usableMedia = config?.local && values?.access !== 'research' && !/(^|[\\/])(agy|droid)(\.exe)?(?:\s|$)/i.test(agent ?? '');
  const withCurrent = (options: Option[], value: string) => value && !options.some(({ id }) => id === value) ? [{ id: value, label: value }, ...options] : options;

  return (
    <SafeAreaView style={[s.root, { backgroundColor: theme.bg }]}>
      <KeyboardAvoidingView style={[s.grow, s.container]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel editing bot" disabled={saving} onPress={onClose}
            style={[s.tile, { backgroundColor: theme.raised }]}><Ionicons name="arrow-back" size={22} color={theme.text} /></Pressable>
          <View style={s.grow}>
            <Text style={[s.title, styles.text]}>Edit bot</Text>
            <Text numberOfLines={1} style={styles.muted}>{name}</Text>
          </View>
        </View>
        {config && values && <View style={s.sectionTabs}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.sectionTabsContent}
            keyboardShouldPersistTaps="handled" accessibilityRole="tablist">
            {['Identity', 'Runtime', 'Tools', ...(usableMedia ? ['Media'] : []), 'Schedule'].map((title) => (
              <Pressable key={title} accessibilityRole="tab" accessibilityLabel={title} accessibilityState={{ selected: title === section }}
                onPress={() => setSection(title)} style={[s.sectionTab, { backgroundColor: title === section ? theme.active : theme.raised }]}>
                <Text style={[s.label, title === section ? styles.text : styles.muted]}>{title}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>}
        <ScrollView key={section} style={s.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
          {!values && !error && <Text style={styles.muted}>Loading bot…</Text>}
          {config && values && <>
            {card('Identity', 'person-circle-outline', <>
              <Pressable accessibilityRole="button" disabled={saving} onPress={onAvatar} style={[s.chip, { backgroundColor: theme.raised }]}>
                <Ionicons name="image-outline" size={17} color={theme.text} /><Text style={styles.text}>Change avatar</Text>
              </Pressable>
              {field('Bot name', values.name, (value) => change('name', value), 120)}
              {field('Instructions', values.instructions, (value) => change('instructions', value), 20000, true)}
              {field('SOUL.md', values.soul, (value) => change('soul', value), 8000, true, 'Personality, voice and boundaries')}
              {[0, 1, 2].map((index) => <View key={index}>{field(`Starter prompt ${index + 1}`, values.starterPrompts[index] ?? '', (value) => {
                const prompts = Array.from({ length: 3 }, (_, i) => values.starterPrompts[i] ?? '');
                prompts[index] = value;
                change('starterPrompts', prompts);
              }, 160)}</View>)}
            </>)}
            {card('Runtime', 'terminal-outline', <>
              <Text style={styles.muted}>{config.local ? 'Runs on the paired computer' : 'Runs on the connected box'}</Text>
              {choices('Coding tool', values.agent, agentOptions, (value) => onChange({ ...values, agent: value, model: '' }))}
              {choices('Model', values.model, [{ id: '', label: 'Default' }, ...withCurrent(modelOptions, values.model)], (value) => change('model', value))}
              {!models && <Text style={styles.muted}>Loading available models…</Text>}
              {models?.error && <Text style={styles.muted}>Could not refresh the model list.</Text>}
              {choices('Access', values.access, ACCESS, (value) => change('access', value))}
              {config.folders.length > 0 && choices('Project', values.projectDir, [{ id: '', label: 'None' }, ...config.folders], (value) => change('projectDir', value))}
              {field('Project folder', values.projectDir, (value) => change('projectDir', value), 4096, false, 'Optional path on the host')}
            </>)}
            {card('Tools', 'construct-outline', <>
              {toggle('Browser', values.browser, (value) => change('browser', value))}
              {config.local && values.browser && toggle('Show browser window', values.browserVisible, (value) => change('browserVisible', value))}
              {toggle('Computer use', values.computerUse, (value) => change('computerUse', value))}
              {toggle('Bot Builder', values.canCreateBots, (value) => change('canCreateBots', value))}
              <Text style={[s.label, styles.text]}>Connectors</Text>
              {config.connectors.length ? config.connectors.map(({ key, name: label, usable }) => (
                <View key={key}>{toggle(label, values.mcpKeys.includes(key), (value) => {
                  change('mcpKeys', value ? [...values.mcpKeys, key] : values.mcpKeys.filter((entry) => entry !== key));
                }, !usable && !values.mcpKeys.includes(key))}</View>
              )) : <Text style={styles.muted}>No desktop connectors available.</Text>}
            </>)}
            {usableMedia && card('Media', 'mic-outline', <>
              {toggle('Voice-over', values.voiceOver, (value) => change('voiceOver', value))}
              {values.voiceOver && choices('Voice-over provider', values.voiceOverProvider, config.speechProviders, (value) =>
                onChange({ ...values, voiceOverProvider: value, voiceOverModel: '' }))}
              {values.voiceOver && config.speechProviders.find(({ id }) => id === values.voiceOverProvider)?.local &&
                field('Voice-over model', values.voiceOverModel, (value) => change('voiceOverModel', value), 160, false, 'Default')}
              {choices('Image fallback provider', values.imageProvider, [{ id: '', label: 'None' }, ...config.imageProviders], (value) => change('imageProvider', value))}
              {choices('Video fallback provider', values.videoProvider, [{ id: '', label: 'None' }, ...config.videoProviders], (value) => change('videoProvider', value))}
            </>)}
            {card('Schedule', 'calendar-outline', <>
              {choices('Frequency', values.schedule, SCHEDULES, (value) => change('schedule', value))}
              {values.schedule !== 'manual' && <>
                {toggle('Schedule enabled', values.enabled, (value) => change('enabled', value))}
                {field('Time (HH:MM, host time)', values.time, (value) => change('time', value), 5)}
                {values.schedule === 'weekly' && choices('Weekday', String(values.day), DAYS, (value) => change('day', Number(value)))}
              </>}
            </>)}
          </>}
        </ScrollView>
        <View style={[s.footer, { borderColor: theme.border, backgroundColor: theme.bg }]}>
          {!!error && <Text accessibilityRole="alert" style={{ color: theme.error }}>{error}</Text>}
          {values && <Pressable accessibilityRole="button" disabled={saving || !values.name.trim() || !values.instructions.trim()}
            onPress={onSave} style={[s.save, { backgroundColor: theme.accent, opacity: saving || !values.name.trim() || !values.instructions.trim() ? 0.5 : 1 }]}>
            <Text style={[s.label, { color: theme.onAccent }]}>{saving ? 'Saving…' : 'Save bot'}</Text>
          </Pressable>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 }, grow: { flex: 1, minWidth: 0 },
  container: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  title: { fontSize: 26, fontWeight: '700', letterSpacing: -0.5 },
  content: { padding: 16, gap: 12 },
  sectionTabs: { paddingBottom: 3 },
  sectionTabsContent: { gap: 7, paddingHorizontal: 16 },
  sectionTab: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 22 },
  card: { borderWidth: 1, borderRadius: 18 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  tile: { width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { fontSize: 17, fontWeight: '700' },
  cardBody: { padding: 16, paddingTop: 2, gap: 15 },
  field: { gap: 7 }, label: { fontSize: 15, fontWeight: '600' },
  input: { borderRadius: 11, padding: 12, fontSize: 16, minHeight: 46 },
  multiline: { minHeight: 110, textAlignVertical: 'top' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 42, paddingHorizontal: 12, borderRadius: 13, maxWidth: '100%' },
  toggle: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 8 },
  footer: { padding: 14, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  save: { minHeight: 48, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});
