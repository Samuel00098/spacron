/** Loads a picture or a piece of a video from a chat for the phone. */
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { mediaCandidates, mediaKind } from './chat-media';

export type PhoneMedia =
  | { kind: 'image'; uri: string }
  | { kind: 'video'; size: number; modified: number; data: string };

/** Longest side of a picture sent to a phone; sharp when zoomed, small to send. */
const MAX_SIDE = 1600;
/** A file this small goes as it is, when the phone can show its format. */
const SEND_AS_IS = 400_000;
const MAX_GIF = 6_000_000;
const VIDEO_CHUNK = 768 * 1024;

async function phoneImage(src: string): Promise<string> {
  const gif = src.startsWith('data:image/gif');
  if (src.length <= (gif ? MAX_GIF : SEND_AS_IS) && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(src)) return src;
  const image = new Image();
  image.src = src;
  await image.decode();
  // An SVG may name no size of its own.
  const width = image.naturalWidth || 800;
  const height = image.naturalHeight || 600;
  const scale = Math.min(MAX_SIDE / Math.max(width, height), 1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This picture could not be prepared.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/webp', 0.86);
}

async function readImage(path: string): Promise<string> {
  if (!get(remoteTarget)) return phoneImage(await invoke<string>('chat_image_preview', { path }));
  const { loadViewerFile, revokeEditorAsset } = await import('$lib/stores/editor');
  const file = await loadViewerFile(path);
  try {
    if (file.kind !== 'image' || !file.imageSrc) throw new Error('Not a picture.');
    return await phoneImage(file.imageSrc);
  } finally {
    revokeEditorAsset(file);
  }
}

/** `path` as the chat wrote it; the caller has checked that the chat shows it. */
export async function phoneChatMedia(root: string | null, path: string, offset = 0): Promise<PhoneMedia> {
  let plain = path;
  try { plain = decodeURI(path); } catch { /* A name with a bare % sign. */ }
  const video = mediaKind(path) === 'video';
  if (video && get(remoteTarget)) throw new Error('Open this video on your computer.');
  let problem: unknown;
  for (const candidate of new Set([path, plain].flatMap((name) => mediaCandidates(root, name)))) {
    try {
      if (!video) return { kind: 'image', uri: await readImage(candidate) };
      const part = await invoke<{ size: number; modified: number; data: string }>('chat_video_chunk', { path: candidate, offset, length: VIDEO_CHUNK });
      return { kind: 'video', ...part };
    } catch (error) {
      // Keep the first: it is about the path the chat names.
      problem ??= error;
    }
  }
  throw problem instanceof Error ? problem : new Error(String(problem ?? 'This file could not be read.'));
}
