import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useVideoPlayer, VideoView } from 'expo-video';

/** Full screen, playing at once. Import only when the build has ExpoVideo. */
export default function VideoPlayer({ uri, label, onClose }: { uri: string; label: string; onClose: () => void }) {
  const player = useVideoPlayer(uri, made => { made.play(); });
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={s.screen}>
        <View style={s.bar}>
          <Text style={s.label} numberOfLines={1} ellipsizeMode="middle">{label}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close video" hitSlop={10} onPress={onClose} style={s.close}>
            <Ionicons name="close" size={22} color="#F5F5F7" />
          </Pressable>
        </View>
        <VideoView player={player} style={s.video} contentFit="contain" nativeControls />
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 52 },
  label: { flex: 1, color: '#F5F5F7', fontSize: 14, fontWeight: '600' },
  close: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  video: { flex: 1 },
});
