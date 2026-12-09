import { convertFileSrc, invoke } from '@tauri-apps/api/core';

/** Where a link written in a Markdown file leads. */
export type MarkdownLink =
  | { kind: 'web'; url: string }
  | { kind: 'mail'; url: string }
  | { kind: 'anchor'; slug: string }
  | { kind: 'file'; path: string };

/** Where an image `src` written in a Markdown file points. */
export type MarkdownImageTarget =
  | { kind: 'remote'; url: string }
  | { kind: 'local'; path: string };

export function headingSlug(text: string): string {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-');
}

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function normalizeResolvedPath(target: string, filePath: string): string {
  const isDrivePath = /^[a-z]:\//i.test(target);
  const folder = filePath.replace(/\\/g, '/').replace(/\/[^/]*$/, '');
  const joined = isDrivePath || target.startsWith('/') || !folder ? target : `${folder}/${target}`;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '..') {
      if (parts.length > 1 || (parts.length === 1 && parts[0] !== '' && !/^[a-z]:$/i.test(parts[0]))) {
        parts.pop();
      }
    } else if (part !== '.') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

/** Resolve `href` as written in the file at `filePath`; null for anything not worth opening. */
export function resolveMarkdownLink(href: string, filePath: string): MarkdownLink | null {
  const link = href.trim();
  if (!link) return null;
  if (link.startsWith('#')) return { kind: 'anchor', slug: decode(link.slice(1)).toLowerCase() };
  if (/^https?:\/\//i.test(link)) return { kind: 'web', url: link };
  if (/^www\./i.test(link)) return { kind: 'web', url: `https://${link}` };
  if (/^mailto:/i.test(link)) return { kind: 'mail', url: link };

  const target = decode(link.split(/[?#]/)[0]).replace(/\\/g, '/');
  const isDrivePath = /^[a-z]:\//i.test(target);
  // Any other scheme (javascript:, data:, file: …) is left alone.
  if (!target || (!isDrivePath && /^[a-z][a-z0-9+.-]*:/i.test(target))) return null;

  return { kind: 'file', path: normalizeResolvedPath(target, filePath) };
}

/**
 * Classify an image `src` written in the Markdown file at `filePath` into
 * either a directly loadable URL (`remote`) or a normalized local filesystem
 * path (`local`). Returns `null` for empty strings or unsupported schemes.
 */
export function resolveMarkdownImageTarget(
  src: string,
  filePath: string,
): MarkdownImageTarget | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^(?:https?:|data:|blob:|asset:|spacron-asset:)/i.test(trimmed)) {
    return { kind: 'remote', url: trimmed };
  }

  let rawTarget = trimmed;
  if (/^file:\/\//i.test(rawTarget)) {
    rawTarget = /^file:\/\/\/?[a-z]:[\\/]/i.test(rawTarget)
      ? rawTarget.replace(/^file:\/\/\/?/i, '')
      : /^file:\/\/localhost(\/.*)$/i.test(rawTarget)
        ? rawTarget.replace(/^file:\/\/localhost/i, '')
        : rawTarget.replace(/^file:\/\//i, '');
  }

  let target = decode(rawTarget.split(/[?#]/)[0]).replace(/\\/g, '/');
  if (/^\/[a-z]:\//i.test(target)) target = target.slice(1);
  const isDrivePath = /^[a-z]:\//i.test(target);
  if (!target || (!isDrivePath && /^[a-z][a-z0-9+.-]*:/i.test(target))) return null;

  return { kind: 'local', path: normalizeResolvedPath(target, filePath) };
}

/**
 * Resolve an image `src` written in the Markdown file at `filePath` into a URL
 * the webview can load. Remote/data/asset URLs pass through unchanged; local
 * relative, absolute, and `file://` paths are converted with `convertFileSrc`.
 */
export function resolveMarkdownImageSrc(
  src: string,
  filePath: string,
  convert: (path: string) => string = convertFileSrc,
): string {
  const target = resolveMarkdownImageTarget(src, filePath);
  if (!target) return src.trim() ? src.trim() : '';
  return target.kind === 'remote' ? target.url : convert(target.path);
}

const localImageUrlCache = new Map<string, Promise<string>>();
const resolvedImageUrlCache = new Map<string, string>();
const disallowedAssetDirs = new Set<string>();
let allowImagePreviewSupported = true;

function parentDirKey(path: string): string {
  const norm = path.replace(/\\/g, '/');
  const slash = norm.lastIndexOf('/');
  return (slash >= 0 ? norm.slice(0, slash) : norm).toLowerCase();
}

async function dataUrlToBlobUrl(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:') || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return dataUrl;
  }
  const comma = dataUrl.indexOf(',');
  if (comma > 0 && dataUrl.slice(0, comma).includes(';base64')) {
    try {
      const mime = dataUrl.slice(5, dataUrl.indexOf(';')) || 'image/png';
      const binary = atob(dataUrl.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch {
      // Fall through to fetch fallback below.
    }
  }
  try {
    const response = await fetch(dataUrl);
    return URL.createObjectURL(await response.blob());
  } catch {
    return dataUrl;
  }
}

// Decoded images kept alive so reopening a document shows them at once: the
// webview otherwise drops large decoded bitmaps once no element uses them.
const retainedImages = new Map<string, HTMLImageElement>();
const MAX_RETAINED_IMAGES = 60;

function retainDecodedImage(url: string): void {
  if (typeof Image === 'undefined' || retainedImages.has(url)) return;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  retainedImages.set(url, img);
  if (retainedImages.size > MAX_RETAINED_IMAGES) {
    const oldest = retainedImages.keys().next().value;
    if (oldest !== undefined) retainedImages.delete(oldest);
  }
  void img.decode?.().catch(() => {});
}

/**
 * Start loading and decoding every image a Markdown document references, so
 * they are already there when its Artifact view is shown. Safe to call often.
 */
export function prewarmMarkdownImages(markdown: string, filePath: string): void {
  const sources = new Set<string>();
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)) sources.add(m[1]);
  for (const m of markdown.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) sources.add(m[1]);
  for (const src of sources) {
    const target = resolveMarkdownImageTarget(src, filePath);
    if (!target) continue;
    if (target.kind === 'remote') {
      if (/^https?:/i.test(target.url)) retainDecodedImage(target.url);
    } else {
      void loadMarkdownImageSrc(target.path).catch(() => {});
    }
  }
}

/** Synchronously return a previously resolved URL for `localPath`, if cached. */
export function peekMarkdownImageSrc(localPath: string): string | null {
  return resolvedImageUrlCache.get(localPath) ?? null;
}

/**
 * Resolve a local filesystem image path into a webview-loadable URL.
 *
 * 1. Fast path: `chat_allow_image_preview` authorizes the image file on the
 *    daemon's `AssetScope` so Chromium streams raw bytes directly over
 *    `spacron-asset://` (no base64 encoding, no giant JSON payload).
 * 2. Fallback (if running an older daemon without `chat_allow_image_preview`):
 *    tries `fs_allow_media` (for workspace files, memoizing rejected external
 *    directories so siblings skip the failed RPC) and falls back to
 *    `chat_image_preview`, converting its `data:` URL into a lightweight `blob:`
 *    URL once.
 */
export function loadMarkdownImageSrc(localPath: string): Promise<string> {
  const ready = resolvedImageUrlCache.get(localPath);
  if (ready) return Promise.resolve(ready);

  const cached = localImageUrlCache.get(localPath);
  if (cached) return cached;

  const task = (async () => {
    if (allowImagePreviewSupported) {
      try {
        await invoke('chat_allow_image_preview', { path: localPath });
        const url = convertFileSrc(localPath);
        resolvedImageUrlCache.set(localPath, url);
        retainDecodedImage(url);
        return url;
      } catch (err) {
        const msg = String(err ?? '');
        if (/unknown\s+(?:rpc\s+)?command/i.test(msg)) {
          allowImagePreviewSupported = false;
        } else {
          // The command exists and explicitly rejected this path (missing file,
          // unsupported extension, or >15 MB) — no need for redundant fallback RPCs.
          throw err;
        }
      }
    }

    const dirKey = parentDirKey(localPath);
    if (!disallowedAssetDirs.has(dirKey)) {
      try {
        await invoke('fs_allow_media', { path: localPath });
        const url = convertFileSrc(localPath);
        resolvedImageUrlCache.set(localPath, url);
        retainDecodedImage(url);
        return url;
      } catch {
        disallowedAssetDirs.add(dirKey);
      }
    }

    const dataUrl = await invoke<string>('chat_image_preview', { path: localPath });
    const url = await dataUrlToBlobUrl(dataUrl);
    resolvedImageUrlCache.set(localPath, url);
    retainDecodedImage(url);
    return url;
  })().catch((err) => {
    localImageUrlCache.delete(localPath);
    throw err;
  });

  localImageUrlCache.set(localPath, task);
  return task;
}
