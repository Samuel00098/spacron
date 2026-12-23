import { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { loadViewerFile } from '$lib/stores/editor';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { resolveChatFilePath } from '$lib/services/chat-markdown-links';
import type { ChatMediaRef } from '$lib/services/chat-media';
import './ChatMedia.css';

const nameOf = (path: string) => path.replace(/[?#].*$/, '').split(/[\\/]/).pop() ?? path;

/** Where the file can be: as written, or in the folder the media tools save to. */
export function mediaCandidates(root: string | null, path: string): string[] {
  const candidates = [resolveChatFilePath(root, path)];
  if (root && !/^(?:[a-z]:|file:|~|[\\/])/i.test(path) && !/^(?:\.[\\/])?generations[\\/]/.test(path)) {
    candidates.push(resolveChatFilePath(root, `generations/${path}`));
  }
  return candidates;
}

/** A source the webview can load, or null when the file cannot be read. */
async function mediaSource(ref: ChatMediaRef, roots: (string | null)[]): Promise<string | null> {
  if (/^https:/i.test(ref.path)) return ref.path;
  for (const path of new Set(roots.flatMap((root) => mediaCandidates(root, ref.path)))) {
    try {
      if (ref.kind === 'image' && !get(remoteTarget)) return await invoke<string>('chat_image_preview', { path });
      const file = await loadViewerFile(path);
      if (file.imageSrc) return file.imageSrc;
    } catch { /* Try the next place. */ }
    // A chat outside every project: only its generations folder can be opened up.
    const folder = /^(.*)[\\/]generations[\\/][^\\/]+$/.exec(path)?.[1];
    if (ref.kind === 'video' && folder && !get(remoteTarget)) {
      try {
        await invoke('allow_generations_dir', { projectRoot: folder });
        return convertFileSrc(path);
      } catch { /* Try the next place. */ }
    }
  }
  return null;
}

const release = (src: string | null) => { if (src?.startsWith('blob:')) URL.revokeObjectURL(src); };

/** Loads each file once and keeps it until the view goes away. */
function useMediaSources(media: ChatMediaRef[], root: string | null, alsoIn: string | null) {
  const [sources, setSources] = useState<Record<string, string | null>>({});
  const asked = useRef(new Map<string, Promise<string | null>>());
  const shown = useRef(true);
  const keyOf = useCallback((ref: ChatMediaRef) => `${root ?? ''}|${alsoIn ?? ''}|${ref.path}`, [root, alsoIn]);
  const load = useCallback((ref: ChatMediaRef) => {
    const key = keyOf(ref);
    const before = asked.current.get(key);
    if (before) return before;
    const loading = mediaSource(ref, alsoIn ? [root, alsoIn] : [root]).then((src) => {
      if (!shown.current) { release(src); return null; }
      setSources((current) => ({ ...current, [key]: src }));
      return src;
    });
    asked.current.set(key, loading);
    return loading;
  }, [keyOf, root, alsoIn]);
  useEffect(() => {
    const loads = asked.current;
    shown.current = true;
    return () => {
      shown.current = false;
      for (const loading of loads.values()) void loading.then(release);
      loads.clear();
    };
  }, []);
  const wanted = media.map(keyOf).join('\n');
  useEffect(() => { for (const ref of media) void load(ref); }, [wanted, load]);
  return {
    load,
    sourceOf: (ref: ChatMediaRef) => sources[keyOf(ref)] ?? null,
    drop: (ref: ChatMediaRef) => setSources((current) => ({ ...current, [keyOf(ref)]: null })),
  };
}

interface MediaProps {
  media: ChatMediaRef[];
  root: string | null;
  /** A second folder a path may start from. */
  alsoIn?: string | null;
  onOpenImage: (images: string[], index: number) => void;
}

const PlayMark = () => (
  <span className="chat-media-play" aria-hidden="true">
    <svg viewBox="0 0 12 12"><path d="M4 2.6v6.8L9.6 6z" fill="currentColor" /></svg>
  </span>
);

/** How many small ones show before the rest wait behind "+N". */
const THUMBS = 6;

/** The pictures and videos a turn made: one at a readable size, several as small squares. */
export default function ChatMedia({ media, root, alsoIn = null, onOpenImage }: MediaProps) {
  const { sourceOf, drop } = useMediaSources(media, root, alsoIn);
  const [all, setAll] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  // A file that is gone, or that a reply only mentioned, shows nothing.
  const ready = media.flatMap((ref) => {
    const src = sourceOf(ref);
    return src ? [{ ref, src, name: nameOf(ref.path) }] : [];
  });
  if (!ready.length) return null;
  const images = ready.filter(({ ref }) => ref.kind === 'image').map(({ src }) => src);
  const open = (src: string) => onOpenImage(images, images.indexOf(src));

  if (ready.length === 1) {
    const [{ ref, src, name }] = ready;
    return (
      <div className="chat-media">
        {ref.kind === 'video'
          ? <video className="chat-media-item" src={src} title={name} aria-label={name} controls preload="metadata" playsInline onError={() => drop(ref)} />
          : (
            <button type="button" className="chat-media-item" title={name} aria-label={`Open ${name}`} onClick={() => open(src)}>
              <img src={src} alt={name} onError={() => drop(ref)} />
            </button>
          )}
      </div>
    );
  }

  const tiles = all || ready.length <= THUMBS ? ready : ready.slice(0, THUMBS - 1);
  const video = ready.find(({ ref }) => ref.path === playing);
  return (
    <div className="chat-media" data-many>
      {tiles.map(({ ref, src, name }) => (ref.kind === 'video' ? (
        <button key={ref.path} type="button" className="chat-media-thumb" title={name} aria-label={`Play ${name}`} aria-expanded={playing === ref.path} onClick={() => setPlaying((now) => (now === ref.path ? null : ref.path))}>
          <video src={src} preload="metadata" muted playsInline tabIndex={-1} onError={() => drop(ref)} />
          <PlayMark />
        </button>
      ) : (
        <button key={ref.path} type="button" className="chat-media-thumb" title={name} aria-label={`Open ${name}`} onClick={() => open(src)}>
          <img src={src} alt={name} onError={() => drop(ref)} />
        </button>
      )))}
      {tiles.length < ready.length && (
        <button type="button" className="chat-media-thumb more" aria-label={`Show ${ready.length - tiles.length} more`} onClick={() => setAll(true)}>
          +{ready.length - tiles.length}
        </button>
      )}
      {video && <video key={video.src} className="chat-media-item" src={video.src} title={video.name} aria-label={video.name} controls autoPlay playsInline />}
    </div>
  );
}

/** How many sit beside an activity line. */
const STACKED = 3;

/** The pictures and videos some steps used, tiny, beside the words that describe them. */
export function MediaStack({ media, root, alsoIn = null, onOpenImage, onOpenFile }: MediaProps & { onOpenFile: (path: string) => void }) {
  // Only the ones on show load up front: a long run can read dozens.
  const front = media.slice(0, STACKED);
  const { load, sourceOf, drop } = useMediaSources(front, root, alsoIn);
  const rest = media.length - front.length;
  const open = async (target: ChatMediaRef) => {
    if (target.kind === 'video') { onOpenFile(target.path); return; }
    const pictures = media.filter((ref) => ref.kind === 'image');
    const loaded = await Promise.all(pictures.map(load));
    const at = loaded[pictures.indexOf(target)];
    const images = loaded.filter((src): src is string => Boolean(src));
    if (images.length) onOpenImage(images, at ? images.indexOf(at) : 0);
  };
  const ready = front.filter((ref) => sourceOf(ref));
  if (!ready.length) return null;
  return (
    <span className="chat-media-stack">
      {ready.map((ref) => {
        const src = sourceOf(ref)!;
        const name = nameOf(ref.path);
        return (
          <button key={ref.path} type="button" title={name} aria-label={`Open ${name}`} onClick={() => void open(ref)}>
            {ref.kind === 'video'
              ? <><video src={src} preload="metadata" muted playsInline tabIndex={-1} onError={() => drop(ref)} /><PlayMark /></>
              : <img src={src} alt="" onError={() => drop(ref)} />}
          </button>
        );
      })}
      {rest > 0 && <button type="button" className="more" aria-label={`Open ${rest} more`} onClick={() => void open(media[STACKED])}>+{rest}</button>}
    </span>
  );
}
