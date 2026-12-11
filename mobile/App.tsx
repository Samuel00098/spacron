import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, FlatList, SafeAreaView, StyleSheet, Switch, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { GatewayClient } from './src/client';
import { parsePairing, type PairingPayload } from './src/pairing';
import { clearPairing, loadPairing, savePairing } from './src/storage';
import { getPushToken } from './src/push';

type Tab = 'agents' | 'tasks' | 'usage' | 'alerts';
type Row = { id: string; title: string; sub?: string };
const KINDS = ['finished', 'needs_input', 'failed'] as const;

function Scan({ onPair }: { onPair: (p: PairingPayload) => void }) {
  const [perm, ask] = useCameraPermissions();
  const done = useRef(false);
  if (!perm?.granted) return <View style={s.center}><Text style={s.text}>Camera access is needed to scan the pairing code.</Text><Button title="Allow camera" onPress={ask} /></View>;
  return (
    <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
      onBarcodeScanned={({ data }) => {
        const p = parsePairing(data);
        if (p && !done.current) { done.current = true; onPair(p); }
      }} />
  );
}

function Main({ pairing, onUnpair }: { pairing: PairingPayload; onUnpair: () => void }) {
  const [state, setState] = useState('connecting');
  const [tab, setTab] = useState<Tab>('agents');
  const [rows, setRows] = useState<Row[]>([]);
  const [alerts, setAlerts] = useState<any>(null);
  const client = useRef<GatewayClient | null>(null);

  const load = useCallback(async (t: Tab) => {
    const c = client.current;
    if (!c) return;
    try {
      if (t === 'agents') {
        const r = await c.call('agents.status');
        setRows((r.agents ?? []).map((a: any, i: number) => ({ id: String(a.sessionId ?? i), title: a.name ?? 'Agent', sub: a.phase ?? a.state })));
      } else if (t === 'tasks') {
        const r = await c.call('tasks.list');
        setRows((r.tasks ?? []).map((x: any) => ({ id: x.id, title: x.title, sub: x.status })));
      } else if (t === 'usage') {
        const r = await c.call('usage.limits');
        setRows((r.providers ?? []).map((p: any, i: number) => ({ id: String(i), title: p.name, sub: (p.windows ?? []).map((w: any) => `${w.label} ${Math.round(w.usedPercent)}%`).join(' · ') })));
      } else {
        setAlerts((await c.call('settings.get')).alerts);
      }
    } catch { /* offline: keep what is shown */ }
  }, []);

  useEffect(() => {
    const c = new GatewayClient(pairing);
    client.current = c;
    c.onState = (st) => {
      setState(st);
      if (st === 'online') void getPushToken().then((token) => token && c.call('push.register', { token }).catch(() => {}));
    };
    const off = c.on((ev) => { if (ev === 'agents.status') void load('agents'); });
    c.start();
    return () => { off(); c.stop(); };
  }, [pairing, load]);

  useEffect(() => { if (state === 'online') void load(tab); }, [state, tab, load]);

  const setKind = (k: string, v: boolean) =>
    client.current?.call('settings.set', { alerts: { [k]: v } }).then((r) => setAlerts(r.alerts)).catch(() => {});

  return (
    <SafeAreaView style={s.root}>
      <Text style={s.text}>{pairing.name} — {state}</Text>
      <View style={s.tabs}>{(['agents', 'tasks', 'usage', 'alerts'] as Tab[]).map((t) => <Button key={t} title={t} color={t === tab ? '#7c9cff' : '#555'} onPress={() => setTab(t)} />)}</View>
      {tab === 'alerts' ? (
        <View style={s.pad}>{KINDS.map((k) => (
          <View key={k} style={s.line}><Text style={s.text}>{k.replace('_', ' ')}</Text><Switch value={!!alerts?.[k]} onValueChange={(v) => setKind(k, v)} /></View>
        ))}</View>
      ) : (
        <FlatList data={rows} keyExtractor={(r) => r.id} refreshing={false} onRefresh={() => load(tab)}
          renderItem={({ item }) => <View style={s.pad}><Text style={s.text}>{item.title}</Text>{item.sub ? <Text style={s.sub}>{item.sub}</Text> : null}</View>} />
      )}
      <Button title="Unpair this phone" color="#c55" onPress={onUnpair} />
    </SafeAreaView>
  );
}

export default function App() {
  const [pairing, setPairing] = useState<PairingPayload | null | undefined>(undefined);
  useEffect(() => { void loadPairing().then(setPairing); }, []);
  if (pairing === undefined) return <View style={s.root} />;
  return (
    <>
      <StatusBar style="light" />
      {pairing
        ? <Main pairing={pairing} onUnpair={() => { void clearPairing().then(() => setPairing(null)); }} />
        : <SafeAreaView style={s.root}><Scan onPair={(p) => { void savePairing(p).then(() => setPairing(p)); }} /></SafeAreaView>}
    </>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b0d12' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  text: { color: '#e8eaf0', fontSize: 16, padding: 8 },
  sub: { color: '#8b90a0', fontSize: 13, paddingHorizontal: 8 },
  tabs: { flexDirection: 'row', justifyContent: 'space-around' },
  pad: { padding: 12 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
