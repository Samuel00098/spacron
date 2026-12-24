import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark, IconMark, type LoadIcon } from './BrandIcons';
import { agentLine, wakeLabel } from './chatList';
import type { ChatListRow } from './ChatRows';
import type { ChatPlace } from './ChatWorkspace';
import Sheet from './Sheet';
import type { Theme } from './theme';

export type ChatAction = 'pin' | 'unpin' | 'snooze' | 'settle' | 'activate' | 'archive' | 'rename';
export type ExportFormat = 'html' | 'md' | 'share';
export const ACCESS_LABELS: Record<string, string> = { 'full-access': 'Full access', auto: 'Auto', ask: 'Ask' };

/** Asks before merging, in the desktop's words. */
export function askToMerge(place: ChatPlace, merge: () => void) {
  Alert.alert(`Merge ${place.branch} into ${place.target}?`,
    'Uncommitted changes in the worktree are committed to its branch first. Nothing is pushed, and the worktree stays for this chat.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Merge', onPress: merge },
    ]);
}

/** The desktop's hover card and row buttons for one chat. Without `update` it only shows the details. */
export default function ChatDetailsSheet({ theme: t, chat, project, loadIcon, loadPlace, update, merge, exportChat, remove, onClose }: {
  theme: Theme; chat: ChatListRow; project?: { id: string; name: string; icon?: string }; loadIcon: LoadIcon;
  loadPlace?: () => Promise<ChatPlace>;
  update?: (action: ChatAction, preset?: string) => Promise<void>;
  merge?: () => Promise<{ merged: boolean; message: string }>;
  /** Resolves with a note to show once the sheet has closed. */
  exportChat?: (format: ExportFormat) => Promise<string | void>;
  remove?: () => void; onClose: () => void;
}) {
  const [place, setPlace] = useState<ChatPlace>();
  const [loading, setLoading] = useState(Boolean(loadPlace));
  // False when the desktop is too old to file chats from here.
  const [supported, setSupported] = useState(true);
  const [snoozing, setSnoozing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void loadPlace?.().then((value) => { if (alive.current) setPlace(value); }, () => { if (alive.current) setSupported(false); })
      .finally(() => { if (alive.current) setLoading(false); });
    return () => { alive.current = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per opening

  const run = async (label: string, work: () => Promise<void>) => {
    if (working) return;
    setWorking(label);
    setError('');
    try { await work(); if (alive.current) onClose(); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'The desktop did not respond.'); }
    finally { if (alive.current) setWorking(''); }
  };
  const act = (label: string, action: ChatAction, preset?: string) => void run(label, () => update!(action, preset));
  const saveAs = (format: ExportFormat) => void run(format === 'share' ? 'Preparing…' : 'Saving…', async () => {
    const note = await exportChat!(format);
    if (note) Alert.alert('Saved on your computer', note);
  });
  const rename = () => {
    const title = newTitle?.trim();
    if (title) act('Renaming…', 'rename', title);
  };
  const settle = () => {
    if (!place?.unmerged || !merge) { act('Settling…', 'settle'); return; }
    Alert.alert(`Merge ${place.branch} into ${place.target}?`,
      `It has changes ${place.target} does not have yet. Uncommitted changes are committed to its branch first.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Just settle', onPress: () => act('Settling…', 'settle') },
        { text: 'Merge and settle', onPress: () => void run('Merging…', async () => {
          const result = await merge();
          if (!result.merged) throw new Error(result.message);
          await update!('settle');
        }) },
      ]);
  };

  const now = Date.now();
  const running = chat.status === 'Running' || chat.status === 'Needs input';
  const snoozed = Boolean(chat.snoozedUntil && chat.snoozedUntil > now);
  const put = snoozed || Boolean(chat.settledAt);
  const worktree = place ? place.worktree : chat.worktree;
  const info = (key: string, icon: ReactNode, text: string) => (
    <View key={key} style={s.info}>
      <View style={s.icon}>{icon}</View>
      <Text style={[s.infoText, { color: t.textSecondary }]}>{text}</Text>
    </View>
  );
  const ion = (name: keyof typeof Ionicons.glyphMap) => <Ionicons name={name} size={15} color={t.textMuted} />;
  const button = (label: string, icon: keyof typeof Ionicons.glyphMap, onPress: () => void, danger = false) => (
    <Pressable key={label} accessibilityRole="button" disabled={Boolean(working)} onPress={onPress}
      style={({ pressed }) => [s.action, pressed && { backgroundColor: t.pressed }, Boolean(working) && { opacity: 0.45 }]}>
      <Ionicons name={icon} size={18} color={danger ? t.error : t.textSecondary} />
      <Text style={[s.actionText, { color: danger ? t.error : t.text }]}>{label}</Text>
    </Pressable>
  );

  return (
    <Sheet theme={t} onClose={onClose}>
      <ScrollView contentContainerStyle={s.body} bounces={false} keyboardShouldPersistTaps="handled">
        <View style={s.details}>
          <Text style={[s.title, { color: t.text }]}>{chat.title}</Text>
          {info('project', project ? <IconMark kind="project" id={project.id} icon={project.icon} load={loadIcon} size={15} color={t.textSecondary} /> : ion('chatbubble-ellipses-outline'), project?.name ?? 'No Project')}
          {info('agent', <AgentMark brand={chat.brand} name={chat.author} size={15} color={t.text} fallback />, agentLine(chat))}
          {chat.previousAgents?.map((agent, index) => info(`from-${index}`,
            <AgentMark brand={agent.brand} name={agent.name} size={15} color={t.text} fallback />,
            `Handed over from ${[agent.name, agent.model].filter(Boolean).join(' · ')}`))}
          {!!chat.access && info('access', ion('shield-checkmark-outline'), ACCESS_LABELS[chat.access] ?? chat.access)}
          {!!project && (worktree || place) && info('place', ion('folder-outline'), worktree ? `Worktree · ${worktree}` : 'Main checkout')}
          {!!place?.branch && info('branch', ion('git-branch-outline'), place.unmerged ? `${place.branch} · not merged into ${place.target}` : place.branch)}
          {!!chat.updatedAt && info('time', ion('time-outline'), snoozed ? wakeLabel(chat.snoozedUntil!, now)
            : `Updated ${new Date(chat.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`)}
        </View>
        {!!error && <Text accessibilityRole="alert" style={[s.error, { color: t.error }]}>{error}</Text>}
        {(loading || !!working) && <View style={s.loading}>
          <ActivityIndicator size="small" color={t.textSecondary} />
          {!!working && <Text style={{ color: t.textSecondary, fontSize: 13 }}>{working}</Text>}
        </View>}
        {!loading && (update || remove || exportChat) && <View style={[s.actions, { borderTopColor: t.border }]}>
          {snoozing ? <>
            {button('Back', 'chevron-back', () => setSnoozing(false))}
            {place?.snooze?.map((preset) => button(preset.label, 'time-outline', () => act('Snoozing…', 'snooze', preset.id)))}
          </> : exporting ? <>
            {button('Back', 'chevron-back', () => setExporting(false))}
            {button('Share as text', 'share-outline', () => saveAs('share'))}
            {button('Save as web page on the computer', 'globe-outline', () => saveAs('html'))}
            {button('Save as Markdown on the computer', 'document-text-outline', () => saveAs('md'))}
          </> : newTitle !== null ? <>
            <TextInput autoFocus value={newTitle} onChangeText={setNewTitle} maxLength={200} editable={!working} selectTextOnFocus
              accessibilityLabel="Chat name" placeholder="Chat name" placeholderTextColor={t.textMuted} returnKeyType="done" onSubmitEditing={rename}
              style={[s.input, { color: t.text, backgroundColor: t.raised, borderColor: t.border }]} />
            {!!newTitle.trim() && button('Save name', 'checkmark', rename)}
            {button('Cancel', 'close', () => setNewTitle(null))}
          </> : <>
            {update && supported && <>
              {put && button(snoozed ? 'Wake now' : 'Return to active', 'arrow-undo-outline', () => act('Moving…', 'activate'))}
              {!put && button(chat.pinned ? 'Unpin' : 'Pin', 'pin-outline', () => act('Saving…', chat.pinned ? 'unpin' : 'pin'))}
              {!put && !running && !!place?.snooze?.length && button('Snooze', 'time-outline', () => setSnoozing(true))}
              {!put && !running && button('Settle', 'checkmark-circle-outline', settle)}
              {button('Rename', 'pencil-outline', () => setNewTitle(chat.title))}
              {!running && button('Archive', 'archive-outline', () => act('Archiving…', 'archive'))}
            </>}
            {exportChat && supported && button('Export', 'share-outline', () => setExporting(true))}
            {remove && (!running || chat.view === 'terminal') && button('Delete', 'trash-outline', remove, true)}
          </>}
        </View>}
      </ScrollView>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { paddingBottom: 4 },
  details: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 14, gap: 9 },
  title: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.2, marginBottom: 2 },
  info: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  icon: { width: 18, height: 19, alignItems: 'center', justifyContent: 'center' },
  infoText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19 },
  error: { fontSize: 13, lineHeight: 18, paddingHorizontal: 20, paddingBottom: 12 },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingBottom: 14 },
  actions: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 8, paddingTop: 6 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 46, paddingHorizontal: 12, borderRadius: 10 },
  actionText: { fontSize: 15 },
  input: { marginHorizontal: 12, marginVertical: 8, paddingHorizontal: 12, minHeight: 44, borderWidth: 1, borderRadius: 10, fontSize: 16 },
});
