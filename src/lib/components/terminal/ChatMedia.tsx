import { useEffect, useState } from 'react';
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
async function mediaSource(ref: ChatMediaRef, root: string | null): Promise<string | null> {
  if (/^https:/i.test(ref.path)) return ref.path;
  for (const path of mediaCandidates(root, ref.path)) {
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

function MediaTile({ media, root, onOpenImage }: { media: ChatMediaRef; root: string | null; onOpenImage: (images: string[], index: number) => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const { path, kind } = media;
  useEffect(() => {
    let cancelled = false;
    let made: string | null = null;
    const release = () => { if (made?.startsWith('blob:')) URL.revokeObjectURL(made); };
    setSrc(null);
    void mediaSource({ path, kind }, root).then((found) => {
      made = found;
      if (cancelled) release();
      else setSrc(found);
    });
    return () => { cancelled = true; release(); };
  }, [path, kind, root]);
  // A file that is gone, or that a reply only mentioned, shows nothing.
  if (!src) return null;
  const name = nameOf(path);
  if (kind === 'video') {
    return <video className="chat-media-item" src={src} title={name} aria-label={name} controls preload="metadata" playsInline onError={() => setSrc(null)} />;
  }
  return (
    <button type="button" className="chat-media-item" title={name} aria-label={`Open ${name}`} onClick={() => onOpenImage([src], 0)}>
      <img src={src} alt={name} onError={() => setSrc(null)} />
    </button>
  );
}

/** The pictures and videos a turn made. */
export default function ChatMedia({ media, root, onOpenImage }: { media: ChatMediaRef[]; root: string | null; onOpenImage: (images: string[], index: number) => void }) {
  return (
    <div className="chat-media" data-many={media.length > 1 || undefined}>
      {media.map((ref) => <MediaTile key={ref.path} media={ref} root={root} onOpenImage={onOpenImage} />)}
    </div>
  );
}
