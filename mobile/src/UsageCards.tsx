import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Theme } from './theme';
import { AgentMark } from './BrandIcons';

const appIcon = require('../assets/icon.png');

export type UsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  windowMinutes?: number | null;
};
export type UsageProvider = {
  provider: string;
  name: string;
  status: string;
  plan?: string | null;
  windows: UsageWindow[];
};
type Display = 'left' | 'used';
const HATCHES = Array.from({ length: 44 }, (_, i) => i);
const clamp = (value: number) => Math.max(0, Math.min(100, value));

function resetLabel(reset: number, now: number) {
  const mins = Math.ceil((reset - now) / 60000);
  if (mins <= 0) return 'Reset due';
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `Resets in ${hours}h ${mins % 60}m` : `Resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function severity(t: Theme, used: number) {
  if (used >= 95) return t.error;
  if (used >= 75) return t.warning;
  return t.success;
}

function Meter({ window, display, now, t }: { window: UsageWindow; display: Display; now: number; t: Theme }) {
  const used = clamp(window.usedPercent);
  const value = display === 'left' ? 100 - used : used;
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  const remaining = Number.isFinite(reset) && window.windowMinutes && window.windowMinutes > 0
    ? clamp((reset - now) / (window.windowMinutes * 60000) * 100) : null;
  const pace = remaining === null ? null : display === 'left' ? remaining : 100 - remaining;
  const color = severity(t, used);
  return (
    <View style={s.meter}>
      <View style={s.heading}>
        <Text style={[s.windowLabel, { color: t.textSecondary }]}>{window.label}</Text>
        <Text style={[s.value, { color }]}>{Math.round(value)}% {display}</Text>
      </View>
      <View style={[s.track, { backgroundColor: t.active }]} accessibilityRole="progressbar"
        accessibilityLabel={`${window.label} usage ${display}`} accessibilityValue={{ min: 0, max: 100, now: Math.round(value) }}>
        {HATCHES.map((i) => <View key={i} style={[s.hatch, { left: `${i * 100 / (HATCHES.length - 1)}%`, backgroundColor: t.textMuted }]} />)}
        <View style={[s.fill, { width: `${value}%`, backgroundColor: t.card }]} />
        <View style={[s.fill, { width: `${value}%`, backgroundColor: used >= 75 ? color : t.textSecondary, opacity: 0.4 }]} />
        {pace !== null && <View style={[s.pace, { left: `${Math.min(99, pace)}%`, backgroundColor: t.text, borderColor: t.card }]} />}
      </View>
      {Number.isFinite(reset) && (
        <View style={s.reset}>
          <Ionicons name="time-outline" size={14} color={t.textSecondary} />
          <Text style={[s.detail, { color: t.textSecondary }]}>{resetLabel(reset, now)}</Text>
        </View>
      )}
    </View>
  );
}

export default function UsageCards({ providers, t }: { providers: UsageProvider[]; t: Theme }) {
  const [display, setDisplay] = useState<Display>('left');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const card = [s.card, { backgroundColor: t.card, borderColor: t.border }];
  const busiest = providers.flatMap((provider) => {
    const window = provider.windows.reduce<UsageWindow | null>((highest, current) =>
      Number.isFinite(current.usedPercent) && (!highest || current.usedPercent > highest.usedPercent) ? current : highest, null);
    return window ? [{ provider, window, used: clamp(window.usedPercent) }] : [];
  }).sort((a, b) => b.used - a.used);

  return (
    <View style={s.stack}>
      {busiest.length > 0 && (
        <View style={card}>
          <View style={s.titleRow}>
            <View style={[s.icon, { backgroundColor: t.raised }]}>
              <Image source={appIcon} style={s.appIcon} resizeMode="contain" />
            </View>
            <View style={s.titleCopy}>
              <Text style={[s.title, { color: t.text }]}>Usage overview</Text>
              <Text style={[s.detail, { color: t.textSecondary }]}>Most-used window for each provider</Text>
            </View>
          </View>
          {busiest.map(({ provider, window, used }) => (
            <View key={provider.provider} style={s.chartRow} accessible accessibilityLabel={`${provider.name}, ${window.label}, ${Math.round(used)} percent used`}>
              <View style={s.heading}>
                <Text style={[s.windowLabel, { color: t.text }]}>{provider.name} · {window.label}</Text>
                <Text style={[s.value, { color: t.text }]}>{Math.round(used)}%</Text>
              </View>
              <View style={s.segments}>
                {Array.from({ length: 16 }, (_, i) => (
                  <View key={i} style={[s.segment, { backgroundColor: t.active }]}>
                    <View style={[s.segmentFill, { width: `${clamp(used * 16 - i * 100)}%`, backgroundColor: severity(t, used) }]} />
                  </View>
                ))}
              </View>
            </View>
          ))}
        </View>
      )}
      <View style={s.heading}>
        <Text style={[s.title, s.windowLabel, { color: t.text }]}>Provider limits</Text>
        <View style={[s.toggle, { backgroundColor: t.card, borderColor: t.border }]}>
          {(['left', 'used'] as const).map((option) => (
            <Pressable key={option} onPress={() => setDisplay(option)} accessibilityRole="button"
              accessibilityState={{ selected: option === display }} accessibilityLabel={option === 'left' ? 'Show remaining allowance' : 'Show used allowance'}
              style={[s.option, option === display && { backgroundColor: t.active }]}>
              <Text style={[s.value, { color: option === display ? t.text : t.textSecondary }]}>{option === 'left' ? 'Left' : 'Used'}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {providers.map((provider) => {
        const windows = provider.windows.filter((window) => Number.isFinite(window.usedPercent));
        return (
          <View key={provider.provider} style={card}>
            <View style={s.titleRow}>
              <View style={[s.icon, { backgroundColor: t.raised }]}>
                {['codex', 'claude', 'copilot', 'agy'].includes(provider.provider)
                  ? <AgentMark brand={provider.provider} size={19} color={t.text} />
                  : <Ionicons name="hardware-chip-outline" size={18} color={t.textSecondary} />}
              </View>
              <View style={s.windowLabel}>
                <Text style={[s.title, { color: t.text }]}>{provider.name}</Text>
                {provider.plan ? <Text style={[s.detail, { color: t.textSecondary }]}>{provider.plan}</Text> : null}
              </View>
            </View>
            {windows.length ? windows.map((window, index) =>
              <Meter key={`${window.label}-${index}`} window={window} display={display} now={now} t={t} />
            ) : <Text style={[s.detail, { color: t.textSecondary }]}>No usage limits available{provider.status && provider.status !== 'ok' ? ` · ${provider.status.replace(/[_-]/g, ' ')}` : ''}</Text>}
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  stack: { gap: 14 },
  card: { padding: 16, borderWidth: 1, borderRadius: 18, gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  titleCopy: { flex: 1, minWidth: 0, gap: 3 },
  appIcon: { width: 28, height: 28, borderRadius: 7 },
  title: { fontSize: 16, fontWeight: '700' },
  detail: { fontSize: 13, lineHeight: 18 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  windowLabel: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: '600' },
  value: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chartRow: { gap: 7 },
  segments: { flexDirection: 'row', gap: 3 },
  segment: { flex: 1, height: 12, borderRadius: 3, overflow: 'hidden' },
  segmentFill: { height: '100%' },
  toggle: { flexDirection: 'row', padding: 3, borderWidth: 1, borderRadius: 24 },
  option: { paddingHorizontal: 12, minHeight: 36, justifyContent: 'center', borderRadius: 20, overflow: 'hidden' },
  icon: { width: 36, height: 36, borderRadius: 11, justifyContent: 'center', alignItems: 'center' },
  meter: { gap: 7 },
  track: { height: 25, borderRadius: 7, overflow: 'hidden' },
  hatch: { position: 'absolute', top: -7, width: 1, height: 40, opacity: 0.24, transform: [{ rotate: '32deg' }] },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 6 },
  pace: { position: 'absolute', top: 2, bottom: 2, width: 4, borderWidth: 1, borderRadius: 2 },
  reset: { flexDirection: 'row', gap: 5, alignItems: 'center' },
});
