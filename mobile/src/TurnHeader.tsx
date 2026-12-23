import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Theme } from './theme';
import { workedLabel, type TurnInfo } from './turnRows';

/** "Working for 6s" while a turn runs; then "Worked for 2m 27s", which opens its steps. */
export default function TurnHeader({ turn, open, time, theme: t, onToggle, onGrow, children }: {
  turn: TurnInfo;
  open: boolean;
  time?: string;
  theme: Theme;
  onToggle: () => void;
  /** Height the steps just added (or, when closing, took away). */
  onGrow: (height: number) => void;
  children?: React.ReactNode;
}) {
  const { live, startedAt, endedAt } = turn;
  const mountedAt = useRef(Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const stepsHeight = useRef(0);
  const tapped = useRef(false);

  const label = live ? `Working for ${workedLabel(now - (startedAt ?? mountedAt.current))}`
    : startedAt != null && endedAt != null ? `Worked for ${workedLabel(endedAt - startedAt)}` : 'Worked';
  const foldable = !live && React.Children.count(children) > 0;
  const text = <Text style={{ fontSize: 13, color: t.textSecondary, fontVariant: ['tabular-nums'] }}>{label}</Text>;
  return <View>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, borderBottomWidth: 1, borderBottomColor: t.border }}>
      {foldable ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityHint={open ? 'Hides the steps' : 'Shows the steps'}
          hitSlop={8} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, opacity: pressed ? 0.6 : 1 })}
          onPress={() => {
            if (open) { onGrow(-stepsHeight.current); stepsHeight.current = 0; } else tapped.current = true;
            onToggle();
          }}>
          {text}
          <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={13} color={t.textMuted} />
        </Pressable>
      ) : text}
      {!live && !!time && <Text style={{ marginLeft: 'auto', fontSize: 11.5, color: t.textMuted, fontVariant: ['tabular-nums'] }}>{time}</Text>}
    </View>
    {foldable && open && <View style={{ gap: 8, paddingTop: 8 }} onLayout={({ nativeEvent }) => {
      stepsHeight.current = nativeEvent.layout.height;
      if (!tapped.current) return;
      tapped.current = false;
      onGrow(stepsHeight.current);
    }}>{children}</View>}
  </View>;
}
