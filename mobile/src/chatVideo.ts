import { Directory, File, Paths } from 'expo-file-system';
import { base64Bytes, mediaName, type MediaLoad } from './chatMediaStore';

/** Videos kept on the phone, so a second play starts at once. */
const KEEP_BYTES = 300 * 1024 * 1024;

function makeRoom(folder: Directory, needed: number) {
  const files = folder.list().filter((entry): entry is File => entry instanceof File)
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
  let total = needed;
  for (const file of files) {
    total += file.size;
    if (total > KEEP_BYTES) file.delete();
  }
}

/**
 * Copies a chat's video from the desktop into the phone's cache and returns
 * where it is, or null when `wanted` said to stop.
 */
export async function downloadVideo(path: string, load: MediaLoad, wanted: () => boolean, onProgress: (part: number) => void): Promise<string | null> {
  let piece = await load(path, 0);
  if (!wanted()) return null;
  if (piece.kind !== 'video' || !piece.size) throw new Error('This video could not be read.');
  const { size, modified } = piece;
  const folder = new Directory(Paths.cache, 'chat-videos');
  folder.create({ intermediates: true, idempotent: true });
  const name = mediaName(path);
  const type = /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? 'mp4';
  const id = `${modified}-${size}-${name.replace(/\W+/g, '_').slice(0, 60)}`;
  const saved = new File(folder, `${id}.${type}`);
  if (saved.exists && saved.size === size) return saved.uri;
  makeRoom(folder, size);
  if (saved.exists) saved.delete();
  const partial = new File(folder, `${id}-${Date.now()}.part`);
  partial.create({ overwrite: true });
  const handle = partial.open();
  let done = 0;
  try {
    for (;;) {
      const bytes = base64Bytes(piece.data);
      if (!bytes.length) throw new Error('The video stopped arriving. Try again.');
      handle.writeBytes(bytes);
      done += bytes.length;
      onProgress(Math.min(done / size, 1));
      if (done >= size) break;
      piece = await load(path, done);
      if (!wanted()) return null;
      if (piece.kind !== 'video' || piece.size !== size || piece.modified !== modified) throw new Error('The video changed while it was loading. Try again.');
    }
    handle.close();
    partial.move(saved);
    return saved.uri;
  } finally {
    if (done < size) {
      try { handle.close(); } catch { /* Already closed. */ }
      if (partial.exists) partial.delete();
    }
  }
}
