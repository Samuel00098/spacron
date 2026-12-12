import React, { memo, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import type { Theme } from './theme';

const MIN_INLINE_HEIGHT = 140;
const DEFAULT_INLINE_HEIGHT = 280;
const MAX_INLINE_HEIGHT = 640;

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function formatVisualTitle(file: string, title?: string | null): string {
  if (title?.trim()) return title.trim();
  return file.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function themeCss(t: Theme): string {
  const dark = t.isDark;
  const accent = dark ? '#7C6AF7' : '#5B4CE6';
  const vars: Record<string, string> = {
    'color-scheme': dark ? 'dark' : 'light',
    '--background': t.card,
    '--foreground': t.text,
    '--card': t.card,
    '--card-foreground': t.text,
    '--popover': t.raised,
    '--popover-foreground': t.text,
    '--primary': accent,
    '--primary-foreground': '#ffffff',
    '--secondary': t.raised,
    '--secondary-foreground': t.text,
    '--muted': t.raised,
    '--muted-foreground': t.textSecondary,
    '--accent': accent,
    '--accent-foreground': '#ffffff',
    '--destructive': t.error,
    '--destructive-foreground': '#ffffff',
    '--border': t.borderStrong,
    '--input': t.borderStrong,
    '--ring': accent,
    '--radius': '14px',
    '--font-sans': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, Menlo, Consolas, monospace',
    '--success': '#10b981',
    '--success-foreground': dark ? '#34d399' : '#047857',
    '--info': '#3b82f6',
    '--info-foreground': dark ? '#60a5fa' : '#1d4ed8',
    '--warning': dark ? '#fbbf24' : '#b45309',
    '--code-background': t.raised,
    '--chart-1': dark ? '#2dd4bf' : '#0d9488',
    '--chart-2': dark ? '#fbbf24' : '#d97706',
    '--chart-3': dark ? '#c084fc' : '#9333ea',
    '--chart-4': dark ? '#fb7185' : '#e11d48',
    '--chart-5': dark ? '#a3e635' : '#65a30d',
    '--chart-6': dark ? '#60a5fa' : '#2563eb',
  };
  const decls = Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
  return `<style id="spacron-mobile-theme">:root{${decls}}html,body{background:${t.card};color:${t.text};font-family:var(--font-sans);margin:0;box-sizing:border-box;-webkit-text-size-adjust:100%}*,*::before,*::after{box-sizing:border-box}img,svg,canvas{max-width:100%}</style>`;
}

const HEIGHT_BRIDGE_SCRIPT = `<script>(function(){var last=0;function send(){var b=document.body,d=document.documentElement;var h=Math.ceil(Math.max(b?b.scrollHeight:0,d?d.scrollHeight:0,b?b.offsetHeight:0));if(h>0&&Math.abs(h-last)>2){last=h;try{parent.postMessage({spacronHeight:h},'*')}catch(e){}}}window.addEventListener('load',send);if(typeof ResizeObserver!=='undefined'){try{new ResizeObserver(send).observe(document.documentElement)}catch(e){}}setTimeout(send,60);setTimeout(send,260);setTimeout(send,700);})();</script>`;

/** Build a strictly sandboxed HTML wrapper with Spacron theme tokens and optional auto-height reporting. */
export function buildVisualDocument(html: string, theme: Theme, options: { interactive: boolean; measureHeight?: boolean }): string {
  const csp = options.interactive
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const headInject = `<meta name="viewport" content="width=device-width, initial-scale=1">${themeCss(theme)}`;
  const tailInject = options.interactive && options.measureHeight ? HEIGHT_BRIDGE_SCRIPT : '';
  const inner = `<meta http-equiv="Content-Security-Policy" content="${csp}">${headInject}${html}${tailInject}`;
  const sandbox = options.interactive ? 'allow-scripts' : '';
  const parentBridge = options.interactive && options.measureHeight
    ? `<script>window.addEventListener('message',function(e){var h=e&&e.data&&e.data.spacronHeight;if(typeof h==='number'&&isFinite(h)&&window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify({height:h}));}});</script>`
    : '';
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:100%;background:${theme.card};overflow:hidden}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:${theme.card}}</style>${parentBridge}</head><body><iframe sandbox="${sandbox}" srcdoc="${escapeAttr(inner)}"></iframe></body></html>`;
}

export const VisualCard = memo(function VisualCard({
  file,
  title,
  html,
  theme: t,
}: {
  file: string;
  title?: string | null;
  html: string;
  theme: Theme;
}) {
  const [height, setHeight] = useState(DEFAULT_INLINE_HEIGHT);
  const [expanded, setExpanded] = useState(false);
  const label = useMemo(() => formatVisualTitle(file, title), [file, title]);
  const inlinePage = useMemo(() => buildVisualDocument(html, t, { interactive: true, measureHeight: true }), [html, t]);
  const fullPage = useMemo(() => buildVisualDocument(html, t, { interactive: true, measureHeight: false }), [html, t]);
  const s = useMemo(() => createStyles(t), [t]);

  const onMessage = (raw: string) => {
    try {
      const parsed = JSON.parse(raw) as { height?: unknown };
      if (typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
        const clamped = Math.max(MIN_INLINE_HEIGHT, Math.min(MAX_INLINE_HEIGHT, Math.ceil(parsed.height) + 4));
        setHeight(clamped);
      }
    } catch {
      // Ignore malformed messages from visual content.
    }
  };

  return (
    <View style={s.card}>
      <View style={s.header}>
        <View style={s.titleRow}>
          <Ionicons name="sparkles-outline" size={14} color={t.textSecondary} />
          <Text numberOfLines={1} style={s.title}>{label}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Expand ${label}`}
          hitSlop={6}
          onPress={() => setExpanded(true)}
          style={({ pressed }) => [s.expandBtn, pressed && s.expandBtnPressed]}
        >
          <Ionicons name="expand-outline" size={14} color={t.text} />
          <Text style={s.expandText}>Expand</Text>
        </Pressable>
      </View>

      <View style={[s.frameWrap, { height }]}>
        <WebView
          originWhitelist={['*']}
          source={{ html: inlinePage }}
          style={{ backgroundColor: t.card }}
          allowFileAccess={false}
          domStorageEnabled={false}
          nestedScrollEnabled
          onMessage={(e) => onMessage(e.nativeEvent.data)}
          onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
          onOpenWindow={() => {}}
        />
      </View>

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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
    backgroundColor: t.raised,
  },
  titleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    flex: 1,
    color: t.text,
    fontSize: 13,
    fontWeight: '600',
  },
  expandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: t.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderStrong,
  },
  expandBtnPressed: {
    backgroundColor: t.active,
  },
  expandText: {
    color: t.text,
    fontSize: 12,
    fontWeight: '600',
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
    width: 36,
    height: 36,
    borderRadius: 18,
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
