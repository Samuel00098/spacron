import { StyleSheet, View } from 'react-native';

// Smooth multi-stop fade matched to dark (#0B0B0D) and light (#F2F2F7) canvases
// so scrolling content softens cleanly behind floating top/bottom overlays.
const STOPS = [0.96, 0.88, 0.76, 0.62, 0.46, 0.31, 0.18, 0.09, 0.03, 0];

export default function EdgeScrim({ edge, height, dark }: {
  edge: 'top' | 'bottom';
  height: number;
  dark: boolean;
}) {
  const rgb = dark ? '11,11,13' : '242,242,247';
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
