import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { isSnowSeason } from './snowSeason';
import type { Theme } from './theme';

const FILL_MS = 90_000;
const MELT_MS = 5_000;
const DEPTH = 14;
const snowColor = (t: Theme) => (t.isDark ? '#FFFFFF' : '#8FA0BA');

/** Whether to draw snow now: in season, switched on, and the phone is not set to reduce motion. */
export function useSnow(enabled: boolean): boolean {
  const [still, setStill] = useState(true);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setStill, () => {});
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => change.remove();
  }, []);
  return enabled && !still && isSnowSeason();
}

// Every fall runs on the phone's own animation thread, and flakes share a few of them to spare the battery.
const FALLS = [34_000, 44_000, 58_000];
const FLAKES = Array.from({ length: 18 }, (_, i) => ({
  fall: i % FALLS.length,
  // Each flake gets its own column and its own starting height, mixed up so they neither line up nor bunch.
  left: ((i * 7) % 18 + 0.5) / 18,
  start: ((i * 5) % 18 + 0.5) / 18,
  size: 2 + (i % 3),
  opacity: 0.2 + (i % 4) * 0.07,
  sway: 6 + (i % 5) * 3,
}));

/** Flakes drifting down behind whatever is drawn after it. Never takes touches. */
export function FallingSnow({ theme: t }: { theme: Theme }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const falls = useRef(FALLS.map(() => new Animated.Value(0))).current;
  useEffect(() => {
    const loops = falls.map((value, i) => Animated.loop(
      Animated.timing(value, { toValue: 1, duration: FALLS[i], easing: Easing.linear, useNativeDriver: true, isInteraction: false }),
    ));
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [falls]);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, s.clip]} onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}>
      {size.height > 0 && FLAKES.map((flake, i) => {
        const value = falls[flake.fall];
        const wrap = 1 - flake.start;
        return (
          <Animated.View key={i} style={{
            position: 'absolute', top: -flake.size, left: flake.left * size.width,
            width: flake.size, height: flake.size, borderRadius: flake.size, backgroundColor: snowColor(t), opacity: flake.opacity,
            transform: [
              // Starts part-way down, reaches the bottom at `wrap`, then carries on from the top.
              { translateY: value.interpolate({
                inputRange: [0, wrap, wrap + 0.0001, 1],
                outputRange: [flake.start * size.height, size.height + flake.size, 0, flake.start * size.height],
              }) },
              { translateX: value.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, flake.sway, 0, -flake.sway, 0] }) },
            ],
          }} />
        );
      })}
    </View>
  );
}

// Overlapping mounds: where each sits, how wide it is, how high it ends, and when it starts to grow. All stay inside the strip, so its ends taper.
const MOUNDS = [
  { at: 0.25, wide: 0.5, high: 0.7, from: 0.1 },
  { at: 0.42, wide: 0.6, high: 1, from: 0 },
  { at: 0.62, wide: 0.55, high: 0.75, from: 0.2 },
  { at: 0.76, wide: 0.48, high: 0.9, from: 0.05 },
];

/** Snow settling on whatever sits right below it. It builds up, melts away, then starts again. */
export function SettledSnow({ theme: t, style }: { theme: Theme; style?: StyleProp<ViewStyle> }) {
  const [width, setWidth] = useState(0);
  const depth = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const cycle = Animated.loop(Animated.sequence([
      Animated.timing(depth, { toValue: 1, duration: FILL_MS, easing: Easing.linear, useNativeDriver: true, isInteraction: false }),
      Animated.timing(depth, { toValue: 0, duration: MELT_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true, isInteraction: false }),
    ]));
    cycle.start();
    return () => cycle.stop();
  }, [depth]);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      needsOffscreenAlphaCompositing style={[s.settled, style]} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      {width > 0 && MOUNDS.map((mound, i) => (
        <Animated.View key={i} style={{
          position: 'absolute', top: 0, left: mound.at * width - DEPTH,
          width: DEPTH * 2, height: DEPTH * 2, borderRadius: DEPTH, backgroundColor: snowColor(t),
          transform: [
            { translateY: depth.interpolate({ inputRange: [0, mound.from + 0.0001, 1], outputRange: [DEPTH, DEPTH, DEPTH * (1 - mound.high)] }) },
            { scaleX: (mound.wide * width) / (DEPTH * 2) },
          ],
        }} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  clip: { overflow: 'hidden' },
  settled: { height: DEPTH, overflow: 'hidden', opacity: 0.45 },
});
