import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import type { GatewayClient } from './client';
import type { ProjectEntry } from './projectFilter';
import type { Theme } from './theme';
import { fileLink } from './fileLink';
import { imageSources, parseMarkdown } from './markdown';
import { fileAccentColor, languageLabel, syntaxColors, tokenizeCodeLines } from './codeHighlight';
import { Reply } from './Reply';
import { ImageLightbox } from './ImageLightbox';
import { buildVisualDocument } from './VisualCard';

type FileResult = { kind:'folder'; entries:{ name:string; folder:boolean }[] }
  | { kind:'text'; text:string } | { kind:'image'; uri:string };

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function fileIcon(name: string, folder: boolean): keyof typeof Ionicons.glyphMap {
  if (folder) return 'folder';
  if (/\.(md|markdown|mdx|txt)$/i.test(name)) return 'document-text-outline';
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(name)) return 'image-outline';
  if (/\.(ts|tsx|js|jsx|mjs|cjs|rs|py|go|json|html?|css|scss|sh|ya?ml|toml|xml|sql|c|cpp|h|java|kt|swift)$/i.test(name)) return 'code-slash-outline';
  return 'document-outline';
}

function HtmlPage({ text, theme: t }: { text: string; theme: Theme }) {
  const html = useMemo(() => buildVisualDocument(text, t, { interactive: false }), [text, t]);
  return (
    <WebView
      source={{ html }}
      style={{ backgroundColor: t.card }}
      javaScriptEnabled={false}
      allowFileAccess={false}
      domStorageEnabled={false}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
    />
  );
}

export default function ProjectFiles({ project, initial='', bot, client, theme:t, close }: {
  project:ProjectEntry; initial?:string; bot?:boolean; client:GatewayClient; theme:Theme; close:()=>void;
}) {
  const [path, setPath] = useState(initial);
  const [revision, reload] = useState(0);
  const [file, setFile] = useState<FileResult>();
  const [error, setError] = useState('');
  const [search, filter] = useState('');
  const [source, showSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [activeHeading, setActiveHeading] = useState<number | null>(null);
  const [previewImage, setPreviewImage] = useState<{ uri: string; label?: string } | null>(null);
  const [resolvedImages, setResolvedImages] = useState<Record<string, string>>({});
  const [loadingImages, setLoadingImages] = useState<Record<string, boolean>>({});
  const s = useMemo(() => createStyles(t), [t]);
  const readFile = (relative: string, timeout: number) => client.call<FileResult>(
    bot ? 'bots.files' : 'projects.file', bot ? { botId: project.id, relative } : { projectId: project.id, relative }, timeout);

  useEffect(() => {
    let active = true;
    setFile(undefined); setError('');
    offsets.current = {};
    setActiveHeading(null);
    readFile(path, 65000)
      .then(value => { if(active) setFile(value); })
      .catch(e => { if(active) setError(String(e.message || e)); });
    return () => { active = false; };
  }, [path, project.id, client, revision]);

  function open(next:string) {
    filter(''); showSource(false); setZoom(1); offsets.current = {}; setActiveHeading(null); setPath(next);
  }

  const back = () => path ? open(path.split('/').slice(0,-1).join('/')) : close();
  const html = /\.html?$/i.test(path);
  const artifact = html || /\.(md|markdown|mdx)$/i.test(path);
  const scroll = useRef<ScrollView>(null);
  const offsets = useRef<Record<number,number>>({});
  const lockOutlineUntil = useRef(0);
  const docBlocks = useMemo(
    () => (file?.kind === 'text' && artifact && !html ? parseMarkdown(file.text) : []),
    [file, artifact, html],
  );
  const outline = useMemo(
    () => docBlocks.flatMap((b, index) => (b.type === 'heading' ? [{ index, label: b.inline.map((n) => n.text).join('') }] : [])),
    [docBlocks],
  );
  const localImgTargets = useMemo(() => {
    if (!docBlocks.length) return [] as Array<{ src: string; relative: string }>;
    const out: Array<{ src: string; relative: string }> = [];
    for (const src of imageSources(docBlocks)) {
      if (/^(https:\/\/|data:image\/)/i.test(src)) continue;
      const relative = fileLink(src, project.path, path);
      if (relative !== undefined) out.push({ src, relative });
      if (out.length >= 16) break;
    }
    return out;
  }, [docBlocks, project.path, path]);

  useEffect(() => {
    let active = true;
    setResolvedImages({});
    if (!localImgTargets.length) {
      setLoadingImages({});
      return () => { active = false; };
    }
    const initLoading: Record<string, boolean> = {};
    for (const { src } of localImgTargets) initLoading[src] = true;
    setLoadingImages(initLoading);
    for (const { src, relative } of localImgTargets) {
      readFile(relative, 30000)
        .then((res) => {
          if (!active) return;
          if (res.kind === 'image' && res.uri) {
            setResolvedImages((prev) => ({ ...prev, [src]: res.uri }));
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoadingImages((prev) => ({ ...prev, [src]: false }));
        });
    }
    return () => { active = false; };
  }, [client, project.id, localImgTargets]);

  const sourceExt = useMemo(() => path.split('.').pop()?.toLowerCase() ?? '', [path]);
  const sourcePalette = useMemo(() => syntaxColors(t.isDark), [t.isDark]);
  const sourceLines = useMemo(
    () => (file?.kind === 'text' && (!artifact || source) ? tokenizeCodeLines(file.text, sourceExt) : []),
    [file, artifact, source, sourceExt],
  );
  const gutterWidth = useMemo(() => Math.max(30, String(Math.max(1, sourceLines.length)).length * 8 + 14), [sourceLines.length]);

  const segments = path ? path.split('/').filter(Boolean) : [];
  const headerTitle = segments.length ? segments[segments.length - 1] : project.name;
  const parentDir = segments.length > 1 ? segments.slice(0, -1).join('/') : '';
  const headerSubtitle = segments.length ? (parentDir ? `${project.name} / ${parentDir}` : project.name) : (bot ? 'Bot files' : 'Project files');
  const showOutline = !source && outline.length > 1;
  const currentHeading = activeHeading ?? outline[0]?.index ?? null;

  function onDocScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    if (!showOutline || Date.now() < lockOutlineUntil.current) return;
    const y = e.nativeEvent.contentOffset.y + 24;
    let found = outline[0]?.index ?? null;
    for (const item of outline) {
      const pos = offsets.current[item.index];
      if (pos !== undefined && pos <= y) found = item.index;
    }
    if (found !== null && found !== activeHeading) setActiveHeading(found);
  }

  return <Modal visible onRequestClose={back} animationType="slide" supportedOrientations={['portrait', 'landscape']}>
    <SafeAreaView style={s.root}>
      <View style={s.header}>
        {path ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Up one folder" hitSlop={6} onPress={back}
            style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}>
            <Ionicons name="arrow-back" size={20} color={t.text}/>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel={path ? (bot ? 'Go to bot root' : 'Go to project root') : project.name}
          style={s.titleWrap} onPress={()=>{ if (path) open(''); }}>
          <Text style={s.title} numberOfLines={1} ellipsizeMode="middle">{headerTitle}</Text>
          <Text style={s.subtitle} numberOfLines={1} ellipsizeMode="middle">{headerSubtitle}</Text>
        </Pressable>
        <View style={s.headerActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh" hitSlop={6} onPress={()=>reload(n=>n+1)}
            style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}>
            <Ionicons name="refresh-outline" size={18} color={t.text}/>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={6} onPress={close}
            style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnPressed]}>
            <Ionicons name="close" size={20} color={t.text}/>
          </Pressable>
        </View>
      </View>

      {error ? (
        <View style={s.stateWrap}>
          <View style={s.errorCard}>
            <View style={s.errorRow}>
              <Ionicons name="alert-circle-outline" size={20} color={t.error}/>
              <Text selectable style={s.errorText}>{error}</Text>
            </View>
            <Pressable accessibilityRole="button" onPress={()=>reload(n=>n+1)}
              style={({ pressed }) => [s.pillBtn, pressed && s.iconBtnPressed]}>
              <Ionicons name="refresh-outline" size={15} color={t.text}/>
              <Text style={s.pillBtnText}>Try again</Text>
            </Pressable>
          </View>
        </View>
      ) : !file ? (
        <View style={s.center}><ActivityIndicator color={t.textSecondary}/></View>
      ) : file.kind==='folder' ? (
        <View style={s.flex}>
          <View style={s.searchWrap}>
            <View style={s.searchBox}>
              <Ionicons name="search-outline" size={17} color={t.textSecondary}/>
              <TextInput placeholder="Filter this folder" placeholderTextColor={t.textMuted} value={search} onChangeText={filter}
                autoCapitalize="none" autoCorrect={false} accessibilityLabel="Filter this folder" style={s.searchInput}/>
              {search ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" hitSlop={8} onPress={()=>filter('')}>
                  <Ionicons name="close-circle" size={18} color={t.textSecondary}/>
                </Pressable>
              ) : (
                <View style={s.langBadge}>
                  <Ionicons name="code-slash-outline" size={13} color={fileAccentColor(headerTitle, false, t.isDark) ?? t.textSecondary}/>
                  <Text style={s.langBadgeText}>{languageLabel(sourceExt)} · {sourceLines.length} {sourceLines.length === 1 ? 'line' : 'lines'}</Text>
                </View>
              )}
            </View>
          </View>
          <View style={s.listClip}>
            <FlatList key={path} style={s.flex} keyboardShouldPersistTaps="handled"
              removeClippedSubviews
              contentContainerStyle={s.listContent}
              data={file.entries.filter(e=>e.name.toLowerCase().includes(search.toLowerCase()))}
              keyExtractor={e=>e.name}
              ListEmptyComponent={
                <View style={s.emptyCard}>
                  <Ionicons name={search ? 'search-outline' : 'folder-open-outline'} size={22} color={t.textMuted}/>
                  <Text style={s.emptyText}>{search ? 'No matching files' : 'Empty folder'}</Text>
                </View>
              }
              renderItem={({item})=>{
                const accent = fileAccentColor(item.name, item.folder, t.isDark);
                return (
                  <Pressable accessibilityRole="button" onPress={()=>open(path ? path+'/'+item.name : item.name)}
                    style={({ pressed }) => [s.entryRow, pressed && s.pressed]}>
                    <View style={[s.entryIcon, item.folder && s.entryIconFolder]}>
                      <Ionicons name={fileIcon(item.name, item.folder)} color={item.folder ? t.text : (accent ?? t.textSecondary)} size={17}/>
                    </View>
                    <Text style={[s.entryName, item.folder && s.entryNameFolder]} numberOfLines={1} ellipsizeMode="middle">{item.name}</Text>
                    {item.folder ? <Ionicons name="chevron-forward" size={15} color={t.textMuted}/> : null}
                  </Pressable>
                );
              }}/>
          </View>
        </View>
      ) : file.kind==='image' ? (
        <View style={s.flex}>
          <View style={s.chrome}>
            <View style={s.toolbar}>
              <View style={s.spacer}/>
              <Pressable accessibilityRole="button" onPress={()=>setZoom(zoom===1?2:1)}
                style={({ pressed }) => [s.pillBtn, pressed && s.iconBtnPressed]}>
                <Ionicons name={zoom===1 ? 'expand-outline' : 'contract-outline'} size={15} color={t.text}/>
                <Text style={s.pillBtnText}>{zoom===1 ? 'Zoom 2×' : 'Fit'}</Text>
              </Pressable>
            </View>
          </View>
          <ScrollView style={s.flex} contentContainerStyle={{height:zoom===1?'100%':'200%'}}>
            <ScrollView horizontal contentContainerStyle={{width:zoom===1?'100%':'200%'}}>
              <Image resizeMode="contain" source={{uri:file.uri}} style={{width:'100%',height:'100%'}}/>
            </ScrollView>
          </ScrollView>
        </View>
      ) : (
        <View style={s.flex}>
          <View style={s.chrome}>
            <View style={[s.toolbar, showOutline && s.toolbarWithOutline]}>
              {artifact ? (
                <View style={s.segmented} accessibilityRole="tablist">
                  <Pressable accessibilityRole="tab" accessibilityState={{ selected: !source }}
                    onPress={()=>showSource(false)} style={[s.segmentBtn, !source && s.segmentBtnActive]}>
                    <Ionicons name="eye-outline" size={14} color={!source ? t.onAccent : t.textSecondary}/>
                    <Text style={[s.segmentText, !source && s.segmentTextActive]}>Preview</Text>
                  </Pressable>
                  <Pressable accessibilityRole="tab" accessibilityState={{ selected: source }}
                    onPress={()=>showSource(true)} style={[s.segmentBtn, source && s.segmentBtnActive]}>
                    <Ionicons name="code-slash-outline" size={14} color={source ? t.onAccent : t.textSecondary}/>
                    <Text style={[s.segmentText, source && s.segmentTextActive]}>Source</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={s.langBadge}>
                  <Ionicons name="code-slash-outline" size={13} color={fileAccentColor(headerTitle, false, t.isDark) ?? t.textSecondary}/>
                  <Text style={s.langBadgeText}>{languageLabel(sourceExt)} · {sourceLines.length} {sourceLines.length === 1 ? 'line' : 'lines'}</Text>
                </View>
              )}
              <View style={s.spacer}/>
              <Pressable accessibilityRole="button" accessibilityLabel="Share text"
                onPress={()=>{void Share.share({message:file.text}).catch(e=>setError(String(e)));}}
                style={({ pressed }) => [s.pillBtn, pressed && s.iconBtnPressed]}>
                <Ionicons name="share-outline" size={15} color={t.text}/>
                <Text style={s.pillBtnText}>Share</Text>
              </Pressable>
            </View>
            {showOutline ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.outlineScroll} contentContainerStyle={s.outlineContent}>
                {outline.map(({index,label})=>{
                  const active = currentHeading === index;
                  return (
                    <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected: active }}
                      onPress={()=>{
                        setActiveHeading(index);
                        lockOutlineUntil.current = Date.now() + 350;
                        scroll.current?.scrollTo({ y: Math.max(0, offsets.current[index] ?? 0), animated: true });
                      }}
                      style={({ pressed }) => [s.outlineChip, active && s.outlineChipActive, pressed && !active && s.iconBtnPressed]}>
                      <Text numberOfLines={1} style={[s.outlineText, active && s.outlineTextActive]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>

          {artifact && !source && html ? <HtmlPage text={file.text} theme={t}/> : (
            <View style={s.listClip}>
              <ScrollView ref={scroll} key={path+':'+String(source)} style={s.flex}
                onScroll={onDocScroll} scrollEventThrottle={64}
                contentContainerStyle={artifact && !source ? s.docContent : s.sourceContent}>
                {artifact && !source ? (
                  <Reply
                    artifact
                    resolvedImages={resolvedImages}
                    loadingImages={loadingImages}
                    onImagePress={(uri, label) => setPreviewImage({ uri, label })}
                    heading={(i,y)=>{offsets.current[i]=y;}}
                    localLink={href=>{
                      const next = fileLink(href,project.path,path);
                      return next===undefined ? undefined : ()=>open(next);
                    }}
                    text={file.text}
                    theme={t}
                  />
                ) : (
                  <View style={s.sourceCard}>
                    <View style={s.codeGrid}>
                      <View style={[s.gutter, { width: gutterWidth }]}>
                        {sourceLines.map((_, lineIdx) => (
                          <Text key={lineIdx} style={s.gutterLine}>{lineIdx + 1}</Text>
                        ))}
                      </View>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.flex} contentContainerStyle={s.codeBodyScroll}>
                        <View>
                          {sourceLines.map((lineTokens, lineIdx) => (
                            <Text key={lineIdx} selectable style={s.sourceText}>
                              {lineTokens.length === 0 ? ' ' : lineTokens.map((tok, tokIdx) => (
                                <Text key={tokIdx} style={{ color: sourcePalette[tok.kind], fontStyle: tok.kind === 'comment' ? 'italic' : undefined }}>
                                  {tok.text}
                                </Text>
                              ))}
                            </Text>
                          ))}
                        </View>
                      </ScrollView>
                    </View>
                  </View>
                )}
              </ScrollView>
            </View>
          )}
        </View>
      )}
      <ImageLightbox uri={previewImage?.uri} label={previewImage?.label} onClose={() => setPreviewImage(null)} />
    </SafeAreaView>
  </Modal>;
}

const createStyles = (t: Theme) => StyleSheet.create({
  root: { flex: 1, backgroundColor: t.bg },
  flex: { flex: 1, minHeight: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  spacer: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: t.bg,
    zIndex: 3,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnPressed: { backgroundColor: t.active },
  titleWrap: { flex: 1, minWidth: 0, gap: 1 },
  title: { color: t.text, fontSize: 16, fontWeight: '700', letterSpacing: -0.25 },
  subtitle: { color: t.textSecondary, fontSize: 12.5, lineHeight: 16 },
  chrome: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
    backgroundColor: t.bg,
    zIndex: 2,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  toolbarWithOutline: { paddingBottom: 8 },
  segmented: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.card,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.border,
    padding: 3,
    gap: 2,
  },
  segmentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  segmentBtnActive: { backgroundColor: t.accent },
  segmentText: { color: t.textSecondary, fontSize: 13, fontWeight: '600' },
  segmentTextActive: { color: t.onAccent },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  pillBtnText: { color: t.text, fontSize: 13, fontWeight: '600' },
  outlineScroll: { flexGrow: 0, flexShrink: 0 },
  outlineContent: { paddingHorizontal: 16, paddingBottom: 10, gap: 7, alignItems: 'center' },
  outlineChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    maxWidth: 260,
  },
  outlineChipActive: { backgroundColor: t.accent, borderColor: t.accent },
  outlineText: { color: t.textSecondary, fontSize: 12.5, lineHeight: 17, fontWeight: '600' },
  outlineTextActive: { color: t.onAccent },
  docContent: { paddingHorizontal: 18, paddingTop: 20, paddingBottom: 56, width: '100%', maxWidth: 820, alignSelf: 'center' },
  sourceContent: { padding: 14, paddingBottom: 48, width: '100%', maxWidth: 860, alignSelf: 'center' },
  sourceCard: {
    backgroundColor: t.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.borderStrong,
    overflow: 'hidden',
  },
  codeGrid: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  gutter: {
    paddingVertical: 12,
    paddingRight: 8,
    paddingLeft: 6,
    backgroundColor: t.raised,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: t.border,
    alignItems: 'flex-end',
  },
  gutterLine: {
    color: t.textMuted,
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 20,
    includeFontPadding: false,
  },
  codeBodyScroll: {
    paddingVertical: 12,
    paddingHorizontal: 12,
    minWidth: '100%',
  },
  sourceText: {
    color: t.text,
    fontFamily: MONO,
    fontSize: 13,
    lineHeight: 20,
    includeFontPadding: false,
  },
  langBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  langBadgeText: {
    color: t.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    backgroundColor: t.bg,
    zIndex: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: t.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: t.border,
    paddingHorizontal: 12,
    minHeight: 44,
    width: '100%',
    maxWidth: 860,
    alignSelf: 'center',
  },
  searchInput: { flex: 1, minWidth: 0, color: t.text, fontSize: 15, paddingVertical: 9 },
  listClip: { flex: 1, minHeight: 0, overflow: 'hidden', backgroundColor: t.bg },
  listContent: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 32, width: '100%', maxWidth: 860, alignSelf: 'center' },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.border,
  },
  pressed: { backgroundColor: t.pressed, borderRadius: 10 },
  entryIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: t.raised,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  entryIconFolder: { backgroundColor: t.active },
  entryName: { flex: 1, minWidth: 0, color: t.text, fontSize: 15, fontWeight: '400' },
  entryNameFolder: { fontWeight: '600' },
  emptyCard: {
    marginTop: 12,
    padding: 24,
    borderRadius: 16,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: { color: t.textSecondary, fontSize: 14 },
  stateWrap: { padding: 16 },
  errorCard: {
    backgroundColor: t.errorTint,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: t.border,
    padding: 14,
    gap: 12,
  },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  errorText: { flex: 1, color: t.error, fontSize: 14, lineHeight: 20 },
});
