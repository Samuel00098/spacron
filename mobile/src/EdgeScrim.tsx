import { StyleSheet, View } from 'react-native';

// Smooth multi-stop fade so scrolling cards soften behind floating top/bottom overlays
// without requiring a native gradient module.
const STOPS = [0.94, 0.86, 0.74, 0.6, 0.45, 0.31, 0.19, 0.1, 0.04, 0];

export default function EdgeScrim({ edge, height, dark }: {
  edge: 'top' | 'bottom';
  height: number;
  dark: boolean;
}) {
  const rgb = dark ? '0,0,0' : '242,242,247';
  const stops = edge === 'top' ? STOPS : [...STOPS].reverse();
  return (
    <View
      pointerEvents="none"
      style={[
        s.scrim,
        edge === 'top' ? s.top : s.bottom,
        { height },
      ]}
    >
      {stops.map((alpha, index) => (
        <View key={index} style={{ flex: 1, backgroundColor: `rgba(${rgb},${alpha})` }} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  scrim: { position: 'absolute', left: 0, right: 0, zIndex: 18 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
