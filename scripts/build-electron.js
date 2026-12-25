import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outdir = path.join(root, 'dist-electron');

const watch = process.argv.includes('--watch');

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater', 'ws', 'bufferutil', 'utf-8-validate'],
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

  if (watch) {
    await Promise.all([mainCtx.watch(), preloadCtx.watch(), pillPreloadCtx.watch()]);
    console.log('[electron] watching electron/*.ts -> dist-electron/');
  } else {
    await Promise.all([mainCtx.rebuild(), preloadCtx.rebuild(), pillPreloadCtx.rebuild()]);
    await Promise.all([mainCtx.dispose(), preloadCtx.dispose(), pillPreloadCtx.dispose()]);
    console.log('[electron] built dist-electron/main.cjs, preload.cjs and pill-preload.cjs');
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
