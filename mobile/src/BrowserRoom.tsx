import { useEffect, useRef, useState } from 'react';
import { AppState, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { GatewayClient } from './client';
import type { Theme } from './theme';

type Tab = { id: string; title: string; host: string };
type Frame = { tabs: Tab[]; id: string | null; width: number; height: number; hash: string; jpeg?: string; controlling: boolean };
type Icon = React.ComponentProps<typeof Ionicons>['name'];
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

export default function BrowserRoom({ client, theme: t, close }: {
  client: GatewayClient; theme: Theme; close: () => void;
}) {
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [selected, select] = useState<string | null>(null);
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState('');
  const [inputError, setInputError] = useState('');
  const [control, setControl] = useState(false);
  const [text, setText] = useState('');
  const [full, setFull] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const touch = useRef({ x: 0, y: 0, left: 0, top: 0, id: '' });
  const id = frame?.id;
  const tab = frame?.tabs.find(item => item.id === id);
  const release = () => client.call('browser.control', { id: null }, 3000).catch(() => {});

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setActive(state === 'active'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!active) {
      setFrame(undefined);
      setControl(false);
      setText('');
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let previous: Frame | undefined;
    async function refresh() {
      let delay = 350;
      try {
        const next = await client.call<Frame>('browser.frame', { id: selected, hash: previous?.hash }, 6000);
        if (stopped) return;
        if (!next.id && selected) { select(null); return; }
        if (!next.jpeg && next.hash === previous?.hash) {
          next.jpeg = previous?.jpeg;
          if (!next.controlling) delay = 650;
        }
        if (!next.id) delay = 1500;
        if (!next.controlling) {
          setControl(false);
          if (previous?.controlling) setText('');
        }
        if (next.id !== previous?.id) {
          setText('');
          setInputError('');
          setPan({ x: 0, y: 0 });
        }
        previous = next;
        setFrame(next);
        setError('');
      } catch (e) {
        if (stopped) return;
        const message = String(e);
        if (message.includes('too soon')) {
          timer = setTimeout(refresh, 200);
          return;
        }
        setError(message.includes('Unknown method') ? 'Update Spacron on your desktop to use browser mirroring.' : 'Waiting for the desktop browser…');
        setControl(false);
        void release();
        delay = 1500;
      }
      if (!stopped) timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
      void release();
    };
  }, [active, client, selected]);

  async function command(method: string, params: object) {
    setInputError('');
    try {
      await client.call(method, params, 4000);
      return true;
    } catch (e) {
      setInputError(e instanceof Error ? e.message : 'Browser input failed.');
      return false;
    }
  }
  const input = (action: string, data = {}) => command('browser.input', { id, action, ...data });
  const button = (icon: Icon, label: string, press: () => void, highlighted = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press}
      style={({ pressed }) => [s.button, { backgroundColor: highlighted ? t.accent : pressed ? t.pressed : t.raised }]}>
      <Ionicons name={icon} size={20} color={highlighted ? t.onAccent : t.text} />
    </Pressable>
  );
  const scale = frame?.width ? Math.min(size.w / frame.width, size.h / frame.height) * (zoom ? 2 : 1) : 0;
  const w = (frame?.width || 0) * scale, h = (frame?.height || 0) * scale;
  const dx = Math.max(0, (w - size.w) / 2), dy = Math.max(0, (h - size.h) / 2);
  const image = frame?.jpeg;
  const ready = active && !!image && !!id && !error;
  return <Modal visible animationType="slide" onRequestClose={close}
    supportedOrientations={['portrait', 'landscape-left', 'landscape-right']}>
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {!full && <>
          <View style={s.bar}>
            {button('chevron-back', 'Return to chats', close)}
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: t.text }]} numberOfLines={1}>{tab?.title || 'Desktop browser'}</Text>
              <Text style={{ color: ready ? t.success : t.textSecondary, fontSize: 12 }} numberOfLines={1}>
                {ready ? (control ? 'Controlling' : 'Live view') : 'Desktop'}{tab?.host ? '  ·  ' + tab.host : ''}
              </Text>
            </View>
            {button(zoom ? 'remove' : 'add', zoom ? 'Fit to screen' : 'Zoom in', () => {
              setZoom(!zoom); setPan({ x: 0, y: 0 });
            })}
            {button('expand-outline', 'Full screen', () => setFull(true))}
          </View>
          {!!frame?.tabs.length && <View style={{ height: 48 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>
              {[{ id: '', title: 'Follow desktop' }, ...frame.tabs].map(item => {
                const chosen = item.id === (selected ?? '');
                return <Pressable key={item.id} accessibilityRole="tab" accessibilityState={{ selected: chosen }}
                  style={[s.tab, { backgroundColor: chosen ? t.accent : t.raised }]}
                  onPress={() => { if (!chosen) { setControl(false); setFrame(undefined); select(item.id || null); } }}>
                  <Text numberOfLines={1} style={{ color: chosen ? t.onAccent : t.text }}>{item.title}</Text>
                </Pressable>;
              })}
            </ScrollView>
          </View>}
        </>}
        <View style={s.stage} onLayout={({ nativeEvent: { layout } }) => setSize({ w: layout.width, h: layout.height })}>
          {ready && w > 0 ? <View style={{ width: w, height: h, position: 'absolute',
            left: (size.w - w) / 2 + clamp(pan.x, dx), top: (size.h - h) / 2 + clamp(pan.y, dy) }}
            onStartShouldSetResponder={() => true}
            onResponderGrant={({ nativeEvent: e }) => {
              touch.current = { x: e.locationX, y: e.locationY, left: e.pageX, top: e.pageY, id };
            }}
            onResponderRelease={({ nativeEvent: e }) => {
              const start = touch.current;
              if (start.id !== id) return;
              const moveX = e.pageX - start.left, moveY = e.pageY - start.top;
              if (!control) {
                if (zoom) setPan({ x: clamp(pan.x + moveX, dx), y: clamp(pan.y + moveY, dy) });
                return;
              }
              const point = { x: start.x / w, y: start.y / h };
              if (Math.hypot(moveX, moveY) < 8) void input('tap', point);
              else if (Math.abs(moveY) >= 8) void input('scroll', { ...point, dy: clamp(moveY / h, 1) });
            }}>
            <Image style={StyleSheet.absoluteFill} fadeDuration={0} resizeMode="stretch"
              source={{ uri: 'data:image/jpeg;base64,' + image }} />
          </View> : <Text style={s.empty}>{error || (frame && !id ? 'Open a tab in the Spacron desktop browser to see it here.' : 'Connecting to the desktop browser…')}</Text>}
          {full && <View style={s.exit}>{button('contract-outline', 'Exit full screen', () => setFull(false))}</View>}
        </View>
        {!full && ready && <>
          {!!inputError && <Text accessibilityRole="alert" style={{ color: t.error, padding: 8 }}>{inputError}</Text>}
          {control && <View style={s.bar}>
            <TextInput style={[s.field, { backgroundColor: t.card, color: t.text }]} placeholderTextColor={t.textSecondary}
              placeholder="Type into selected field" autoCapitalize="none" autoCorrect={false} maxLength={2000}
              value={text} onChangeText={setText} />
            {button('arrow-up', 'Insert text', async () => {
              if (text && await input('text', { text })) setText(current => current === text ? '' : current);
            })}
            {button('backspace-outline', 'Backspace', () => void input('backspace'))}
            {button('return-down-back', 'Enter', () => void input('enter'))}
          </View>}
          <View style={s.bar}>
            <Text style={{ color: t.textSecondary, flex: 1, fontSize: 13 }}>{control ? 'Tap to click. Swipe to scroll.' : zoom ? 'Drag to move the view.' : 'View only'}</Text>
            <Pressable accessibilityRole="button" style={[s.control, { backgroundColor: control ? t.raised : t.accent }]}
              onPress={async () => {
                if (control) { setControl(false); setText(''); void release(); }
                else if (await command('browser.control', { id })) setControl(true);
              }}>
              <Text style={{ fontWeight: '600', color: control ? t.text : t.onAccent }}>{control ? 'Release control' : 'Take control'}</Text>
            </Pressable>
          </View>
        </>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const s = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '600' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  button: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  tabs: { gap: 6, paddingHorizontal: 12, alignItems: 'center' },
  tab: { paddingHorizontal: 14, paddingVertical: 9, maxWidth: 200, borderRadius: 18 },
  stage: { flex: 1, backgroundColor: '#08090b', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  empty: { color: '#ccc', textAlign: 'center', padding: 32 },
  exit: { position: 'absolute', right: 10, top: 10 },
  field: { flex: 1, paddingHorizontal: 12, borderRadius: 14, height: 42 },
  control: { borderRadius: 22, paddingHorizontal: 18, paddingVertical: 12 },
});
