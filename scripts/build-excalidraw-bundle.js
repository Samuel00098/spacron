import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import react from '@vitejs/plugin-react';
import { build as viteBuild } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PROTOCOL_VERSION = 1;

function readExcalidrawVersion() {
  const pkgPath = path.join(root, 'node_modules', '@excalidraw', 'excalidraw', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (typeof pkg.version !== 'string' || !pkg.version) {
    throw new Error(`Could not determine @excalidraw/excalidraw version from ${pkgPath}`);
  }
  return pkg.version;
}

function collectFiles(dir, base = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectFiles(abs, rel));
    } else if (entry.isFile()) {
      files.push({ rel, abs });
    }
  }
  return files;
}

function makeTarHeader(name, size, typeFlag = '0') {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  if (nameBuf.length > 100) {
    throw new Error(`Tar header name too long (${nameBuf.length}): ${name}`);
  }
  nameBuf.copy(header, 0);
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function createTarGz(sourceDir) {
  const files = collectFiles(sourceDir);
  const chunks = [];
  for (const { rel, abs } of files) {
    const relBytes = Buffer.from(rel, 'utf8');
    let headerName = rel;
    if (relBytes.length > 100) {
      const longData = Buffer.concat([relBytes, Buffer.from([0])]);
      chunks.push(makeTarHeader('././@LongLink', longData.length, 'L'));
      chunks.push(longData);
      const pad = longData.length % 512;
      if (pad !== 0) chunks.push(Buffer.alloc(512 - pad, 0));
      headerName = rel.slice(0, 99);
    }

    const data = fs.readFileSync(abs);
    chunks.push(makeTarHeader(headerName, data.length, '0'));
    chunks.push(data);
    const pad = data.length % 512;
    if (pad !== 0) chunks.push(Buffer.alloc(512 - pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
}

async function main() {
  const version = readExcalidrawVersion();
  const outRoot = path.join(root, 'release', 'excalidraw');
  const stageDir = path.join(outRoot, 'dist');
  fs.mkdirSync(outRoot, { recursive: true });
  fs.rmSync(stageDir, { recursive: true, force: true });

  console.log(`[excalidraw-bundle] building standalone bundle for @excalidraw/excalidraw@${version}...`);

  await viteBuild({
    configFile: false,
    root: path.join(root, 'src', 'excalidraw-bundle'),
    base: './',
    plugins: [react({ include: '**/*.tsx' })],
    define: {
      __EXCALIDRAW_VERSION__: JSON.stringify(version),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: stageDir,
      emptyOutDir: true,
      cssMinify: false,
      sourcemap: false,
      chunkSizeWarningLimit: 2500,
    },
    logLevel: 'warn',
  });

  // Ship Excalidraw's font assets inside the bundle so text renders 100% offline.
  const excalidrawFonts = path.join(root, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts');
  if (fs.existsSync(excalidrawFonts)) {
    fs.cpSync(excalidrawFonts, path.join(stageDir, 'fonts'), { recursive: true });
  }

  const assetName = `excalidraw-bundle-${version}.tar.gz`;
  const archivePath = path.join(outRoot, assetName);
  const archive = createTarGz(stageDir);
  fs.writeFileSync(archivePath, archive);

  const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  const manifest = {
    version,
    protocolVersion: PROTOCOL_VERSION,
    assetName,
    sha256,
    size: archive.byteLength,
    builtAt: new Date().toISOString(),
  };

  const manifestPath = path.join(outRoot, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`[excalidraw-bundle] wrote ${archivePath} (${(archive.byteLength / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`[excalidraw-bundle] sha256: ${sha256}`);
  console.log(`[excalidraw-bundle] manifest: ${manifestPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
