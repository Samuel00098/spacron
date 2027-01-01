import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outdir = path.join(root, 'dist-electron');

const watch = process.argv.includes('--watch');

function readBundledExcalidrawVersion() {
  try {
    const installedPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'node_modules', '@excalidraw', 'excalidraw', 'package.json'), 'utf8'),
    );
    if (typeof installedPkg.version === 'string' && installedPkg.version) return installedPkg.version;
  } catch {
    // Fall back to package.json dependency spec.
  }
  try {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const spec = rootPkg.dependencies?.['@excalidraw/excalidraw'] ?? '';
    return spec.replace(/^[\^~>=<\s]+/, '') || '0.18.1';
  } catch {
    return '0.18.1';
  }
}

const bundledExcalidrawVersion = readBundledExcalidrawVersion();

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater', 'ws', 'bufferutil', 'utf-8-validate'],
  define: {
    __BUNDLED_EXCALIDRAW_VERSION__: JSON.stringify(bundledExcalidrawVersion),
  },
};

async function build() {
  const mainCtx = await esbuild.context({
    ...shared,
    entryPoints: [path.join(root, 'electron', 'main.ts')],
    outfile: path.join(outdir, 'main.cjs'),
  });

  const preloadCtx = await esbuild.context({
    ...shared,
    entryPoints: [path.join(root, 'electron', 'preload.ts')],
    outfile: path.join(outdir, 'preload.cjs'),
  });

  const pillPreloadCtx = await esbuild.context({
    ...shared,
    entryPoints: [path.join(root, 'electron', 'pillPreload.ts')],
    outfile: path.join(outdir, 'pill-preload.cjs'),
  });

  const sitePreloadCtx = await esbuild.context({
    ...shared,
    entryPoints: [path.join(root, 'electron', 'sitePreload.ts')],
    outfile: path.join(outdir, 'site-preload.cjs'),
  });

  if (watch) {
    await Promise.all([mainCtx.watch(), preloadCtx.watch(), pillPreloadCtx.watch(), sitePreloadCtx.watch()]);
    console.log('[electron] watching electron/*.ts -> dist-electron/');
  } else {
    await Promise.all([mainCtx.rebuild(), preloadCtx.rebuild(), pillPreloadCtx.rebuild(), sitePreloadCtx.rebuild()]);
    await Promise.all([mainCtx.dispose(), preloadCtx.dispose(), pillPreloadCtx.dispose(), sitePreloadCtx.dispose()]);
    console.log('[electron] built dist-electron/main.cjs, preload.cjs, pill-preload.cjs and site-preload.cjs');
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
