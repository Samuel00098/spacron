import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXCALIDRAW_BUNDLE_PROTOCOL_VERSION as RENDERER_PROTOCOL_VERSION,
} from '../../src/lib/components/sketch/excalidrawBundleProtocol';
import {
  EXCALIDRAW_BUNDLE_PROTOCOL_VERSION,
  ExcalidrawUpdater,
  compareSemver,
  extractTarGzSafe,
} from './excalidrawUpdater';

function buildTarGz(files: Record<string, string>): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(name.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

    chunks.push(header);
    chunks.push(data);
    const remainder = data.length % 512;
    if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spacron-excalidraw-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('excalidrawUpdater', () => {
  it('keeps main and renderer protocol versions aligned', () => {
    expect(EXCALIDRAW_BUNDLE_PROTOCOL_VERSION).toBe(RENDERER_PROTOCOL_VERSION);
  });

  it('compares semver versions accurately', () => {
    expect(compareSemver('0.19.0', '0.18.1')).toBeGreaterThan(0);
    expect(compareSemver('0.18.2', '0.18.1')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0', '0.99.9')).toBeGreaterThan(0);
    expect(compareSemver('0.18.1', '0.18.1')).toBe(0);
    expect(compareSemver('0.18.1-rc.1', '0.18.1')).toBeLessThan(0);
    expect(compareSemver('0.18.0', '0.18.1')).toBeLessThan(0);
  });

  it('rejects path traversal entries in tar.gz archives', () => {
    const evilArchive = buildTarGz({ '../escape.txt': 'nope' });
    const dest = makeTempDir();
    expect(() => extractTarGzSafe(evilArchive, dest)).toThrow(/Unsafe file path/);
  });

  it('downloads, verifies SHA-256, activates a newer bundle, and resolves its files safely', async () => {
    const storageDir = makeTempDir();
    const archive = buildTarGz({
      'index.html': '<!doctype html><html><body>excalidraw 0.19.0</body></html>',
      'assets/app.js': 'console.log("ok");',
    });
    const sha256 = crypto.createHash('sha256').update(archive).digest('hex');

    const manifest = {
      version: '0.19.0',
      protocolVersion: EXCALIDRAW_BUNDLE_PROTOCOL_VERSION,
      assetName: 'excalidraw-bundle-0.19.0.tar.gz',
      sha256,
      size: archive.byteLength,
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('/manifest.json')) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (s.endsWith('/excalidraw-bundle-0.19.0.tar.gz')) {
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const onUpdated = vi.fn();
    const updater = new ExcalidrawUpdater({
      storageDir,
      bundledVersion: '0.18.1',
      manifestUrl: 'https://example.test/excalidraw-latest/manifest.json',
      fetchImpl: fetchMock,
      onUpdated,
    });

    expect(updater.getStatus().activeVersion).toBeNull();

    const result = await updater.checkAndUpdate();
    expect(result.updated).toBe(true);
    expect(result.activeVersion).toBe('0.19.0');
    expect(result.bundleUrl).toBe('spacron-excalidraw://bundle/index.html?v=0.19.0');
    expect(onUpdated).toHaveBeenCalledTimes(1);

    // Resolves files inside active bundle, rejects traversal.
    const indexPath = updater.resolveBundleFile('/index.html');
    expect(indexPath).not.toBeNull();
    expect(fs.readFileSync(indexPath!, 'utf8')).toContain('excalidraw 0.19.0');
    expect(updater.resolveBundleFile('/assets/app.js')).not.toBeNull();
    expect(updater.resolveBundleFile('/../../etc/passwd')).toBeNull();

    // A second check for the same version is a no-op.
    const second = await updater.checkAndUpdate();
    expect(second.updated).toBe(false);
    expect(second.activeVersion).toBe('0.19.0');
  });

  it('rejects a bundle whose SHA-256 does not match the manifest', async () => {
    const storageDir = makeTempDir();
    const archive = buildTarGz({ 'index.html': 'tampered' });
    const manifest = {
      version: '0.19.0',
      protocolVersion: EXCALIDRAW_BUNDLE_PROTOCOL_VERSION,
      assetName: 'excalidraw-bundle-0.19.0.tar.gz',
      sha256: '0'.repeat(64),
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('/manifest.json')) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response(new Uint8Array(archive), { status: 200 });
    }) as unknown as typeof fetch;

    const updater = new ExcalidrawUpdater({
      storageDir,
      bundledVersion: '0.18.1',
      manifestUrl: 'https://example.test/excalidraw-latest/manifest.json',
      fetchImpl: fetchMock,
    });

    const result = await updater.checkAndUpdate();
    expect(result.updated).toBe(false);
    expect(result.activeVersion).toBeNull();
    expect(result.error).toMatch(/checksum/i);
  });

  it('falls back to bundled version and skips re-downloading after markVersionFailed', async () => {
    const storageDir = makeTempDir();
    const archive = buildTarGz({ 'index.html': '<!doctype html><html>broken</html>' });
    const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
    const manifest = {
      version: '0.19.0',
      protocolVersion: EXCALIDRAW_BUNDLE_PROTOCOL_VERSION,
      assetName: 'excalidraw-bundle-0.19.0.tar.gz',
      sha256,
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('/manifest.json')) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response(new Uint8Array(archive), { status: 200 });
    }) as unknown as typeof fetch;

    const updater = new ExcalidrawUpdater({
      storageDir,
      bundledVersion: '0.18.1',
      manifestUrl: 'https://example.test/excalidraw-latest/manifest.json',
      fetchImpl: fetchMock,
    });

    expect((await updater.checkAndUpdate()).activeVersion).toBe('0.19.0');

    const afterFail = updater.markVersionFailed('0.19.0');
    expect(afterFail.activeVersion).toBeNull();
    expect(afterFail.bundleUrl).toBeNull();

    // Must not re-activate the failed version.
    const retry = await updater.checkAndUpdate();
    expect(retry.updated).toBe(false);
    expect(retry.activeVersion).toBeNull();
  });

  it('ignores bundles that are not newer than bundledVersion or use another protocolVersion', async () => {
    const storageDir = makeTempDir();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          version: '0.18.1',
          protocolVersion: EXCALIDRAW_BUNDLE_PROTOCOL_VERSION,
          assetName: 'excalidraw-bundle-0.18.1.tar.gz',
          sha256: 'a'.repeat(64),
        }),
        { status: 200 },
      ),
    );

    const updater = new ExcalidrawUpdater({
      storageDir,
      bundledVersion: '0.18.1',
      manifestUrl: 'https://example.test/excalidraw-latest/manifest.json',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const sameVersion = await updater.checkAndUpdate();
    expect(sameVersion.updated).toBe(false);
    expect(sameVersion.activeVersion).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: '0.20.0',
          protocolVersion: EXCALIDRAW_BUNDLE_PROTOCOL_VERSION + 1,
          assetName: 'excalidraw-bundle-0.20.0.tar.gz',
          sha256: 'a'.repeat(64),
        }),
        { status: 200 },
      ),
    );
    const incompatible = await updater.checkAndUpdate();
    expect(incompatible.updated).toBe(false);
    expect(incompatible.activeVersion).toBeNull();
  });
});
