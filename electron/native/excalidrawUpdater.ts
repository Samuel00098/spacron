import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

declare const __BUNDLED_EXCALIDRAW_VERSION__: string | undefined;

export const EXCALIDRAW_BUNDLE_PROTOCOL_VERSION = 1;
export const EXCALIDRAW_BUNDLE_SCHEME = 'spacron-excalidraw';
export const EXCALIDRAW_BUNDLE_ORIGIN = `${EXCALIDRAW_BUNDLE_SCHEME}://bundle`;

export const DEFAULT_EXCALIDRAW_MANIFEST_URL =
  'https://github.com/Samuel00098/spacron-releases/releases/download/excalidraw-latest/manifest.json';

const MAX_ARCHIVE_BYTES = 40 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 120 * 1024 * 1024;
const MAX_EXTRACTED_FILES = 2000;
const MANIFEST_TIMEOUT_MS = 10_000;
const ARCHIVE_TIMEOUT_MS = 60_000;

export interface ExcalidrawBundleManifest {
  version: string;
  protocolVersion: number;
  assetName: string;
  sha256: string;
  size?: number;
  builtAt?: string;
}

export interface ExcalidrawRuntimeStatus {
  bundledVersion: string;
  activeVersion: string | null;
  bundleUrl: string | null;
  latestKnownVersion: string | null;
  lastCheckedAt: number;
}

export interface ExcalidrawUpdateResult extends ExcalidrawRuntimeStatus {
  updated: boolean;
  error?: string;
}

interface ActiveBundleRecord {
  version: string;
  protocolVersion: number;
  installedAt: number;
}

interface FailedBundleRecord {
  versions: string[];
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemver(input: string): ParsedSemver | null {
  const cleaned = input.trim().replace(/^v/, '').split('+')[0];
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Strict semver ordering: returns >0 if a > b, <0 if a < b, 0 if equal.
 * Unparseable inputs return 0 so they never trigger an unintended upgrade.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function isSafeVersionSlug(version: string): boolean {
  return parseSemver(version) !== null && /^[0-9A-Za-z._-]+$/.test(version);
}

function isSafeAssetName(name: string): boolean {
  return /^[0-9A-Za-z._-]+\.tar\.gz$/.test(name) && !name.includes('..');
}

function parseManifest(raw: unknown): ExcalidrawBundleManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim() : '';
  const protocolVersion = typeof record.protocolVersion === 'number' ? record.protocolVersion : NaN;
  const assetName = typeof record.assetName === 'string' ? record.assetName.trim() : '';
  const sha256 = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : '';
  if (!isSafeVersionSlug(version)) return null;
  if (!Number.isInteger(protocolVersion) || protocolVersion <= 0) return null;
  if (!isSafeAssetName(assetName)) return null;
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
  return {
    version,
    protocolVersion,
    assetName,
    sha256,
    size: typeof record.size === 'number' ? record.size : undefined,
    builtAt: typeof record.builtAt === 'string' ? record.builtAt : undefined,
  };
}

function readTarString(buf: Buffer, start: number, length: number): string {
  let end = start;
  const max = start + length;
  while (end < max && buf[end] !== 0) end++;
  return buf.subarray(start, end).toString('utf8');
}

function parseTarOctal(buf: Buffer, start: number, length: number): number {
  const str = readTarString(buf, start, length).trim();
  if (!str) return 0;
  const parsed = parseInt(str, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : -1;
}

function sanitizeArchivePath(entryPath: string): string | null {
  const normalized = entryPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }
  const parts = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (parts.length === 0) return null;
  for (const part of parts) {
    if (part === '..' || part.includes('\0')) return null;
  }
  return parts.join('/');
}

/**
 * Pure-Node safe POSIX ustar `.tar.gz` extractor. Rejects path traversal,
 * symlinks, hard links, and oversized archives.
 */
export function extractTarGzSafe(archive: Buffer, destDir: string): void {
  if (archive.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error(`Excalidraw archive exceeds ${MAX_ARCHIVE_BYTES} bytes`);
  }
  const tar = zlib.gunzipSync(archive, { maxOutputLength: MAX_EXTRACTED_BYTES + 1024 * 1024 });
  fs.mkdirSync(destDir, { recursive: true });
  const resolvedDest = path.resolve(destDir);

  let offset = 0;
  let fileCount = 0;
  let extractedBytes = 0;
  let pendingLongName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    // Two consecutive zero blocks mark end of archive.
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const size = parseTarOctal(header, 124, 12);
    if (size < 0) throw new Error('Invalid tar entry size');

    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = null;

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error('Truncated tar archive');
    }
    const content = tar.subarray(dataStart, dataEnd);
    const blocks = Math.ceil(size / 512);
    offset = dataStart + blocks * 512;

    if (typeFlag === 'L') {
      // GNU LongLink path for next entry.
      pendingLongName = content.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeFlag === 'x' || typeFlag === 'g') {
      // PAX extended header: extract `path=` if present.
      const text = content.toString('utf8');
      for (const line of text.split('\n')) {
        const space = line.indexOf(' ');
        if (space <= 0) continue;
        const kv = line.slice(space + 1);
        if (kv.startsWith('path=')) {
          pendingLongName = kv.slice(5);
        }
      }
      continue;
    }

    if (typeFlag === '5') {
      const safeRel = sanitizeArchivePath(fullName);
      if (!safeRel) continue;
      const target = path.resolve(resolvedDest, safeRel);
      if (!target.startsWith(resolvedDest + path.sep)) {
        throw new Error(`Unsafe directory path in archive: ${fullName}`);
      }
      fs.mkdirSync(target, { recursive: true });
      continue;
    }

    if (typeFlag !== '0') {
      throw new Error(`Unsupported tar entry type '${typeFlag}' for ${fullName}`);
    }

    const safeRel = sanitizeArchivePath(fullName);
    if (!safeRel) {
      throw new Error(`Unsafe file path in archive: ${fullName}`);
    }

    fileCount += 1;
    extractedBytes += size;
    if (fileCount > MAX_EXTRACTED_FILES) {
      throw new Error(`Archive exceeds ${MAX_EXTRACTED_FILES} files`);
    }
    if (extractedBytes > MAX_EXTRACTED_BYTES) {
      throw new Error(`Archive extracted size exceeds ${MAX_EXTRACTED_BYTES} bytes`);
    }

    const target = path.resolve(resolvedDest, safeRel);
    if (!target.startsWith(resolvedDest + path.sep)) {
      throw new Error(`Path traversal rejected: ${fullName}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

export function resolveBundledExcalidrawVersion(): string {
  if (typeof __BUNDLED_EXCALIDRAW_VERSION__ === 'string' && parseSemver(__BUNDLED_EXCALIDRAW_VERSION__)) {
    return __BUNDLED_EXCALIDRAW_VERSION__;
  }
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const spec = pkg.dependencies?.['@excalidraw/excalidraw'] ?? '';
    const stripped = spec.replace(/^[\^~>=<\s]+/, '');
    if (parseSemver(stripped)) return stripped;
  } catch {
    // Fallback below.
  }
  return '0.18.1';
}

export interface ExcalidrawUpdaterOptions {
  storageDir: string;
  bundledVersion: string;
  manifestUrl?: string;
  fetchImpl?: typeof fetch;
  onUpdated?: (status: ExcalidrawRuntimeStatus) => void;
}

export class ExcalidrawUpdater {
  private readonly storageDir: string;
  private readonly versionsDir: string;
  private readonly activeFile: string;
  private readonly failedFile: string;
  private readonly bundledVersion: string;
  private readonly manifestUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onUpdated?: (status: ExcalidrawRuntimeStatus) => void;

  private inFlight: Promise<ExcalidrawUpdateResult> | null = null;
  private lastCheckedAt = 0;
  private latestKnownVersion: string | null = null;

  constructor(options: ExcalidrawUpdaterOptions) {
    this.storageDir = path.resolve(options.storageDir);
    this.versionsDir = path.join(this.storageDir, 'versions');
    this.activeFile = path.join(this.storageDir, 'active.json');
    this.failedFile = path.join(this.storageDir, 'failed.json');
    this.bundledVersion = options.bundledVersion;
    this.manifestUrl = options.manifestUrl || DEFAULT_EXCALIDRAW_MANIFEST_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.onUpdated = options.onUpdated;
  }

  private readFailedVersions(): Set<string> {
    try {
      if (!fs.existsSync(this.failedFile)) return new Set();
      const parsed = JSON.parse(fs.readFileSync(this.failedFile, 'utf8')) as Partial<FailedBundleRecord>;
      return new Set(Array.isArray(parsed.versions) ? parsed.versions.filter((v): v is string => typeof v === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private writeFailedVersions(versions: Set<string>): void {
    fs.mkdirSync(this.storageDir, { recursive: true });
    const tmp = `${this.failedFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ versions: Array.from(versions).slice(-20) }, null, 2));
    fs.renameSync(tmp, this.failedFile);
  }

  private readActiveRecord(): ActiveBundleRecord | null {
    try {
      if (!fs.existsSync(this.activeFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.activeFile, 'utf8')) as Partial<ActiveBundleRecord>;
      if (
        typeof parsed.version !== 'string' ||
        !isSafeVersionSlug(parsed.version) ||
        parsed.protocolVersion !== EXCALIDRAW_BUNDLE_PROTOCOL_VERSION
      ) {
        return null;
      }
      if (this.readFailedVersions().has(parsed.version)) return null;
      // Only activate a downloaded bundle if it is strictly newer than the built-in version.
      if (compareSemver(parsed.version, this.bundledVersion) <= 0) return null;
      const indexFile = path.join(this.versionsDir, parsed.version, 'index.html');
      if (!fs.existsSync(indexFile)) return null;
      return {
        version: parsed.version,
        protocolVersion: parsed.protocolVersion,
        installedAt: typeof parsed.installedAt === 'number' ? parsed.installedAt : 0,
      };
    } catch {
      return null;
    }
  }

  private writeActiveRecord(record: ActiveBundleRecord): void {
    fs.mkdirSync(this.storageDir, { recursive: true });
    const tmp = `${this.activeFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
    fs.renameSync(tmp, this.activeFile);
  }

  getStatus(): ExcalidrawRuntimeStatus {
    const active = this.readActiveRecord();
    return {
      bundledVersion: this.bundledVersion,
      activeVersion: active ? active.version : null,
      bundleUrl: active
        ? `${EXCALIDRAW_BUNDLE_ORIGIN}/index.html?v=${encodeURIComponent(active.version)}`
        : null,
      latestKnownVersion: this.latestKnownVersion,
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  /**
   * Resolve a path requested from `spacron-excalidraw://bundle/...` strictly
   * inside the currently active downloaded bundle directory.
   */
  resolveBundleFile(requestPathname: string): string | null {
    const active = this.readActiveRecord();
    if (!active) return null;
    const activeRoot = path.resolve(this.versionsDir, active.version);
    let rel = decodeURIComponent(requestPathname).replace(/^\/+/, '');
    if (!rel || rel.endsWith('/')) rel = `${rel}index.html`;
    const candidate = path.resolve(activeRoot, rel);
    if (candidate !== activeRoot && !candidate.startsWith(activeRoot + path.sep)) {
      return null;
    }
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      return null;
    }
    return candidate;
  }

  /**
   * Record a downloaded version as broken so Spacron falls back to the built-in
   * Excalidraw canvas and does not re-download the same bad version.
   */
  markVersionFailed(version: string): ExcalidrawRuntimeStatus {
    if (isSafeVersionSlug(version)) {
      const failed = this.readFailedVersions();
      failed.add(version);
      try {
        this.writeFailedVersions(failed);
      } catch {
        // Best-effort persistence.
      }
      const active = this.readActiveRecord();
      if (!active || active.version === version) {
        try {
          if (fs.existsSync(this.activeFile)) fs.unlinkSync(this.activeFile);
        } catch {
          // Ignore cleanup errors.
        }
      }
    }
    return this.getStatus();
  }

  checkAndUpdate(): Promise<ExcalidrawUpdateResult> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runCheckAndUpdate().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runCheckAndUpdate(): Promise<ExcalidrawUpdateResult> {
    this.lastCheckedAt = Date.now();
    try {
      const manifestRes = await this.fetchImpl(this.manifestUrl, {
        signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
        headers: { Accept: 'application/json' },
      });
      if (!manifestRes.ok) {
        return { ...this.getStatus(), updated: false };
      }
      const manifest = parseManifest(await manifestRes.json());
      if (!manifest) {
        return { ...this.getStatus(), updated: false, error: 'Invalid Excalidraw bundle manifest' };
      }
      this.latestKnownVersion = manifest.version;

      if (manifest.protocolVersion !== EXCALIDRAW_BUNDLE_PROTOCOL_VERSION) {
        return { ...this.getStatus(), updated: false };
      }
      if (this.readFailedVersions().has(manifest.version)) {
        return { ...this.getStatus(), updated: false };
      }

      const currentStatus = this.getStatus();
      const effectiveCurrent = currentStatus.activeVersion ?? this.bundledVersion;
      if (compareSemver(manifest.version, effectiveCurrent) <= 0) {
        return { ...currentStatus, updated: false };
      }

      if (manifest.size !== undefined && manifest.size > MAX_ARCHIVE_BYTES) {
        return { ...currentStatus, updated: false, error: 'Excalidraw bundle exceeds size limit' };
      }

      const assetUrl = new URL(manifest.assetName, this.manifestUrl).toString();
      const archiveRes = await this.fetchImpl(assetUrl, {
        signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
      });
      if (!archiveRes.ok) {
        return {
          ...currentStatus,
          updated: false,
          error: `Failed to download Excalidraw bundle (${archiveRes.status})`,
        };
      }

      const arrayBuf = await archiveRes.arrayBuffer();
      const archive = Buffer.from(arrayBuf);
      if (archive.byteLength > MAX_ARCHIVE_BYTES) {
        return { ...currentStatus, updated: false, error: 'Downloaded bundle exceeds size limit' };
      }

      const actualSha = crypto.createHash('sha256').update(archive).digest('hex');
      if (actualSha !== manifest.sha256) {
        return {
          ...currentStatus,
          updated: false,
          error: 'Excalidraw bundle checksum verification failed',
        };
      }

      fs.mkdirSync(this.versionsDir, { recursive: true });
      const stagingDir = path.join(this.versionsDir, `.staging-${manifest.version}-${Date.now()}`);
      const targetDir = path.join(this.versionsDir, manifest.version);

      try {
        extractTarGzSafe(archive, stagingDir);
        if (!fs.existsSync(path.join(stagingDir, 'index.html'))) {
          throw new Error('Extracted Excalidraw bundle is missing index.html');
        }
        if (fs.existsSync(targetDir)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
        fs.renameSync(stagingDir, targetDir);
      } catch (err) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        throw err;
      }

      this.writeActiveRecord({
        version: manifest.version,
        protocolVersion: manifest.protocolVersion,
        installedAt: Date.now(),
      });
      this.pruneOldVersions(manifest.version);

      const nextStatus = this.getStatus();
      this.onUpdated?.(nextStatus);
      return { ...nextStatus, updated: true };
    } catch (err) {
      return {
        ...this.getStatus(),
        updated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private pruneOldVersions(keepVersion: string): void {
    try {
      if (!fs.existsSync(this.versionsDir)) return;
      for (const entry of fs.readdirSync(this.versionsDir)) {
        if (entry === keepVersion) continue;
        fs.rmSync(path.join(this.versionsDir, entry), { recursive: true, force: true });
      }
    } catch {
      // Pruning is best-effort.
    }
  }
}
