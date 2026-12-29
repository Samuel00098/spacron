import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Sheet from './Sheet';
import type { Theme } from './theme';

/** Edit a sent message or rewind to its Git checkpoint. */
export default function EditMessageSheet({ theme: t, text, images, hasCheckpoint = false, send, rewindOnly, onClose }: {
  theme: Theme;
  text: string;
  images: number;
  hasCheckpoint?: boolean;
  send: (text: string, restoreFiles?: boolean) => Promise<void>;
  rewindOnly?: (restoreFiles: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [restoreFiles, setRestoreFiles] = useState(false);
  const [sending, setSending] = useState<'send' | 'rewind' | null>(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ready = Boolean(draft.trim()) && sending === null;
  const submit = async () => {
    if (!ready) return;
    setSending('send');
    setError('');
    try {
      await send(draft.trim(), hasCheckpoint && restoreFiles);
      if (alive.current) onClose();
    } catch (e) {
      // The sheet stays open, so the edited text is not lost.
      if (alive.current) setError(e instanceof Error && e.message !== 'timeout' ? e.message : 'The desktop did not answer in time. Check the chat before sending again.');
    } finally {
      if (alive.current) setSending(null);
    }
  };
  const submitRewind = async () => {
    if (!rewindOnly || sending !== null) return;
    setSending('rewind');
    setError('');
    try {
      await rewindOnly(hasCheckpoint && restoreFiles);
      if (alive.current) onClose();
    } catch (e) {
      if (alive.current) setError(e instanceof Error && e.message !== 'timeout' ? e.message : 'The desktop did not answer in time.');
    } finally {
      if (alive.current) setSending(null);
    }
  };
  return (
    <Sheet theme={t} onClose={() => { if (!sending) onClose(); }}>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={[s.title, { color: t.text }]}>Edit or rewind</Text>
        <TextInput accessibilityLabel="Message" value={draft} onChangeText={setDraft} multiline autoFocus editable={sending === null} maxLength={16000}
          style={[s.input, { color: t.text, backgroundColor: t.raised, borderColor: t.border }]} />
        <Text style={[s.note, { color: t.textSecondary }]}>
          Replies after this message are removed.{images ? ` Its ${images === 1 ? 'image is' : `${images} images are`} sent again.` : ''}
        </Text>
        {hasCheckpoint && (
          <View style={[s.checkpointRow, { backgroundColor: t.raised, borderColor: t.border }]}>
            <Ionicons name="git-commit-outline" size={18} color={t.textSecondary} style={{ marginTop: 2 }} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[s.checkpointTitle, { color: t.text }]}>Restore workspace files</Text>
              <Text style={[s.note, { color: t.textSecondary }]}>
                Reverts tracked files to the Git checkpoint before this turn. Gitignored files (like .env) are kept.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Restore workspace files to Git checkpoint"
              value={restoreFiles}
              disabled={sending !== null}
              onValueChange={setRestoreFiles}
              trackColor={{ true: t.accent, false: t.borderStrong }}
            />
          </View>
        )}
        {!!error && <Text accessibilityRole="alert" selectable style={[s.note, { color: t.error }]}>{error}</Text>}
        <View style={s.actions}>
          {rewindOnly && (
            <Pressable accessibilityRole="button" disabled={sending !== null} onPress={() => void submitRewind()}
              style={({ pressed }) => [s.button, s.rewindBtn, { borderColor: t.borderStrong, opacity: sending !== null ? 0.5 : 1 }, pressed && { backgroundColor: t.pressed }]}>
              {sending === 'rewind' && <ActivityIndicator size="small" color={t.text} />}
              <Text style={[s.label, { color: t.text }]}>{sending === 'rewind' ? 'Rewinding…' : 'Rewind only'}</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" disabled={sending !== null} onPress={onClose}
            style={({ pressed }) => [s.button, { borderColor: t.borderStrong, opacity: sending !== null ? 0.5 : 1 }, pressed && { backgroundColor: t.pressed }]}>
            <Text style={[s.label, { color: t.text }]}>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready, busy: sending === 'send' }} disabled={!ready} onPress={() => void submit()}
            style={({ pressed }) => [s.button, { backgroundColor: t.accent, borderColor: t.accent, opacity: ready ? pressed ? 0.8 : 1 : 0.5 }]}>
            {sending === 'send' && <ActivityIndicator size="small" color={t.onAccent} />}
            <Text style={[s.label, { color: t.onAccent }]}>{sending === 'send' ? 'Sending…' : 'Send'}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 4, gap: 10 },
  title: { fontSize: 17, fontWeight: '600' },
  input: { minHeight: 96, maxHeight: 260, borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 16, textAlignVertical: 'top' },
  note: { fontSize: 13, lineHeight: 18 },
  checkpointRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  checkpointTitle: { fontSize: 14, fontWeight: '600' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  button: { minHeight: 44, minWidth: 84, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  rewindBtn: { marginRight: 'auto' },
  label: { fontSize: 15, fontWeight: '600' },
});
