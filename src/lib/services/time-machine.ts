/**
 * Local Time Machine: snapshots of project text files stored in app-private
 * state, with restore and preview support. Zero model or network calls.
 *
 * Snapshots are bounded (file count, per-file size, total size) and stored as
 * app-private JSON payloads outside the repository, so they never show up in
 * git status. Only text files are captured; generated/vendor directories are
 * skipped.
 */
import { backendInvoke } from '$lib/services/backend';

export const TIMEMACHINE_INDEX_KEY = 'timemachine.json' as const;
export const TIMEMACHINE_MAX_SNAPSHOTS = 20;
export const TIMEMACHINE_MAX_FILES = 150;
export const TIMEMACHINE_MAX_FILE_BYTES = 256 * 1024;
export const TIMEMACHINE_MAX_TOTAL_BYTES = 2 * 1024 * 1024;

export const TIME_MACHINE_SKIP_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.spacron',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '.turbo',
  '.cache',
  '.pytest_cache',
  '.mypy_cache',
]);

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'pdf',
  'zip',
  'gz',
  'tgz',
  'tar',
  '7z',
  'rar',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'mp3',
  'mp4',
  'mov',
  'avi',
  'wav',
  'ogg',
  'wasm',
  'class',
  'jar',
  'pyc',
  'sqlite',
  'db',
]);

export interface TimeMachineSnapshotMeta {
  id: string;
  label: string;
  createdAt: number;
  source: 'manual' | 'auto';
  fileCount: number;
  totalBytes: number;
  /** True when some files were skipped because a capture limit was hit. */
  truncated: boolean;
  skippedFiles?: number;
}

export interface TimeMachineIndex {
  snapshots: TimeMachineSnapshotMeta[];
}

export interface TimeMachineSnapshot extends TimeMachineSnapshotMeta {
  files: Record<string, string>;
}

export interface ProjectTreeFile {
  /** Path relative to the project root, using forward slashes. */
  path: string;
  absolutePath: string;
  size: number;
  modified: string;
}

interface FsDirEntry {
  name: string;
  path?: string;
  is_dir?: boolean;
  type?: string;
  size?: number;
  modified?: string | number;
}

export function snapshotStateKey(id: string): `timemachine-snap-${string}.json` {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '');
  return `timemachine-snap-${safe}.json`;
}

export function joinPath(root: string, rel: string): string {
  const base = root.replace(/[\\/]+$/, '');
  const clean = rel.replace(/^[\\/]+/, '').replace(/\\/g, '/');
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${base}${sep}${clean.replace(/\//g, sep)}`;
}

export function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLowerCase() : '';
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function parseTimeMachineIndex(raw: string | null): TimeMachineIndex {
  const parsed = parseJson<Partial<TimeMachineIndex>>(raw);
  if (!parsed || !Array.isArray(parsed.snapshots)) return { snapshots: [] };
  const snapshots = parsed.snapshots
    .filter((item): item is TimeMachineSnapshotMeta =>
      Boolean(item && typeof item.id === 'string' && typeof item.createdAt === 'number'),
    )
    .map((item) => ({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : 'Snapshot',
      createdAt: item.createdAt,
      source: (item.source === 'auto' ? 'auto' : 'manual') as TimeMachineSnapshotMeta['source'],
      fileCount: Number(item.fileCount) || 0,
      totalBytes: Number(item.totalBytes) || 0,
      truncated: item.truncated === true,
      ...(typeof item.skippedFiles === 'number' ? { skippedFiles: item.skippedFiles } : {}),
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
  return { snapshots };
}

export function parseTimeMachineSnapshot(raw: string | null): TimeMachineSnapshot | null {
  const parsed = parseJson<Partial<TimeMachineSnapshot>>(raw);
  if (!parsed || typeof parsed.id !== 'string' || !parsed.files || typeof parsed.files !== 'object') {
    return null;
  }
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(parsed.files)) {
    if (typeof content === 'string') files[path] = content;
  }
  return {
    id: parsed.id,
    label: typeof parsed.label === 'string' ? parsed.label : 'Snapshot',
    createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
    source: parsed.source === 'auto' ? 'auto' : 'manual',
    fileCount: Object.keys(files).length,
    totalBytes: typeof parsed.totalBytes === 'number' ? parsed.totalBytes : 0,
    truncated: parsed.truncated === true,
    ...(typeof parsed.skippedFiles === 'number' ? { skippedFiles: parsed.skippedFiles } : {}),
    files,
  };
}

/**
 * Walk the project tree through the workspace-confined backend. Skips
 * dependency/build/vendor directories and is bounded so a huge repository can't
 * hang the UI.
 */
export async function listProjectTree(
  rootPath: string,
  opts?: { maxFiles?: number; skipDirs?: ReadonlySet<string> },
): Promise<ProjectTreeFile[]> {
  const maxFiles = opts?.maxFiles ?? 20000;
  const skipDirs = opts?.skipDirs ?? TIME_MACHINE_SKIP_DIRS;
  const out: ProjectTreeFile[] = [];
  const queue: Array<{ abs: string; rel: string; depth: number }> = [
    { abs: rootPath, rel: '', depth: 0 },
  ];
  while (queue.length > 0 && out.length < maxFiles) {
    const dir = queue.shift()!;
    if (dir.depth > 24) continue;
    let entries: FsDirEntry[] = [];
    try {
      entries = await backendInvoke<FsDirEntry[]>('fs_read_dir', { path: dir.abs });
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string') continue;
      const isDir = typeof entry.is_dir === 'boolean' ? entry.is_dir : entry.type === 'dir';
      if (isDir) {
        if (skipDirs.has(entry.name)) continue;
        const rel = dir.rel ? `${dir.rel}/${entry.name}` : entry.name;
        queue.push({ abs: joinPath(dir.abs, entry.name), rel, depth: dir.depth + 1 });
        continue;
      }
      const rel = dir.rel ? `${dir.rel}/${entry.name}` : entry.name;
      out.push({
        path: rel,
        absolutePath: typeof entry.path === 'string' && entry.path ? entry.path : joinPath(dir.abs, entry.name),
        size: typeof entry.size === 'number' ? entry.size : 0,
        modified: entry.modified == null ? '' : String(entry.modified),
      });
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

export interface SnapshotCaptureLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface SnapshotCaptureResult {
  files: Record<string, string>;
  totalBytes: number;
  truncated: boolean;
  skippedFiles: number;
  scannedFiles: number;
}

/** Capture bounded project text files into an in-memory map for a snapshot. */
export async function collectSnapshotFiles(
  rootPath: string,
  limits: SnapshotCaptureLimits = {},
): Promise<SnapshotCaptureResult> {
  const maxFiles = limits.maxFiles ?? TIMEMACHINE_MAX_FILES;
  const maxFileBytes = limits.maxFileBytes ?? TIMEMACHINE_MAX_FILE_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? TIMEMACHINE_MAX_TOTAL_BYTES;
  const tree = await listProjectTree(rootPath, { maxFiles: Math.max(maxFiles * 8, 500) });
  const files: Record<string, string> = {};
  let totalBytes = 0;
  let truncated = false;
  let skippedFiles = 0;

  for (const file of tree) {
    if (BINARY_EXTENSIONS.has(extensionOf(file.path))) {
      skippedFiles += 1;
      continue;
    }
    if (file.size > maxFileBytes) {
      truncated = true;
      skippedFiles += 1;
      continue;
    }
    if (Object.keys(files).length >= maxFiles || totalBytes + file.size > maxTotalBytes) {
      truncated = true;
      break;
    }
    try {
      const content = await backendInvoke<string>('fs_read_file', { path: file.absolutePath });
      if (typeof content !== 'string') continue;
      if (content.includes('\0')) {
        skippedFiles += 1;
        continue;
      }
      files[file.path] = content;
      totalBytes += content.length;
    } catch {
      skippedFiles += 1;
    }
  }
  return { files, totalBytes, truncated, skippedFiles, scannedFiles: tree.length };
}

export async function readProjectFiles(
  rootPath: string,
  paths: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const path of paths) {
    try {
      const content = await backendInvoke<string>('fs_read_file', { path: joinPath(rootPath, path) });
      if (typeof content === 'string') out[path] = content;
    } catch {
      // Missing file: simply absent from the current map.
    }
  }
  return out;
}

export type SnapshotDiffKind = 'added' | 'removed' | 'changed' | 'unchanged';

export interface SnapshotDiffEntry {
  path: string;
  /** `added`: created since the snapshot; `removed`: deleted since; `changed`: edited since. */
  kind: SnapshotDiffKind;
  beforeBytes: number;
  afterBytes: number;
}

export interface SnapshotDiff {
  entries: SnapshotDiffEntry[];
  added: SnapshotDiffEntry[];
  removed: SnapshotDiffEntry[];
  changed: SnapshotDiffEntry[];
  unchanged: SnapshotDiffEntry[];
}

/**
 * Compare a snapshot's files against the current project files. Pure and local.
 * `kind` is from the perspective of the current project relative to the snapshot.
 */
export function diffSnapshotFiles(
  snapshotFiles: Record<string, string>,
  currentFiles: Record<string, string>,
): SnapshotDiff {
  const paths = new Set([...Object.keys(snapshotFiles), ...Object.keys(currentFiles)]);
  const entries: SnapshotDiffEntry[] = [];
  for (const path of Array.from(paths).sort()) {
    const before = snapshotFiles[path];
    const after = currentFiles[path];
    const beforeBytes = typeof before === 'string' ? before.length : 0;
    const afterBytes = typeof after === 'string' ? after.length : 0;
    let kind: SnapshotDiffKind;
    if (before === undefined && after !== undefined) kind = 'added';
    else if (before !== undefined && after === undefined) kind = 'removed';
    else if (before !== after) kind = 'changed';
    else kind = 'unchanged';
    entries.push({ path, kind, beforeBytes, afterBytes });
  }
  return {
    entries,
    added: entries.filter((entry) => entry.kind === 'added'),
    removed: entries.filter((entry) => entry.kind === 'removed'),
    changed: entries.filter((entry) => entry.kind === 'changed'),
    unchanged: entries.filter((entry) => entry.kind === 'unchanged'),
  };
}

export interface SnapshotRestoreResult {
  written: string[];
  deleted: string[];
  unchanged: number;
  addedSince: string[];
}

/**
 * Restore a snapshot's files. Overwrites files changed since the snapshot and
 * recreates deleted ones. Files created since the snapshot are left alone unless
 * `removeAdded` is explicitly true (the UI asks separately).
 */
export async function restoreSnapshotFiles(
  rootPath: string,
  snapshot: Pick<TimeMachineSnapshot, 'files'>,
  opts: { removeAdded?: boolean } = {},
): Promise<SnapshotRestoreResult> {
  const snapshotPaths = Object.keys(snapshot.files);
  const current = await readProjectFiles(rootPath, snapshotPaths);
  const diff = diffSnapshotFiles(snapshot.files, current);
  const tree = await listProjectTree(rootPath, { maxFiles: 5000 });
  const snapshotSet = new Set(snapshotPaths);
  const addedSince = tree.map((file) => file.path).filter((path) => !snapshotSet.has(path));

  const toWrite = [...diff.changed, ...diff.removed].map((entry) => entry.path);
  for (const path of toWrite) {
    await backendInvoke('fs_write_file', {
      path: joinPath(rootPath, path),
      content: snapshot.files[path],
    });
  }
  const deleted: string[] = [];
  if (opts.removeAdded) {
    for (const path of addedSince) {
      try {
        await backendInvoke('fs_delete', { path: joinPath(rootPath, path) });
        deleted.push(path);
      } catch {
        // Best effort: a file that vanished or is locked is reported as not deleted.
      }
    }
  }
  return {
    written: toWrite,
    deleted,
    unchanged: diff.unchanged.length,
    addedSince,
  };
}
