import { useEffect, useRef, useState } from 'react';
import { AppState, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { GatewayClient } from './client';
import type { Theme } from './theme';

type Tab = { id: string; title: string; host: string; agent?: string };
type Frame = { tabs: Tab[]; id: string | null; width: number; height: number; hash: string; jpeg?: string; controlling: boolean };
export type BrowserScope = { kind: 'project' | 'bot' | 'chat'; id: string };
type Icon = React.ComponentProps<typeof Ionicons>['name'];
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

// Keep the loaded image mounted until the next JPEG finishes decoding.
function MirrorImage({ jpeg, hash }: { jpeg: string; hash: string }) {
  const [shown, setShown] = useState<{ jpeg: string; hash: string }>();
  const [loading, setLoading] = useState({ jpeg, hash });
  const [failed, setFailed] = useState('');
  useEffect(() => {
    if ((shown === loading || failed === loading.hash) && loading.hash !== hash) {
      setFailed('');
      setLoading(shown?.hash === hash ? shown : { jpeg, hash });
    }
  }, [shown, loading, jpeg, hash, failed]);
  return <>{[shown, loading !== shown ? loading : undefined].map(item => item &&
    <Image key={item.hash} style={StyleSheet.absoluteFill} fadeDuration={0} resizeMode="stretch"
      source={{ uri: 'data:image/jpeg;base64,' + item.jpeg }}
      onError={() => setFailed(item.hash)}
      onLoad={() => setShown(item)} />)}</>;
}

// Remount (via key) when the scope changes: one view shows one browser.
export default function BrowserRoom({ client, theme: t, scope, close }: {
  client: GatewayClient; theme: Theme; scope?: BrowserScope; close: () => void;
}) {
  const { height, width, fontScale } = useWindowDimensions();
  const short = height < 480 && width > height;
  const [tabsOpen, setTabsOpen] = useState(false);
  const [showInput, setShowInput] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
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
  const openIfEmpty = useRef(true);
  const id = frame?.id;
  const tab = frame?.tabs.find(item => item.id === id);
  const release = () => client.call('browser.control', { id: null }, 3000).catch(() => {});

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setActive(state === 'active'));
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboard(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(false));
    return () => { sub.remove(); show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    if (!active) {
      setFrame(undefined);
      setTabsOpen(false);
      setControl(false);
      setText('');
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let previous: Frame | undefined;
    let failures = 0;
    async function refresh() {
      let delay = 350;
      try {
        const next = await client.call<Frame>('browser.frame', { id: selected, hash: previous?.hash, openIfEmpty: openIfEmpty.current, scope }, 6000);
        if (stopped) return;
        openIfEmpty.current = false;
        failures = 0;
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
        if (previous?.jpeg && ++failures <= 2) {
          setControl(false);
          void release();
          timer = setTimeout(refresh, 350);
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
  const typing = keyboard && control && ready && (!short || showInput);
  const compact = short || width < 500;
  const showTabs = !compact || tabsOpen;
  useEffect(() => {
    if (!control) setShowInput(false);
  }, [control]);
  const bar = [s.bar, (short || typing) && { paddingVertical: 2 }, width < 360 && { paddingHorizontal: 6, gap: 4 }];
  return <Modal visible animationType="slide" onRequestClose={close}
    supportedOrientations={['portrait', 'landscape-left', 'landscape-right']}>
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {!full && !typing && <>
          <View style={bar}>
            {button('chevron-back', 'Return to chats', close)}
            <Pressable style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }}
              disabled={!compact || !frame?.tabs.length} accessibilityRole="button" accessibilityLabel="Choose browser tab"
              accessibilityState={{ expanded: showTabs }} onPress={() => { setTabsOpen(!tabsOpen); setShowInput(false); }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text style={[s.title, { color: t.text }]} numberOfLines={1}>{tab?.agent || tab?.title || 'Desktop browser'}</Text>
              {compact && !!frame?.tabs.length && <Ionicons name={tabsOpen ? 'chevron-up' : 'chevron-down'} size={16} color={t.text} />}
              </View>
              <Text style={{ color: ready ? t.success : t.textSecondary, fontSize: 12 }} numberOfLines={1}>
                {ready ? (control ? 'Controlling' : 'Live view') : 'Desktop'}{tab?.host ? '  ·  ' + tab.host : ''}
              </Text>
            </Pressable>
            {button(zoom ? 'remove' : 'add', zoom ? 'Fit to screen' : 'Zoom in', () => {
              setZoom(!zoom); setPan({ x: 0, y: 0 });
            })}
            {button('expand-outline', 'Full screen', () => setFull(true))}
          </View>
          {showTabs && !!frame?.tabs.length && <View style={{ height: Math.max(48, 24 + 20 * fontScale) }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>
              {[{ id: '', title: 'Follow desktop', agent: '' }, ...frame.tabs].map(item => {
                const chosen = item.id === (selected ?? '');
                return <Pressable key={item.id} accessibilityRole="tab" accessibilityState={{ selected: chosen }}
                  style={[s.tab, { backgroundColor: chosen ? t.accent : t.raised }]}
                  onPress={() => { setTabsOpen(false); if (!chosen) { setControl(false); setFrame(undefined); select(item.id || null); } }}>
                  <Text numberOfLines={1} style={{ color: chosen ? t.onAccent : t.text }}>{item.agent ? item.agent + ' / ' : ''}{item.title}</Text>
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
            <MirrorImage key={id} jpeg={image} hash={frame!.hash} />
          </View> : <Text style={s.empty}>{error || (frame && !id ? 'No tabs open. Reopen this view to start a tab, or update Spacron on desktop.' : 'Connecting to the desktop browser…')}</Text>}
          {typing && <View style={s.exit}>{button('chevron-down', 'Dismiss keyboard', Keyboard.dismiss)}</View>}
          {full && <View style={s.exit}>{button('contract-outline', 'Exit full screen', () => setFull(false))}</View>}
        </View>
        {!full && ready && <>
          {!!inputError && <Text accessibilityRole="alert" style={{ color: t.error, padding: 8 }}>{inputError}</Text>}
          {control && (!short || showInput) && <View style={bar}>
            <TextInput style={[s.field, { backgroundColor: t.card, color: t.text }]} placeholderTextColor={t.textSecondary}
              accessibilityLabel="Type into selected field" placeholder="Type here" autoCapitalize="none" autoCorrect={false} maxLength={2000}
              onFocus={() => setShowInput(true)} value={text} onChangeText={setText} />
            {button('arrow-up', 'Insert text', async () => {
              if (text && await input('text', { text })) setText(current => current === text ? '' : current);
            })}
            {button('backspace-outline', 'Backspace', () => void input('backspace'))}
            {button('return-down-back', 'Enter', () => void input('enter'))}
          </View>}
          {!typing && <View style={bar}>
            {short && control && button('keypad-outline', 'Toggle typing controls', () => { setShowInput(!showInput); setTabsOpen(false); }, showInput)}
            {width >= 300 * fontScale && <Text style={{ color: t.textSecondary, flex: 1, fontSize: 13 }}>{control ? 'Tap to click. Swipe to scroll.' : zoom ? 'Drag to move the view.' : 'View only'}</Text>}
            <Pressable accessibilityRole="button" style={[s.control, width < 300 * fontScale && { flex: 1, alignItems: 'center' }, { backgroundColor: control ? t.raised : t.accent }]}
              onPress={async () => {
                if (control) { setControl(false); setText(''); void release(); }
                else if (await command('browser.control', { id })) setControl(true);
              }}>
              <Text style={{ fontWeight: '600', color: control ? t.text : t.onAccent }}>{control ? 'Release control' : 'Take control'}</Text>
            </Pressable>
          </View>}
        </>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const s = StyleSheet.create({
  title: { flexShrink: 1, fontSize: 16, fontWeight: '600' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tabs: { gap: 6, paddingHorizontal: 12, alignItems: 'center' },
  tab: { paddingHorizontal: 14, paddingVertical: 9, maxWidth: 240, minHeight: 44, justifyContent: 'center', borderRadius: 22 },
  stage: { flex: 1, backgroundColor: '#08090b', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  empty: { color: '#ccc', textAlign: 'center', padding: 32 },
  exit: { position: 'absolute', right: 10, top: 10 },
  field: { flex: 1, minWidth: 0, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, minHeight: 44 },
  control: { maxWidth: '100%', minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10 },
});
