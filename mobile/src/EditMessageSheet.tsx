import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Sheet from './Sheet';
import type { Theme } from './theme';

/** Edit a sent message. Sending replaces it and everything after it in the chat. */
export default function EditMessageSheet({ theme: t, text, images, send, onClose }: {
  theme: Theme; text: string; images: number; send: (text: string) => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ready = Boolean(draft.trim()) && !sending;
  const submit = async () => {
    if (!ready) return;
    setSending(true);
    setError('');
    try {
      await send(draft.trim());
      if (alive.current) onClose();
    } catch (e) {
      // The sheet stays open, so the edited text is not lost.
      if (alive.current) setError(e instanceof Error && e.message !== 'timeout' ? e.message : 'The desktop did not answer in time. Check the chat before sending again.');
    } finally {
      if (alive.current) setSending(false);
    }
  };
  return (
    <Sheet theme={t} onClose={() => { if (!sending) onClose(); }}>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={[s.title, { color: t.text }]}>Edit message</Text>
        <TextInput accessibilityLabel="Message" value={draft} onChangeText={setDraft} multiline autoFocus editable={!sending} maxLength={16000}
          style={[s.input, { color: t.text, backgroundColor: t.raised, borderColor: t.border }]} />
        <Text style={[s.note, { color: t.textSecondary }]}>
          Replies after this message are removed.{images ? ` Its ${images === 1 ? 'image is' : `${images} images are`} sent again.` : ''}
        </Text>
        {!!error && <Text accessibilityRole="alert" selectable style={[s.note, { color: t.error }]}>{error}</Text>}
        <View style={s.actions}>
          <Pressable accessibilityRole="button" disabled={sending} onPress={onClose}
            style={({ pressed }) => [s.button, { borderColor: t.borderStrong, opacity: sending ? 0.5 : 1 }, pressed && { backgroundColor: t.pressed }]}>
            <Text style={[s.label, { color: t.text }]}>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready, busy: sending }} disabled={!ready} onPress={() => void submit()}
            style={({ pressed }) => [s.button, { backgroundColor: t.accent, borderColor: t.accent, opacity: ready ? pressed ? 0.8 : 1 : 0.5 }]}>
            {sending && <ActivityIndicator size="small" color={t.onAccent} />}
            <Text style={[s.label, { color: t.onAccent }]}>{sending ? 'Sending…' : 'Send'}</Text>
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
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  button: { minHeight: 44, minWidth: 88, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 15, fontWeight: '600' },
});
