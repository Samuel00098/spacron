import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { GatewayClient } from './client';
import { linkRequestLine, type LinkRequest } from './serverControl';
import Sheet from './Sheet';
import type { Theme } from './theme';

/** What agents on linked machines are waiting to be allowed to do on this server. */
export function useLinkRequests(client: GatewayClient | null, active: boolean) {
  const [requests, setRequests] = useState<LinkRequest[]>([]);
  // Closed without an answer. Shown again when the app is next opened.
  const [later, setLater] = useState<string[]>([]);
  const reload = useRef(() => {});

  useEffect(() => {
    if (!client || !active) return;
    let alive = true;
    const load = () => {
      client.call<{ requests: LinkRequest[] }>('links.requests').then(
        (r) => { if (alive) setRequests(r?.requests ?? []); },
        () => {}, // An older server has no such list; a dropped connection is retried.
      );
    };
    reload.current = load;
    const off = client.on((event) => { if (event === 'links.changed') load(); });
    const foreground = AppState.addEventListener('change', (status) => {
      if (status !== 'active') return;
      setLater([]);
      load();
    });
    load();
    const timer = setInterval(load, 5000);
    return () => {
      alive = false;
      reload.current = () => {};
      off();
      foreground.remove();
      clearInterval(timer);
      setRequests([]);
    };
  }, [client, active]);

  const waiting = requests.filter((r) => !later.includes(r.id));
  return {
    request: waiting[0],
    more: Math.max(0, waiting.length - 1),
    answer: async (id: string, allow: boolean) => {
      await client!.call('links.answer', { id, allow });
      setRequests((old) => old.filter((r) => r.id !== id));
    },
    close: (id: string) => {
      setLater((old) => [...old, id]);
      reload.current();
    },
  };
}

export default function LinkRequestSheet({ theme: t, request, more, answer, onClose }: {
  theme: Theme; request: LinkRequest; more: number;
  answer: (id: string, allow: boolean) => Promise<void>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const reply = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await answer(request.id, allow); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'The server did not respond.'); }
    finally { if (alive.current) setBusy(false); }
  };

  return (
    <Sheet theme={t} onClose={onClose}>
      <View style={s.body}>
        <Text accessibilityRole="header" style={[s.title, { color: t.text }]}>Let {request.sourceName} use this server?</Text>
        <Text style={[s.line, { color: t.textSecondary }]}>{linkRequestLine(request)}</Text>
        <ScrollView style={[s.task, { borderColor: t.border }]} contentContainerStyle={s.taskPad}>
          <Text selectable style={[s.line, { color: t.text }]}>{request.text}</Text>
        </ScrollView>
        <Text style={[s.line, { color: t.textMuted }]}>This allows it once.{more ? ` ${more} more waiting.` : ''}</Text>
        {!!error && <Text accessibilityLiveRegion="polite" style={[s.line, { color: t.error }]}>{error}</Text>}
        <View style={s.buttons}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void reply(false)}
            style={[s.button, { borderColor: t.border, opacity: busy ? 0.5 : 1 }]}>
            <Text style={[s.label, { color: t.text }]}>Don't allow</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void reply(true)}
            style={[s.button, { borderColor: t.accent, backgroundColor: t.accent, opacity: busy ? 0.5 : 1 }]}>
            <Text style={[s.label, { color: t.onAccent }]}>Allow once</Text>
          </Pressable>
        </View>
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { flexShrink: 1, paddingHorizontal: 18, paddingTop: 6, gap: 10 },
  title: { fontSize: 18, fontWeight: '600' },
  line: { fontSize: 14, lineHeight: 20 },
  task: { flexGrow: 0, flexShrink: 1, maxHeight: 220, borderWidth: 1, borderRadius: 10 },
  taskPad: { padding: 12 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 4 },
  button: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 15, fontWeight: '600' },
});
