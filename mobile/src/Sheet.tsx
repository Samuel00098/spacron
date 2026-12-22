import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Theme } from './theme';

/** A panel from the bottom edge, sized to its content. */
export default function Sheet({ theme: t, onClose, children }: { theme: Theme; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}
      statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} />
        <View style={[s.panel, { backgroundColor: t.card, borderColor: t.borderStrong, marginTop: insets.top + 12, paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={[s.grabber, { backgroundColor: t.borderStrong }]} />
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  panel: { flexShrink: 1, width: '100%', maxWidth: 560, alignSelf: 'center', borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderBottomWidth: 0, paddingTop: 8 },
  grabber: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 6 },
});
