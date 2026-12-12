import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Theme } from './theme';
import { AgentMark } from './BrandIcons';

export type UsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  windowMinutes?: number | null;
};
export type UsageProvider = {
  provider: string;
  brand?: string;
  name: string;
  status: string;
  plan?: string | null;
  windows: UsageWindow[];
};
type Display = 'left' | 'used';
const clamp = (value: number) => Math.max(0, Math.min(100, value));

function resetLabel(reset: number, now: number) {
  const mins = Math.ceil((reset - now) / 60000);
  if (mins <= 0) return 'Resets soon';
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `Resets in ${hours}h ${mins % 60}m` : `Resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatProviderStatus(status?: string): string {
  if (!status || status === 'ok') return 'No limits reported';
  const known: Record<string, string> = {
    notconnected: 'Not connected',
    notinstalled: 'Not installed',
    unauthenticated: 'Sign in on desktop',
    authexpired: 'Session expired',
    ratelimited: 'Rate limited',
    unsupported: 'Limits unavailable',
    unavailable: 'Unavailable',
    error: 'Could not refresh',
  };
  const compact = status.replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (known[compact]) return known[compact];
  const spaced = status
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : 'Unavailable';
}

function severity(t: Theme, used: number) {
  if (used >= 95) return t.error;
  if (used >= 75) return t.warning;
  return t.success;
}

function Meter({ window, display, now, t, compact = false }: {
  window: UsageWindow;
  display: Display;
  now: number;
  t: Theme;
  compact?: boolean;
}) {
  const used = clamp(window.usedPercent);
  const value = display === 'left' ? 100 - used : used;
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  const remaining = Number.isFinite(reset) && window.windowMinutes && window.windowMinutes > 0
    ? clamp((reset - now) / (window.windowMinutes * 60000) * 100) : null;
  const pace = remaining === null ? null : display === 'left' ? remaining : 100 - remaining;
  const accentColor = severity(t, used);
  const barColor = used >= 75 ? accentColor : (t.isDark ? '#D4D4DC' : '#27272E');
  return (
    <View style={s.meter}>
      <View style={s.meterTop}>
        <Text numberOfLines={1} style={[s.windowLabel, { color: t.text }]}>{window.label}</Text>
        <View style={s.meterRight}>
          {Number.isFinite(reset) && !compact && (
            <Text numberOfLines={1} style={[s.resetInline, { color: t.textMuted }]}>{resetLabel(reset, now)}</Text>
          )}
          <Text style={[s.value, { color: used >= 75 ? accentColor : t.text }]}>
            {Math.round(value)}% <Text style={[s.valueUnit, { color: t.textSecondary }]}>{display}</Text>
          </Text>
        </View>
      </View>
      <View
        style={[s.track, { backgroundColor: t.raised }]}
        accessibilityRole="progressbar"
        accessibilityLabel={`${window.label} usage ${display}`}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(value) }}
      >
        <View style={[s.fill, { width: `${Math.max(value > 0 ? 2 : 0, value)}%`, backgroundColor: barColor }]} />
        {pace !== null && (
          <View
            style={[
              s.pace,
              {
                left: `${Math.max(1, Math.min(98, pace))}%`,
                backgroundColor: t.text,
                borderColor: t.card,
              },
            ]}
          />
        )}
      </View>
      {Number.isFinite(reset) && compact && (
        <View style={s.resetRow}>
          <Ionicons name="time-outline" size={12} color={t.textMuted} />
          <Text style={[s.resetText, { color: t.textMuted }]}>{resetLabel(reset, now)}</Text>
        </View>
      )}
    </View>
  );
}

export default function UsageCards({ providers, t, containerWidth }: { providers: UsageProvider[]; t: Theme; containerWidth?: number }) {
  const { width, fontScale } = useWindowDimensions();
  const effectiveWidth = containerWidth ?? width;
  const twoCol = effectiveWidth >= 700 && fontScale <= 1.25;
  const compact = effectiveWidth < 370;
  const [display, setDisplay] = useState<Display>('left');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const cardStyle = [s.card, { backgroundColor: t.card, borderColor: t.border }];
  const withWindows = providers
    .map((provider) => ({
      provider,
      windows: provider.windows.filter((w) => Number.isFinite(w.usedPercent)),
    }));
  const activeProviders = withWindows.filter((entry) => entry.windows.length > 0);
  const inactiveProviders = withWindows.filter((entry) => entry.windows.length === 0);

  const busiest = activeProviders.flatMap(({ provider, windows }) => {
    const top = windows.reduce<UsageWindow | null>((highest, current) =>
      !highest || current.usedPercent > highest.usedPercent ? current : highest, null);
    return top ? [{ provider, window: top, used: clamp(top.usedPercent) }] : [];
  }).sort((a, b) => b.used - a.used);

  const toggleControl = (
    <View style={[s.toggle, { backgroundColor: t.raised, borderColor: t.border }]}>
      {(['left', 'used'] as const).map((option) => {
        const active = option === display;
        return (
          <Pressable
            key={option}
            onPress={() => setDisplay(option)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option === 'left' ? 'Show remaining allowance' : 'Show used allowance'}
            style={({ pressed }) => [
              s.option,
              active && { backgroundColor: t.card, borderColor: t.borderStrong, borderWidth: StyleSheet.hairlineWidth },
              pressed && { opacity: 0.72 },
            ]}
          >
            <Text style={[s.optionText, { color: active ? t.text : t.textSecondary }]}>
              {option === 'left' ? 'Remaining' : 'Used'}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <View style={s.stack}>
      <View style={s.topBar}>
        <Text style={[s.kicker, { color: t.textSecondary }]}>ALLOWANCE VIEW</Text>
        {toggleControl}
      </View>

      {busiest.length > 0 && (
        <View style={cardStyle}>
          <View style={s.sectionHead}>
            <Text style={[s.cardTitle, { color: t.text }]}>Summary</Text>
            <Text style={[s.cardSub, { color: t.textMuted }]}>Tightest active window per agent</Text>
          </View>
          <View style={s.summaryList}>
            {busiest.map(({ provider, window }, idx) => (
              <View key={provider.provider} style={[s.summaryRow, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, paddingTop: 12 }]}>
                <View style={[s.miniIcon, { backgroundColor: t.raised }]}>
                  <AgentMark brand={provider.brand ?? provider.provider} name={provider.name} size={15} color={t.text} fallback />
                </View>
                <View style={s.summaryBody}>
                  <Meter
                    window={{ ...window, label: `${provider.name} · ${window.label}` }}
                    display={display}
                    now={now}
                    t={t}
                    compact={compact}
                  />
                </View>
              </View>
            ))}
          </View>
        </View>
      )}

      {activeProviders.length > 0 && (
        <>
          <Text style={[s.kicker, s.sectionGap, { color: t.textSecondary }]}>AGENTS</Text>
          <View style={twoCol ? s.grid : s.stack}>
            {activeProviders.map(({ provider, windows }) => (
              <View key={provider.provider} style={[...cardStyle, twoCol && s.gridCard]}>
                <View style={s.titleRow}>
                  <View style={[s.icon, { backgroundColor: t.raised }]}>
                    <AgentMark brand={provider.brand ?? provider.provider} name={provider.name} size={20} color={t.text} fallback />
                  </View>
                  <View style={s.titleCopy}>
                    <Text numberOfLines={1} style={[s.cardTitle, { color: t.text }]}>{provider.name}</Text>
                    {provider.plan ? (
                      <Text numberOfLines={1} style={[s.planLabel, { color: t.textSecondary }]}>{provider.plan}</Text>
                    ) : null}
                  </View>
                </View>
                <View style={s.metersStack}>
                  {windows.map((window, index) => (
                    <Meter key={`${window.label}-${index}`} window={window} display={display} now={now} t={t} compact={compact} />
                  ))}
                </View>
              </View>
            ))}
          </View>
        </>
      )}

      {inactiveProviders.length > 0 && (
        <>
          <Text style={[s.kicker, s.sectionGap, { color: t.textSecondary }]}>UNAVAILABLE</Text>
          <View style={[s.groupedCard, { backgroundColor: t.card, borderColor: t.border }]}>
            {inactiveProviders.map(({ provider }, idx) => (
              <View
                key={provider.provider}
                style={[s.inactiveRow, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }]}
              >
                <View style={[s.icon, s.iconSmall, { backgroundColor: t.raised }]}>
                  <AgentMark brand={provider.brand ?? provider.provider} name={provider.name} size={17} color={t.textSecondary} fallback />
                </View>
                <View style={s.titleCopy}>
                  <Text numberOfLines={1} style={[s.inactiveName, { color: t.text }]}>{provider.name}</Text>
                  {provider.plan ? (
                    <Text numberOfLines={1} style={[s.planLabel, { color: t.textMuted }]}>{provider.plan}</Text>
                  ) : null}
                </View>
                <View style={[s.statusPill, { backgroundColor: t.raised }]}>
                  <Text numberOfLines={1} style={[s.statusText, { color: t.textSecondary }]}>
                    {formatProviderStatus(provider.status)}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  stack: { gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  gridCard: { flexGrow: 1, flexBasis: '47%', minWidth: 300 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 2 },
  kicker: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  sectionGap: { marginTop: 8, paddingHorizontal: 2 },
  card: { padding: 16, borderWidth: 1, borderRadius: 18, gap: 14 },
  groupedCard: { borderWidth: 1, borderRadius: 18, overflow: 'hidden' },
  sectionHead: { gap: 2 },
  cardTitle: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2 },
  cardSub: { fontSize: 12, lineHeight: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  titleCopy: { flex: 1, minWidth: 0, gap: 2 },
  planLabel: { fontSize: 12, textTransform: 'capitalize' },
  icon: { width: 38, height: 38, borderRadius: 11, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  iconSmall: { width: 32, height: 32, borderRadius: 9 },
  miniIcon: { width: 28, height: 28, borderRadius: 8, justifyContent: 'center', alignItems: 'center', marginTop: 2, flexShrink: 0 },
  summaryList: { gap: 12 },
  summaryRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  summaryBody: { flex: 1, minWidth: 0 },
  metersStack: { gap: 14 },
  meter: { gap: 7 },
  meterTop: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  meterRight: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexShrink: 0 },
  windowLabel: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: '500' },
  resetInline: { fontSize: 12, fontVariant: ['tabular-nums'] },
  value: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  valueUnit: { fontSize: 12, fontWeight: '500' },
  track: { height: 8, borderRadius: 999, overflow: 'hidden', position: 'relative' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 999 },
  pace: { position: 'absolute', top: 0, bottom: 0, width: 2.5, borderRadius: 2, borderWidth: 0.5 },
  resetRow: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  resetText: { fontSize: 11, fontVariant: ['tabular-nums'] },
  toggle: { flexDirection: 'row', padding: 3, borderWidth: 1, borderRadius: 12 },
  option: { paddingHorizontal: 11, minHeight: 30, justifyContent: 'center', borderRadius: 9 },
  optionText: { fontSize: 12, fontWeight: '600' },
  inactiveRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  inactiveName: { fontSize: 15, fontWeight: '500' },
  statusPill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, flexShrink: 0, maxWidth: '45%' },
  statusText: { fontSize: 11, fontWeight: '600' },
});
