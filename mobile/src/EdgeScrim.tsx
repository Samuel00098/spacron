import { StyleSheet, View } from 'react-native';

// Smooth multi-stop fade matched to dark (#0B0B0D) and light (#F2F2F7) canvases
// so scrolling content softens cleanly behind floating top/bottom overlays.
const STOPS = [0.98, 0.92, 0.82, 0.68, 0.50, 0.34, 0.20, 0.09, 0.03, 0];

export default function EdgeScrim({ edge, height, dark, solid }: {
  edge: 'top' | 'bottom';
  height: number;
  dark: boolean;
  solid?: number;
}) {
  const rgb = dark ? '11,11,13' : '242,242,247';
  const stops = edge === 'top' ? STOPS : [...STOPS].reverse();
  const cap = solid ?? (edge === 'top' ? 16 : 0);
  const clampedCap = Math.max(0, Math.min(cap, height));
  return (
    <View
      pointerEvents="none"
      style={[
        s.scrim,
        edge === 'top' ? s.top : s.bottom,
        { height },
      ]}
    >
      {edge === 'top' && clampedCap > 0 && (
        <View style={{ height: clampedCap, backgroundColor: `rgb(${rgb})` }} />
      )}
      <View style={s.fade}>
        {stops.map((alpha, index) => (
          <View key={index} style={{ flex: 1, backgroundColor: `rgba(${rgb},${alpha})` }} />
        ))}
      </View>
      {edge === 'bottom' && clampedCap > 0 && (
        <View style={{ height: clampedCap, backgroundColor: `rgb(${rgb})` }} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  scrim: { position: 'absolute', left: 0, right: 0, zIndex: 18 },
  fade: { flex: 1 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
