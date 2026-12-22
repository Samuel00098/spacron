import { StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AgentMark } from './BrandIcons';
import type { Theme } from './theme';

export type HandoverAgent = { name: string; brand?: string; model?: string };
export type Handover = { from: HandoverAgent; to: HandoverAgent; sameAgent: boolean; effort?: string; carriesContext: boolean };

/** The desktop's card between two messages where another agent or model took the chat over. */
export default function HandoverCard({ handover, theme: t }: { handover: Handover; theme: Theme }) {
  const { from, to, sameAgent, effort, carriesContext } = handover;
  const side = (agent: HandoverAgent) => (
    <View style={s.agent}>
      <AgentMark brand={agent.brand} name={agent.name} size={15} color={t.text} fallback />
      <Text numberOfLines={1} style={[s.name, { color: t.text }]}>{sameAgent ? agent.model || 'Default' : agent.name}</Text>
    </View>
  );
  const detail = [
    !sameAgent && to.model,
    effort && effort !== 'default' && `${effort} effort`,
    carriesContext && `Context handed over to ${sameAgent ? to.model || 'the default model' : to.name}`,
  ].filter(Boolean).join(' · ');
  return (
    <View style={s.row}>
      <View style={[s.line, { backgroundColor: t.border }]} />
      <View accessible style={[s.card, { backgroundColor: t.card, borderColor: t.border }]}
        accessibilityLabel={`Switched from ${sameAgent ? from.model || 'the default model' : from.name} to ${sameAgent ? to.model || 'the default model' : to.name}. ${detail}`}>
        <View style={s.agents}>
          {side(from)}
          <Ionicons name="arrow-forward" size={13} color={t.textMuted} />
          {side(to)}
        </View>
        {!!detail && <Text style={[s.detail, { color: t.textSecondary }]}>{detail}</Text>}
      </View>
      <View style={[s.line, { backgroundColor: t.border }]} />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  line: { flex: 1, minWidth: 8, height: StyleSheet.hairlineWidth },
  card: { flexShrink: 1, maxWidth: '88%', gap: 4, alignItems: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
  agents: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, maxWidth: '100%' },
  agent: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0 },
  name: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  detail: { fontSize: 12, lineHeight: 16, textAlign: 'center' },
});
