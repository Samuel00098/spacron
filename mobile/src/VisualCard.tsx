import React, { memo, useRef, useMemo, useState } from 'react';
import { Alert, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import type { Theme } from './theme';
import { buildVisualDocument, formatVisualTitle } from './visualDocument';
export { buildVisualDocument, formatVisualTitle } from './visualDocument';

const MIN_INLINE_HEIGHT = 48;
const DEFAULT_INLINE_HEIGHT = 280;
const MAX_INLINE_HEIGHT = 1800;

export type VisualSync = (file: string, controls?: (number | boolean)[]) => Promise<unknown>;

export const VisualCard = memo(function VisualCard({
  file,
  title,
  html,
  theme: t,
  sync,
  onCompose,
}: {
  file: string;
  title?: string | null;
  html: string;
  theme: Theme;
  sync?: VisualSync;
  onCompose?: (text: string) => void;
}) {
  const [height, setHeight] = useState(DEFAULT_INLINE_HEIGHT);
  const [expanded, setExpanded] = useState(false);
  const label = useMemo(() => formatVisualTitle(file, title), [file, title]);
  const inlinePage = useMemo(() => buildVisualDocument(html, t, { interactive: true, measureHeight: true }), [html, t]);
  const fullPage = useMemo(() => expanded ? buildVisualDocument(html, t, { interactive: true }) : '', [html, t, expanded]);
  const s = useMemo(() => createStyles(t), [t]);

  const inline = useRef<WebView>(null);
  const full = useRef<WebView>(null);
  const controls = useRef<(number | boolean)[] | null>(null);
  const restore = (view: WebView | null) => {
    if (controls.current) view?.injectJavaScript(
      `document.querySelector('iframe').contentWindow.postMessage({restore:${JSON.stringify(controls.current)}},'*');true;`);
  };
  const onMessage = async (raw: string, modal = false) => {
    try {
      const parsed = JSON.parse(raw);
      const valid = (v: unknown): v is (number | boolean)[] => Array.isArray(v) && v.length <= 128 &&
        v.every(item => typeof item === 'boolean' || Number.isFinite(item));
      if (onCompose && typeof parsed.compose === 'string' && parsed.compose.trim()) {
        const text = parsed.compose.trim().slice(0, 4000);
        Alert.alert('Add to your draft?', text, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Add', onPress: () => { setExpanded(false); onCompose(text); } },
        ]);
        return;
      }
      if (parsed.ready) {
        const previous = controls.current;
        const saved = await sync?.(file).catch(() => null);
        if (previous === controls.current && valid(saved)) controls.current = saved;
        restore(modal ? full.current : inline.current);
      } else if (valid(parsed.controls)) {
        controls.current = parsed.controls;
        restore(modal ? inline.current : full.current);
        void sync?.(file, parsed.controls).catch(() => {});
      }
      if (!modal && typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
        const clamped = Math.max(MIN_INLINE_HEIGHT, Math.min(MAX_INLINE_HEIGHT, Math.ceil(parsed.height)));
        setHeight(clamped);
      }
    } catch {
      // Ignore malformed messages from visual content.
    }
  };

  return (
    <View style={s.card}>
      <View style={[s.frameWrap, { height }]}>
        <WebView
          originWhitelist={['*']}
          source={{ html: inlinePage }}
          style={{ backgroundColor: t.card }}
          allowFileAccess={false}
          domStorageEnabled={false}
          ref={inline}
          scrollEnabled={height >= MAX_INLINE_HEIGHT}
          nestedScrollEnabled={height >= MAX_INLINE_HEIGHT}
          bounces={false}
          onMessage={(e) => onMessage(e.nativeEvent.data)}
          onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
          onOpenWindow={() => {}}
        />
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Expand ${label}`}
        hitSlop={6}
        onPress={() => setExpanded(true)}
        style={({ pressed }) => [s.expandBtn, pressed && s.expandBtnPressed]}
      >
        <Ionicons name="expand-outline" size={17} color={t.text} />
      </Pressable>

      <Modal
        visible={expanded}
        animationType="slide"
        onRequestClose={() => setExpanded(false)}
        supportedOrientations={['portrait', 'landscape']}
      >
        <SafeAreaView style={s.modalRoot}>
          <View style={s.modalHeader}>
            <View style={s.titleRow}>
              <Ionicons name="sparkles-outline" size={16} color={t.textSecondary} />
              <Text numberOfLines={1} style={s.modalTitle}>{label}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close visual"
              hitSlop={8}
              onPress={() => setExpanded(false)}
              style={({ pressed }) => [s.closeBtn, pressed && s.expandBtnPressed]}
            >
              <Ionicons name="close" size={20} color={t.text} />
            </Pressable>
          </View>
          <View style={s.modalFrame}>
            <WebView
              originWhitelist={['*']}
              ref={full}
              onMessage={(e) => onMessage(e.nativeEvent.data, true)}
              source={{ html: fullPage }}
              style={{ backgroundColor: t.card }}
              allowFileAccess={false}
              domStorageEnabled={false}
              onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
              onOpenWindow={() => {}}
            />
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
});

const createStyles = (t: Theme) => StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.borderStrong,
    backgroundColor: t.card,
    overflow: 'hidden',
    width: '100%',
  },
  titleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  expandBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: t.raised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.border,
  },
  expandBtnPressed: {
    backgroundColor: t.active,
  },
  frameWrap: {
    width: '100%',
    backgroundColor: t.card,
    overflow: 'hidden',
  },
  modalRoot: {
    flex: 1,
    backgroundColor: t.bg,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
    backgroundColor: t.bg,
  },
  modalTitle: {
    flex: 1,
    color: t.text,
    fontSize: 16,
    fontWeight: '700',
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalFrame: {
    flex: 1,
    backgroundColor: t.card,
  },
});
