import { useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { requireOptionalNativeModule } from 'expo';
import { mediaName, pictureStore, type ChatMediaRef, type MediaLoad } from './chatMediaStore';
import { imageSources, parseMarkdown } from './markdown';
import { Reply } from './Reply';
import type { Theme } from './theme';

const pictures = pictureStore();
const WEB = /^https:/i;
/** How many small ones show before the rest wait behind "+N". */
const THUMBS = 6;

/** The pictures at `paths`, by path, as they arrive; null when one cannot be shown. */
function usePictures(chat: string, paths: string[], load?: MediaLoad) {
  const [, redraw] = useState(0);
  const failed = useRef(new Set<string>());
  const online = Boolean(load);
  const latest = useRef(load);
  latest.current = load;
  const wanted = paths.join('\n');
  useEffect(() => {
    if (!online) return;
    let active = true;
    failed.current.clear();
    for (const path of paths) {
      const key = `${chat}|${path}`;
      if (WEB.test(path) || pictures.peek(key)) continue;
      void pictures.get(key, path, (...args) => {
        if (!latest.current) throw new Error('offline');
        return latest.current(...args);
      }).then(uri => {
        if (!active) return;
        if (!uri) failed.current.add(path);
        redraw(count => count + 1);
      });
    }
    return () => { active = false; };
  }, [chat, wanted, online]);
  return (path: string): string | null | undefined => {
    if (WEB.test(path)) return path;
    return pictures.peek(`${chat}|${path}`) ?? (failed.current.has(path) || !online ? null : undefined);
  };
}

/** A reply whose own local pictures come from the desktop. */
export function ChatReply({ chat, load, ...props }: ComponentProps<typeof Reply> & { chat: string; load?: MediaLoad }) {
  const local = useMemo(() => (props.text.includes('![')
    ? imageSources(parseMarkdown(props.text)).filter(src => !/^(?:https?:|data:)/i.test(src)).slice(0, 12) : []), [props.text]);
  const pictureAt = usePictures(chat, local, load);
  const resolved: Record<string, string> = {};
  const loading: Record<string, boolean> = {};
  for (const src of local) {
    const uri = pictureAt(src);
    if (uri) resolved[src] = uri;
    else if (uri === undefined) loading[src] = true;
  }
  return <Reply {...props} resolvedImages={resolved} loadingImages={loading} />;
}

type Player = ComponentType<{ uri: string; label: string; onClose: () => void }>;

function VideoTile({ item, load, large, theme: t }: { item: ChatMediaRef; load?: MediaLoad; large: boolean; theme: Theme }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [playing, setPlaying] = useState<{ uri: string; Player: Player } | null>(null);
  const run = useRef(0);
  useEffect(() => () => { run.current += 1; }, []);
  const name = mediaName(item.path);
  const busy = progress !== null;

  async function open() {
    // A second tap stops the download.
    if (busy) { run.current += 1; setProgress(null); return; }
    const mine = run.current += 1;
    const wanted = () => run.current === mine;
    try {
      // An older build gets this code before it gets the player.
      if (!requireOptionalNativeModule('ExpoVideo')) throw new Error('Update the Spacron mobile app to play videos here.');
      if (!WEB.test(item.path) && !load) throw new Error('Connect to your computer to play this video.');
      setProgress(0);
      const { default: Player } = await import('./VideoPlayer');
      const uri = WEB.test(item.path) ? item.path
        : await (await import('./chatVideo')).downloadVideo(item.path, load!, wanted, part => { if (wanted()) setProgress(part); });
      if (!wanted() || !uri) return;
      setProgress(null);
      setPlaying({ uri, Player });
    } catch (error) {
      if (!wanted()) return;
      setProgress(null);
      const reason = error instanceof Error ? error.message : '';
      Alert.alert('Could not play this video', /^(?:offline|timeout)$/.test(reason) ? 'The connection to your computer was lost. Try again.' : reason);
    }
  }

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={busy ? `Stop loading ${name}` : `Play ${name}`} onPress={() => void open()}
      style={({ pressed }) => [large ? s.video : s.thumb, { backgroundColor: '#111114', borderColor: t.border, opacity: pressed ? 0.85 : 1 }]}>
      <View style={s.play}>
        {busy ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="play" size={20} color="#fff" style={{ marginLeft: 2 }} />}
      </View>
      {(large || busy) && <Text numberOfLines={1} ellipsizeMode="middle" style={s.caption}>
        {busy ? `${large ? 'Loading ' : ''}${Math.round(progress * 100)}%` : name}
      </Text>}
    </Pressable>
    {playing && <playing.Player uri={playing.uri} label={name} onClose={() => setPlaying(null)} />}
  </>;
}

function Picture({ uri, name, theme: t, onOpen }: { uri: string; name: string; theme: Theme; onOpen: () => void }) {
  const [ratio, setRatio] = useState(4 / 3);
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`View ${name}`} onPress={onOpen}
      // Tall pictures stop at 360 high and keep their shape.
      style={({ pressed }) => [s.picture, { aspectRatio: ratio, maxWidth: Math.min(420, 360 * ratio), backgroundColor: t.card, opacity: pressed ? 0.85 : 1 }]}>
      <Image source={{ uri }} resizeMode="contain" style={s.fill} onError={() => setBroken(true)}
        onLoad={({ nativeEvent: { source } }) => { if (source?.width && source.height) setRatio(source.width / source.height); }} />
    </Pressable>
  );
}

/** The pictures and videos a turn made: one at a readable size, several as small squares. */
export function ChatMedia({ chat, media, load, theme: t, onOpenImage }: {
  chat: string;
  media: ChatMediaRef[];
  load?: MediaLoad;
  theme: Theme;
  onOpenImage: (uri: string, label: string) => void;
}) {
  const [all, setAll] = useState(false);
  const pictureAt = usePictures(chat, media.filter(ref => ref.kind === 'image').map(ref => ref.path), load);
  // A file that is gone, or that a reply only mentioned, shows nothing.
  const shown = media.filter(ref => ref.kind === 'video' || pictureAt(ref.path) !== null);
  if (!shown.length) return null;

  if (shown.length === 1) {
    const [item] = shown;
    if (item.kind === 'video') return <View style={s.row}><VideoTile item={item} load={load} large theme={t} /></View>;
    const uri = pictureAt(item.path);
    const name = mediaName(item.path);
    return <View style={s.row}>
      {uri ? <Picture key={item.path} uri={uri} name={name} theme={t} onOpen={() => onOpenImage(uri, name)} />
        : <View style={[s.thumb, { backgroundColor: t.card, borderColor: t.border }]}><ActivityIndicator size="small" color={t.textSecondary} /></View>}
    </View>;
  }

  const tiles = all || shown.length <= THUMBS ? shown : shown.slice(0, THUMBS - 1);
  return (
    <View style={s.row}>
      {tiles.map(item => {
        if (item.kind === 'video') return <VideoTile key={item.path} item={item} load={load} large={false} theme={t} />;
        const uri = pictureAt(item.path);
        const name = mediaName(item.path);
        return (
          <Pressable key={item.path} accessibilityRole="button" accessibilityLabel={`View ${name}`} disabled={!uri} onPress={() => { if (uri) onOpenImage(uri, name); }}
            style={({ pressed }) => [s.thumb, { backgroundColor: t.card, borderColor: t.border, opacity: pressed ? 0.85 : 1 }]}>
            {uri ? <Image source={{ uri }} resizeMode="cover" style={s.fill} /> : <ActivityIndicator size="small" color={t.textSecondary} />}
          </Pressable>
        );
      })}
      {tiles.length < shown.length && (
        <Pressable accessibilityRole="button" accessibilityLabel={`Show ${shown.length - tiles.length} more`} onPress={() => setAll(true)}
          style={({ pressed }) => [s.thumb, { backgroundColor: pressed ? t.active : t.card, borderColor: t.border }]}>
          <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>+{shown.length - tiles.length}</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  fill: { width: '100%', height: '100%' },
  picture: { width: '100%', borderRadius: 12, overflow: 'hidden' },
  thumb: { width: 96, height: 96, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  video: { width: '100%', maxWidth: 420, aspectRatio: 16 / 9, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  play: { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
  caption: { position: 'absolute', left: 8, right: 8, bottom: 7, color: '#F5F5F7', fontSize: 12, textAlign: 'center' },
});
