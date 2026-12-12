import React, { useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

export function ImageLightbox({ uri, label, onClose }: {
  uri?: string | null;
  label?: string;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const { width, height } = useWindowDimensions();

  useEffect(() => {
    setZoom(1);
  }, [uri]);

  if (!uri) return null;

  const frameWidth = width;
  const frameHeight = Math.max(240, height - 120);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={s.backdrop}>
        <SafeAreaView style={s.safe} edges={['top', 'bottom', 'left', 'right']}>
          <View style={s.topBar}>
            <Text style={s.label} numberOfLines={1} ellipsizeMode="middle">{label || 'Image'}</Text>
            <View style={s.actions}>
              <Pressable accessibilityRole="button" accessibilityLabel={zoom === 1 ? 'Zoom in' : 'Fit to screen'} hitSlop={8}
                onPress={() => setZoom((z) => (z === 1 ? 2 : 1))}
                style={({ pressed }) => [s.btn, pressed && s.btnPressed]}>
                <Ionicons name={zoom === 1 ? 'expand-outline' : 'contract-outline'} size={19} color="#F5F5F7" />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Close image" hitSlop={8} onPress={onClose}
                style={({ pressed }) => [s.btn, pressed && s.btnPressed]}>
                <Ionicons name="close" size={22} color="#F5F5F7" />
              </Pressable>
            </View>
          </View>
          <View style={s.stage}>
            {zoom === 1 ? (
              <Pressable style={s.fitWrap} onPress={onClose} accessibilityLabel="Dismiss image preview">
                <Pressable onPress={() => setZoom(2)} accessibilityRole="button" accessibilityLabel="Zoom image"
                  style={[s.fitImageBox, { width: frameWidth, height: frameHeight }]}>
                  <Image source={{ uri }} resizeMode="contain" style={s.full} />
                </Pressable>
              </Pressable>
            ) : (
              <ScrollView style={s.fill} contentContainerStyle={{ width: frameWidth * zoom, height: frameHeight * zoom }}
                maximumZoomScale={4} minimumZoomScale={1} bouncesZoom centerContent>
                <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ width: frameWidth * zoom, height: frameHeight * zoom }}>
                  <Pressable onPress={() => setZoom(1)} style={{ width: frameWidth * zoom, height: frameHeight * zoom }}>
                    <Image source={{ uri }} resizeMode="contain" style={s.full} />
                  </Pressable>
                </ScrollView>
              </ScrollView>
            )}
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.95)' },
  safe: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  label: { flex: 1, color: '#F5F5F7', fontSize: 15, fontWeight: '600' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  btn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPressed: { backgroundColor: 'rgba(255,255,255,0.26)' },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  fitWrap: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center' },
  fitImageBox: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  fill: { flex: 1, width: '100%' },
  full: { width: '100%', height: '100%' },
});
