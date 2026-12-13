import React, { Fragment, memo, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { syntaxColors, tokenizeCode } from './codeHighlight';
import { parseMarkdown, parseVisualDirective, type AlertKind, type Block, type InlineNode } from './markdown';
import type { Theme } from './theme';
import { formatVisualTitle, VisualCard, type VisualSync } from './VisualCard';

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const SAFE_IMG = /^(https:\/\/|data:image\/(png|jpeg|gif|webp);base64,)/i;

const ALERT_STYLES: Record<AlertKind, {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  dark: string;
  light: string;
  darkBg: string;
  lightBg: string;
}> = {
  note: {
    label: 'Note',
    icon: 'information-circle-outline',
    dark: '#60A5FA',
    light: '#2563EB',
    darkBg: 'rgba(59, 130, 246, 0.12)',
    lightBg: 'rgba(37, 99, 235, 0.08)',
  },
  tip: {
    label: 'Tip',
    icon: 'bulb-outline',
    dark: '#4ADE80',
    light: '#16A34A',
    darkBg: 'rgba(34, 197, 94, 0.12)',
    lightBg: 'rgba(22, 163, 74, 0.08)',
  },
  important: {
    label: 'Important',
    icon: 'alert-circle-outline',
    dark: '#C084FC',
    light: '#9333EA',
    darkBg: 'rgba(168, 85, 247, 0.13)',
    lightBg: 'rgba(147, 51, 234, 0.08)',
  },
  warning: {
    label: 'Warning',
    icon: 'warning-outline',
    dark: '#FACC15',
    light: '#B45309',
    darkBg: 'rgba(234, 179, 8, 0.13)',
    lightBg: 'rgba(217, 119, 6, 0.09)',
  },
  caution: {
    label: 'Caution',
    icon: 'ban-outline',
    dark: '#F87171',
    light: '#DC2626',
    darkBg: 'rgba(239, 68, 68, 0.13)',
    lightBg: 'rgba(220, 38, 38, 0.08)',
  },
};

function isDescriptiveCaption(alt: string | undefined): boolean {
  if (!alt) return false;
  const trimmed = alt.trim();
  if (!trimmed || trimmed.length < 3) return false;
  if (/^[\w.-]+\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(trimmed)) return false;
  return true;
}

const CodeBlock = memo(function CodeBlock({ lang, text, theme: t }: { lang: string; text: string; theme: Theme }) {
  const palette = useMemo(() => syntaxColors(t.isDark), [t.isDark]);
  const tokens = useMemo(() => tokenizeCode(text, lang), [text, lang]);
  const displayLang = (lang || 'text').toLowerCase();

  return (
    <View style={[s.codeWrap, { backgroundColor: t.card, borderColor: t.borderStrong }]}>
      <View style={[s.codeBar, { borderBottomColor: t.border, backgroundColor: t.raised }]}>
        <Text style={[s.codeLang, { color: t.textSecondary }]}>{displayLang}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Share or copy code"
          hitSlop={6}
          onPress={() => { void Share.share({ message: text }).catch(() => {}); }}
          style={({ pressed }) => [s.codeAction, pressed && { backgroundColor: t.active }]}
        >
          <Ionicons name="copy-outline" size={13} color={t.textSecondary} />
          <Text style={[s.codeActionText, { color: t.textSecondary }]}>Share</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.codeScroll}>
        <Text selectable style={[s.codeText, { color: palette.plain }]}>
          {tokens.map((tok, idx) => (
            <Text
              key={idx}
              style={{
                color: palette[tok.kind],
                fontStyle: tok.kind === 'comment' ? 'italic' : undefined,
              }}
            >
              {tok.text}
            </Text>
          ))}
        </Text>
      </ScrollView>
    </View>
  );
});

const MediaCard = memo(function MediaCard({
  uri,
  alt,
  loading,
  artifact,
  theme: t,
  onPress,
}: {
  uri?: string;
  alt?: string;
  loading?: boolean;
  artifact?: boolean;
  theme: Theme;
  onPress?: (uri: string, alt?: string) => void;
}) {
  const [ratio, setRatio] = useState<number>(16 / 10);

  useEffect(() => {
    if (!uri) return;
    let active = true;
    Image.getSize(
      uri,
      (w, h) => {
        if (active && w > 0 && h > 0) {
          setRatio(Math.max(0.65, Math.min(2.4, w / h)));
        }
      },
      () => {},
    );
    return () => { active = false; };
  }, [uri]);

  const showCaption = isDescriptiveCaption(alt);

  return (
    <View style={[s.mediaWrap, !artifact && s.mediaWrapChat]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={alt || 'View image'}
        disabled={!uri || !onPress}
        onPress={() => { if (uri) onPress?.(uri, alt); }}
        style={({ pressed }) => [
          s.mediaFrame,
          { borderColor: t.borderStrong, backgroundColor: t.card, opacity: pressed ? 0.88 : 1 },
        ]}
      >
        {loading && !uri ? (
          <View style={[s.mediaLoading, { backgroundColor: t.raised }]}>
            <ActivityIndicator size="small" color={t.textSecondary} />
          </View>
        ) : uri ? (
          <>
            <Image
              accessibilityLabel={alt}
              source={{ uri }}
              resizeMode="contain"
              style={[s.mediaImg, { aspectRatio: ratio, maxHeight: artifact ? 440 : 280 }]}
            />
            {onPress ? (
              <View pointerEvents="none" style={s.mediaBadge}>
                <Ionicons name="expand-outline" size={13} color="#FFFFFF" />
              </View>
            ) : null}
          </>
        ) : (
          <View style={[s.mediaError, { backgroundColor: t.raised }]}>
            <Ionicons name="image-outline" size={18} color={t.textMuted} />
            <Text style={{ color: t.textMuted, fontSize: 12.5 }}>{alt || 'Image unavailable'}</Text>
          </View>
        )}
      </Pressable>
      {showCaption ? (
        <Text style={[s.mediaCaption, { color: t.textSecondary }]}>{alt}</Text>
      ) : null}
    </View>
  );
});

const CarouselBlock = memo(function CarouselBlock({
  slides,
  theme: t,
  renderBlocks,
}: {
  slides: Block[][];
  theme: Theme;
  renderBlocks: (list: Block[]) => React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const safeIndex = Math.min(index, Math.max(0, slides.length - 1));
  const total = slides.length;
  const go = (delta: number) => setIndex((prev) => (prev + delta + total) % total);

  return (
    <View style={[s.carousel, { borderColor: t.borderStrong, backgroundColor: t.card }]}>
      <View style={s.carouselStage}>{renderBlocks(slides[safeIndex] ?? [])}</View>
      {total > 1 ? (
        <View style={[s.carouselBar, { borderTopColor: t.border, backgroundColor: t.raised }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Previous slide"
            onPress={() => go(-1)}
            style={({ pressed }) => [s.carouselBtn, { borderColor: t.borderStrong }, pressed && { backgroundColor: t.active }]}
          >
            <Ionicons name="chevron-back" size={14} color={t.text} />
            <Text style={[s.carouselBtnText, { color: t.text }]}>Prev</Text>
          </Pressable>

          <View style={s.carouselDots}>
            {slides.map((_, idx) => {
              const active = idx === safeIndex;
              return (
                <Pressable
                  key={idx}
                  accessibilityRole="button"
                  accessibilityLabel={`Slide ${idx + 1} of ${total}`}
                  onPress={() => setIndex(idx)}
                  hitSlop={6}
                  style={[
                    s.carouselDot,
                    {
                      width: active ? 18 : 7,
                      backgroundColor: active ? t.accent : t.textMuted,
                      opacity: active ? 1 : 0.45,
                    },
                  ]}
                />
              );
            })}
          </View>

          <Text style={[s.carouselCount, { color: t.textMuted }]}>{safeIndex + 1} / {total}</Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Next slide"
            onPress={() => go(1)}
            style={({ pressed }) => [s.carouselBtn, { borderColor: t.borderStrong }, pressed && { backgroundColor: t.active }]}
          >
            <Text style={[s.carouselBtnText, { color: t.text }]}>Next</Text>
            <Ionicons name="chevron-forward" size={14} color={t.text} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

export const Reply = memo(function Reply({
  text,
  theme: t,
  visuals,
  syncVisual,
  onVisualCompose,
  localLink,
  heading,
  onImagePress,
  resolvedImages,
  loadingImages,
  artifact = false,
}: {
  localLink?: (href: string) => (() => void) | undefined;
  heading?: (index: number, y: number) => void;
  onImagePress?: (uri: string, alt?: string) => void;
  resolvedImages?: Record<string, string>;
  loadingImages?: Record<string, boolean>;
  artifact?: boolean;
  text: string;
  theme: Theme;
  syncVisual?: VisualSync;
  onVisualCompose?: (text: string) => void;
  visuals?: Record<string, string>;
}) {
  const parts = useMemo(() => parseMarkdown(text), [text]);
  const bodySize = artifact ? 15.5 : 15;
  const body = { fontSize: bodySize, lineHeight: artifact ? 25 : 23, color: t.text };

  function resolveImgUri(src: string | undefined): string | undefined {
    if (!src) return undefined;
    if (SAFE_IMG.test(src)) return src;
    const resolved = resolvedImages?.[src];
    if (resolved && SAFE_IMG.test(resolved)) return resolved;
    return undefined;
  }

  function inline(nodes: InlineNode[], size = bodySize, textAlign?: 'left' | 'center' | 'right') {
    const isHeading = size > 16;
    return (
      <Text
        selectable
        style={[
          body,
          {
            fontSize: size,
            lineHeight: Math.round(size * (isHeading ? 1.3 : 1.56)),
            fontWeight: isHeading ? '700' : '400',
            letterSpacing: size >= 21 ? -0.4 : isHeading ? -0.2 : 0,
            textAlign,
          },
        ]}
      >
        {nodes.map((n, i) => {
          const rawImg = n.image?.src;
          const imgUri = resolveImgUri(rawImg);
          if (imgUri) {
            const img = (
              <Image
                accessibilityLabel={n.image?.alt}
                source={{ uri: imgUri }}
                resizeMode="contain"
                style={{ width: 220, height: 150, borderRadius: 8 }}
              />
            );
            return onImagePress
              ? <Text key={i} onPress={() => onImagePress(imgUri, n.image?.alt)}>{img}</Text>
              : <Fragment key={i}>{img}</Fragment>;
          }
          const link = n.href && /^https?:\/\//i.test(n.href) ? n.href : undefined;
          const open = !link && (n.href || rawImg) ? localLink?.((n.href || rawImg)!) : undefined;
          const clickable = Boolean(link || open);
          return (
            <Text
              key={i}
              onPress={link ? () => void Linking.openURL(link).catch(() => {}) : open}
              style={{
                fontWeight: n.bold ? '700' : undefined,
                fontStyle: n.italic ? 'italic' : undefined,
                textDecorationLine: n.strike ? 'line-through' : clickable ? 'underline' : undefined,
                color: clickable ? (t.isDark ? '#79C0FF' : '#0969DA') : undefined,
                fontFamily: n.code ? MONO : undefined,
                fontSize: n.code ? Math.max(12, size - 2) : undefined,
                backgroundColor: n.code ? t.raised : undefined,
              }}
            >
              {n.code ? ` ${n.text} ` : n.text}
            </Text>
          );
        })}
      </Text>
    );
  }

  function blocks(list: Block[]): React.ReactNode {
    return (
      <View style={{ gap: artifact ? 13 : 11, flexShrink: 1 }}>
        {list.map((b, i) => {
          const headingSpacing = b.type === 'heading' && i > 0
            ? { marginTop: b.level <= 2 ? (artifact ? 14 : 10) : 6 }
            : undefined;
          if (heading && list === parts && b.type === 'heading') {
            return (
              <View key={i} style={headingSpacing} onLayout={(e) => heading(i, e.nativeEvent.layout.y)}>
                {block(b)}
              </View>
            );
          }
          if (headingSpacing) {
            return <View key={i} style={headingSpacing}>{block(b)}</View>;
          }
          return <Fragment key={i}>{block(b)}</Fragment>;
        })}
      </View>
    );
  }

  function block(b: Block): React.ReactNode {
    switch (b.type) {
      case 'heading': {
        const size = Math.max(16.5, (artifact ? 26 : 25) - b.level * 2);
        const showDivider = b.level === 1 || (artifact && b.level === 2);
        return showDivider ? (
          <View style={{ paddingBottom: b.level === 1 ? 8 : 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.borderStrong }}>
            {inline(b.inline, size)}
          </View>
        ) : inline(b.inline, size);
      }

      case 'paragraph': {
        const onlyImage = b.inline.length === 1 ? b.inline[0].image : undefined;
        if (onlyImage?.src) {
          const uri = resolveImgUri(onlyImage.src);
          const isLoading = Boolean(loadingImages?.[onlyImage.src]);
          if (uri || isLoading) {
            return (
              <MediaCard
                uri={uri}
                alt={onlyImage.alt}
                loading={isLoading}
                artifact={artifact}
                theme={t}
                onPress={onImagePress}
              />
            );
          }
        }
        const rawText = b.inline.map((n) => n.text).join('');
        const visual = parseVisualDirective(rawText);
        if (visual) {
          const html = visuals?.[visual.file];
          if (html) {
            return <VisualCard key={visual.file} sync={syncVisual} onCompose={onVisualCompose} file={visual.file} title={visual.title} html={html} theme={t} />;
          }
          return (
            <View style={[s.visualMissing, { backgroundColor: t.card, borderColor: t.borderStrong }]}>
              <View style={[s.visualMissingBar, { backgroundColor: t.raised, borderBottomColor: t.border }]}>
                <Ionicons name="sparkles-outline" size={14} color={t.textSecondary} />
                <Text numberOfLines={1} style={[s.visualMissingTitle, { color: t.text }]}>
                  {formatVisualTitle(visual.file, visual.title)}
                </Text>
              </View>
              <Text style={[s.visualMissingNote, { color: t.textSecondary }]}>
                Open {visual.file} on desktop to view this interactive visual.
              </Text>
            </View>
          );
        }
        return inline(b.inline);
      }

      case 'rule':
        return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.borderStrong, marginVertical: 6 }} />;

      case 'quote':
        return (
          <View style={[s.quote, { borderLeftColor: t.borderStrong }]}>
            {blocks(b.blocks)}
          </View>
        );

      case 'alert': {
        const meta = ALERT_STYLES[b.kind];
        const color = t.isDark ? meta.dark : meta.light;
        const bg = t.isDark ? meta.darkBg : meta.lightBg;
        return (
          <View style={[s.alert, { borderLeftColor: color, backgroundColor: bg }]}>
            <View style={s.alertHead}>
              <Ionicons name={meta.icon} size={16} color={color} />
              <Text style={[s.alertTitle, { color }]}>{meta.label}</Text>
            </View>
            {b.blocks.length ? blocks(b.blocks) : null}
          </View>
        );
      }

      case 'carousel':
        return <CarouselBlock slides={b.slides} theme={t} renderBlocks={blocks} />;

      case 'list':
        return (
          <View style={{ gap: 7 }}>
            {b.items.map((item, i) => (
              <View key={i} style={s.listRow}>
                {item.checked !== undefined ? (
                  <Ionicons
                    name={item.checked ? 'checkbox' : 'square-outline'}
                    size={18}
                    color={item.checked ? (t.isDark ? '#4ADE80' : '#16A34A') : t.textSecondary}
                    style={s.listCheck}
                  />
                ) : (
                  <Text style={[body, s.listBullet, { color: t.textSecondary }]}>
                    {b.ordered ? `${b.start + i}.` : '•'}
                  </Text>
                )}
                <View style={s.listBody}>{blocks(item.blocks)}</View>
              </View>
            ))}
          </View>
        );

      case 'code':
        return <CodeBlock lang={b.lang} text={b.text} theme={t} />;

      case 'table':
        return (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.tableScroll}>
            <View style={[s.table, { borderColor: t.borderStrong, backgroundColor: t.card }]}>
              {[b.header, ...b.rows].map((row, rowIdx) => {
                const isHeader = rowIdx === 0;
                const rowBg = isHeader ? t.raised : rowIdx % 2 === 0 ? t.card : t.bg;
                return (
                  <View
                    key={rowIdx}
                    style={[
                      s.tableRow,
                      {
                        backgroundColor: rowBg,
                        borderTopWidth: rowIdx ? StyleSheet.hairlineWidth : 0,
                        borderTopColor: t.border,
                      },
                    ]}
                  >
                    {row.map((cell, colIdx) => {
                      const align = b.align[colIdx] ?? 'left';
                      const styledCell = isHeader ? cell.map((n) => ({ ...n, bold: true })) : cell;
                      return (
                        <View
                          key={colIdx}
                          style={[
                            s.tableCell,
                            {
                              borderLeftWidth: colIdx ? StyleSheet.hairlineWidth : 0,
                              borderLeftColor: t.border,
                            },
                          ]}
                        >
                          {inline(styledCell, 13.5, align)}
                        </View>
                      );
                    })}
                  </View>
                );
              })}
            </View>
          </ScrollView>
        );
    }
  }

  return blocks(parts);
});

const s = StyleSheet.create({
  quote: {
    borderLeftWidth: 3,
    paddingLeft: 13,
    paddingVertical: 3,
  },
  alert: {
    borderLeftWidth: 3.5,
    borderTopRightRadius: 11,
    borderBottomRightRadius: 11,
    paddingHorizontal: 13,
    paddingVertical: 11,
    gap: 6,
  },
  alertHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  alertTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: 0.1,
  },
  codeWrap: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  codeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: {
    fontSize: 11.5,
    fontWeight: '600',
    fontFamily: MONO,
  },
  codeAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  codeActionText: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  codeScroll: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  codeText: {
    fontFamily: MONO,
    fontSize: 13,
    lineHeight: 20,
  },
  mediaWrap: {
    width: '100%',
    gap: 6,
  },
  mediaWrapChat: {
    maxWidth: 340,
  },
  mediaFrame: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  mediaImg: {
    width: '100%',
    minHeight: 120,
  },
  mediaLoading: {
    width: '100%',
    height: 180,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mediaError: {
    width: '100%',
    paddingVertical: 20,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  mediaBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(18, 18, 22, 0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mediaCaption: {
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
    paddingHorizontal: 8,
  },
  carousel: {
    borderRadius: 13,
    borderWidth: 1,
    overflow: 'hidden',
  },
  carouselStage: {
    padding: 13,
  },
  carouselBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  carouselBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  carouselBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  carouselDots: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  carouselDot: {
    height: 7,
    borderRadius: 999,
  },
  carouselCount: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  listCheck: {
    marginTop: 3,
  },
  listBullet: {
    minWidth: 14,
  },
  listBody: {
    flex: 1,
    minWidth: 0,
  },
  tableScroll: {
    flexGrow: 0,
  },
  table: {
    borderRadius: 11,
    borderWidth: 1,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
  },
  tableCell: {
    minWidth: 116,
    maxWidth: 250,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  visualMissing: {
    borderRadius: 13,
    borderWidth: 1,
    overflow: 'hidden',
  },
  visualMissingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  visualMissingTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  visualMissingNote: {
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 13,
    lineHeight: 19,
  },
});
