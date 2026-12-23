/** Loading for the pictures a chat shows: a few at a time, each one once. */
export interface ChatMediaRef { path: string; kind: 'image' | 'video' }

/** Asks the desktop for one file, or one piece of a video. */
export type MediaLoad = (path: string, offset?: number) => Promise<
  { kind: 'image'; uri: string } | { kind: 'video'; size: number; modified: number; data: string }>;

const AT_ONCE = 3;
/** Loaded pictures kept in memory, as characters of data. */
const KEEP = 24_000_000;

export const mediaName = (path: string): string => path.replace(/[?#].*$/, '').split(/[\\/]/).pop() || path;

/** Runs at most `limit` jobs together, in order. */
export function queue(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>(next => waiting.push(next));
    else running += 1;
    try { return await job(); } finally {
      const next = waiting.shift();
      // The slot passes straight on, so no newcomer can take it first.
      if (next) next(); else running -= 1;
    }
  };
}

/** Keeps loaded pictures up to `keep` characters, dropping the ones unused longest. */
export function pictureStore(keep = KEEP, limit = AT_ONCE) {
  const loaded = new Map<string, string>();
  const loading = new Map<string, Promise<string | null>>();
  const missing = new Set<string>();
  const run = queue(limit);
  let size = 0;
  return {
    peek: (key: string): string | null => loaded.get(key) ?? null,
    get(key: string, path: string, load: MediaLoad): Promise<string | null> {
      const have = loaded.get(key);
      if (have) {
        loaded.delete(key);
        loaded.set(key, have);
        return Promise.resolve(have);
      }
      if (missing.has(key)) return Promise.resolve(null);
      const before = loading.get(key);
      if (before) return before;
      const asked = run(() => load(path)).then(result => {
        if (result.kind !== 'image') return null;
        loaded.set(key, result.uri);
        size += result.uri.length;
        for (const [old, uri] of loaded) {
          if (size <= keep || old === key) break;
          loaded.delete(old);
          size -= uri.length;
        }
        return result.uri;
      }, (error: unknown) => {
        // A lost connection is worth another try; a missing file is not.
        if (!/^(?:offline|timeout|closed|connect)/i.test(error instanceof Error ? error.message : '')) missing.add(key);
        return null;
      }).finally(() => loading.delete(key));
      loading.set(key, asked);
      return asked;
    },
  };
}

export function base64Bytes(data: string): Uint8Array {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}
