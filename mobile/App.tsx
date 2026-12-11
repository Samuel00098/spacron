import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { GatewayClient } from './src/client';
import { parsePairing, type PairingPayload } from './src/pairing';
import { clearPairing, loadPairing, savePairing } from './src/storage';
import { getPushToken } from './src/push';
import { socketFactoryFor } from './src/socket';
import { theme as t } from './src/theme';

type Tab = 'agents' | 'tasks' | 'automations' | 'usage' | 'settings';
type Row = { id: string; title: string; sub?: string; tone?: 'ok' | 'warn' | 'bad' | 'idle' };
const TABS: { key: Tab; label: string }[] = [
  { key: 'agents', label: 'Agents' }, { key: 'tasks', label: 'Tasks' }, { key: 'automations', label: 'Auto' },
  { key: 'usage', label: 'Usage' }, { key: 'settings', label: 'Settings' },
];
const KINDS = [
  { key: 'finished', title: 'Finished', detail: 'An agent completed its turn.' },
  { key: 'needs_input', title: 'Needs input', detail: 'An agent is waiting on you.' },
  { key: 'failed', title: 'Failed', detail: 'An agent could not complete.' },
] as const;

function tone(status?: string): Row['tone'] {
  const v = (status ?? '').toLowerCase();
  if (/(success|done|complete)/.test(v)) return 'ok';
  if (/(run|work|active|progress)/.test(v)) return 'ok';
  if (/(input|wait|block)/.test(v)) return 'warn';
  if (/(fail|error)/.test(v)) return 'bad';
  return 'idle';
}
const toneColor = { ok: t.success, warn: t.warning, bad: t.error, idle: t.textMuted };

function Button({ title, onPress, kind = 'primary' }: { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger' }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.btn, kind === 'primary' && s.btnPrimary, kind !== 'primary' && s.btnGhost, pressed && { opacity: 0.7 }]}>
      <Text style={[s.btnText, kind === 'primary' && { color: t.onAccent }, kind === 'danger' && { color: t.error }]}>{title}</Text>
    </Pressable>
  );
}

function Scan({ onPair, onCancel }: { onPair: (p: PairingPayload) => Promise<void>; onCancel: () => void }) {
  const [perm, ask] = useCameraPermissions();
  const [error, setError] = useState('');
  const done = useRef(false);
  return (
    <SafeAreaView style={s.root}>
      <View style={s.pad}>
        <Text style={s.h1}>Connect to Spacron</Text>
        <Text style={s.muted}>On your computer open Settings → Phone, turn on "Allow phones to connect", then choose "Show pairing code" and scan it here.</Text>
      </View>
      <View style={s.scanFrame}>
        {perm?.granted ? (
          <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              const p = parsePairing(data);
              if (done.current) return;
              if (!p) return setError('That is not a Spacron pairing code.');
              done.current = true;
              setError('');
              void onPair(p).catch(() => {
                done.current = false;
                setError('Could not save the connection. Try scanning again.');
              });
            }} />
        ) : (
          <View style={s.center}>
            <Text style={[s.muted, { textAlign: 'center', marginBottom: 16 }]}>Camera access is needed to scan the pairing code.</Text>
            <Button title="Allow camera" onPress={ask} />
          </View>
        )}
      </View>
      {error ? <Text style={[s.muted, { color: t.error, textAlign: 'center', padding: 12 }]}>{error}</Text> : null}
      <View style={s.pad}><Button title="Back to Settings" kind="secondary" onPress={onCancel} /></View>
    </SafeAreaView>
  );
}

function Main({ pairing, onUnpair, onConnect }: { pairing: PairingPayload | null | undefined; onUnpair: () => void; onConnect: () => void }) {
  const [state, setState] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [tab, setTab] = useState<Tab>('agents');
  const [rows, setRows] = useState<Row[]>([]);
  const [alerts, setAlerts] = useState<any>(null);
  const client = useRef<GatewayClient | null>(null);

  const load = useCallback(async (which: Tab) => {
    const c = client.current;
    if (!c) return;
    try {
      if (which === 'agents') {
        const r = await c.call('agents.status');
        setRows((r.agents ?? []).map((a: any, i: number) => ({ id: String(a.sessionId ?? i), title: a.name ?? 'Agent', sub: [a.phase ?? a.state, a.task, a.since ? `since ${new Date(a.since).toLocaleTimeString()}` : ''].filter(Boolean).join(' · '), tone: a.running && /idle/.test(String(a.phase)) ? 'idle' : tone(a.phase ?? a.state) })));
      } else if (which === 'tasks') {
        const r = await c.call('tasks.list');
        setRows((r.tasks ?? []).map((x: any) => ({ id: x.id, title: x.title, sub: x.status, tone: tone(x.status) })));
      } else if (which === 'automations') {
        const r = await c.call('automations.runs');
        const when = (n?: number) => (n ? new Date(n).toLocaleString() : '');
        const autos: Row[] = (r.automations ?? []).map((a: any) => ({ id: `a-${a.id}`, title: a.name, sub: `${a.enabled ? 'On' : 'Off'} · ${a.schedule}${a.nextRunAt ? ` · next ${when(a.nextRunAt)}` : ''}`, tone: a.enabled ? 'ok' : 'idle' }));
        const runs: Row[] = (r.runs ?? []).slice(0, 20).map((x: any) => ({ id: `r-${x.id}`, title: x.name, sub: `${x.status} · ${when(x.startedAt)}`, tone: tone(x.status) }));
        setRows([...autos, ...runs]);
      } else if (which === 'usage') {
        const r = await c.call('usage.limits');
        setRows((r.providers ?? []).map((p: any, i: number) => ({ id: String(i), title: p.name, sub: (p.windows ?? []).map((w: any) => `${w.label} ${Math.round(w.usedPercent)}%`).join(' · ') })));
      } else {
        setAlerts((await c.call('settings.get')).alerts);
      }
    } catch { /* offline: keep what is shown */ }
  }, []);

  useEffect(() => {
    setState('connecting');
    setAlerts(null);
    if (!pairing) return;
    const c = new GatewayClient(pairing, socketFactoryFor(pairing));
    client.current = c;
    c.onState = (st) => {
      setState(st);
      if (st === 'online') void getPushToken().then((token) => token && c.call('push.register', { token }).catch(() => {}));
    };
    const off = c.on((ev) => { if (ev === 'agents.status') void load('agents'); });
    c.start();
    return () => {
      client.current = null;
      c.onState = () => {};
      off();
      c.stop();
    };
  }, [pairing, load]);

  useEffect(() => { setRows([]); if (state === 'online' && pairing) void load(tab); }, [pairing, state, tab, load]);

  const setKind = (k: string, v: boolean) =>
    client.current?.call('settings.set', { alerts: { [k]: v } }).then((r) => setAlerts(r.alerts)).catch(() => {});

  const dot = state === 'online' ? t.success : state === 'connecting' ? t.warning : t.error;
  const empty = state === 'online' ? `No ${tab} right now.` : state === 'connecting' ? 'Connecting to your computer…' : 'Your computer is not reachable. Make sure Spacron is open and on the same network.';

  return (
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        <View style={{ flex: 1 }}>
          <Text style={s.h1}>{TABS.find((x) => x.key === tab)!.label}</Text>
          <View style={s.statusRow}>
            <View style={[s.dot, { backgroundColor: pairing ? dot : t.textMuted }]} />
            <Text style={s.muted}>{pairing ? `${pairing.name} · ${state}` : pairing === undefined ? 'Loading connection…' : 'No computer connected'}</Text>
          </View>
        </View>
      </View>

      {tab === 'settings' ? (
        <ScrollView contentContainerStyle={s.pad}>
          <Text style={s.section}>Connection</Text>
          {pairing ? <>
            <View style={s.card}>
              <View style={s.line}><Text style={[s.title, { flex: 1 }]}>Computer</Text><Text style={s.muted}>{pairing.name}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Status</Text><Text style={s.muted}>{state}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Address</Text><Text style={s.muted}>{pairing.hosts[0]}:{pairing.port}</Text></View>
              <View style={[s.line, s.lineBorder]}><Text style={[s.title, { flex: 1 }]}>Certificate</Text><Text style={s.muted}>{pairing.fingerprint.slice(0, 11)}…</Text></View>
            </View>
            <Text style={[s.section, { marginTop: 20 }]}>Alerts</Text>
            <View style={s.card}>
              {KINDS.map((k, i) => (
                <View key={k.key} style={[s.line, i > 0 && s.lineBorder]}>
                  <View style={{ flex: 1 }}><Text style={s.title}>{k.title}</Text><Text style={s.muted}>{k.detail}</Text></View>
                  <Switch disabled={state !== 'online' || !alerts} value={!!alerts?.[k.key]} onValueChange={(v) => setKind(k.key, v)}
                    trackColor={{ true: t.success, false: t.raised }} thumbColor="#fff" />
                </View>
              ))}
            </View>
            <View style={{ height: 20 }} />
            <Button title="Unpair this phone" kind="danger" onPress={onUnpair} />
          </> : pairing === null ? (
            <Button title="Connect a computer" onPress={onConnect} />
          ) : <Text style={s.muted}>Loading connection…</Text>}
        </ScrollView>
      ) : (
        <FlatList data={pairing ? rows : []} keyExtractor={(r) => r.id} refreshing={false} onRefresh={pairing ? () => load(tab) : undefined}
          contentContainerStyle={rows.length ? s.pad : { flexGrow: 1 }}
          ListEmptyComponent={<View style={s.center}><Text style={[s.muted, { textAlign: 'center' }]}>
            {pairing ? empty : pairing === undefined ? 'Loading connection…' : 'Connect a computer in Settings to see its activity.'}
          </Text></View>}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          renderItem={({ item }) => (
            <View style={[s.card, s.line]}>
              {item.tone && <View style={[s.dot, { backgroundColor: toneColor[item.tone], marginRight: 12 }]} />}
              <View style={{ flex: 1 }}><Text style={s.title}>{item.title}</Text>{item.sub ? <Text style={s.muted}>{item.sub}</Text> : null}</View>
            </View>
          )} />
      )}

      <View style={s.tabBar}>
        {TABS.map((x) => (
          <Pressable key={x.key} style={[s.tab, x.key === tab && s.tabActive]} onPress={() => setTab(x.key)}>
            <Text style={[s.tabText, x.key === tab && { color: t.text }]}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  const [pairing, setPairing] = useState<PairingPayload | null | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  useEffect(() => { void loadPairing().then(setPairing, () => setPairing(null)); }, []);
  return (
    <>
      <StatusBar style="light" />
      <Main pairing={pairing} onConnect={() => setScanning(true)}
        onUnpair={() => { void clearPairing().then(() => setPairing(null)); }} />
      <Modal visible={scanning} animationType="slide" onRequestClose={() => setScanning(false)}>
        {scanning && <Scan onCancel={() => setScanning(false)} onPair={async (p) => {
          await savePairing(p);
          setPairing(p);
          setScanning(false);
        }} />}
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: t.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  pad: { padding: 16 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  h1: { color: t.text, fontSize: 24, fontWeight: '600', marginBottom: 4 },
  title: { color: t.text, fontSize: 15, fontWeight: '500' },
  section: { color: t.textMuted, fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
  muted: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  card: { backgroundColor: t.card, borderRadius: t.radius.lg, borderWidth: 1, borderColor: t.border },
  line: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
  lineBorder: { borderTopWidth: 1, borderTopColor: t.border },
  btn: { borderRadius: t.radius.md, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center' },
  btnPrimary: { backgroundColor: t.accent },
  btnGhost: { backgroundColor: t.card, borderWidth: 1, borderColor: t.border },
  btnText: { color: t.text, fontSize: 15, fontWeight: '600' },
  scanFrame: { flex: 1, margin: 16, borderRadius: t.radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: t.border, backgroundColor: t.card },
  tabBar: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.bg, padding: 6, gap: 4 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: t.radius.md },
  tabActive: { backgroundColor: t.active },
  tabText: { color: t.textMuted, fontSize: 13, fontWeight: '600' },
});
