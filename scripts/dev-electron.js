import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWindowsDevElectron } from './windows-dev-electron.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function runStep(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: 'inherit',
      ...opts,
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

function ensureWindowsElectronSandboxAcl(electronExePath) {
  if (process.platform !== 'win32') return;
  const distDir = path.dirname(electronExePath);
  if (!fs.existsSync(distDir)) return;
  // Electron's Windows AppContainer sandbox requires ALL APPLICATION PACKAGES (S-1-15-2-1)
  // to have Read & Execute access on the Electron binary directory whenever any AppContainer
  // ACE exists in the inherited ACL (common under user folders on Windows 11).
  const check = spawnSync('icacls', [distDir], { encoding: 'utf8' });
  if (check.status === 0 && /APPLICATION PACKAGES/i.test(check.stdout || '')) {
    return;
  }
  const res = spawnSync('icacls', [distDir, '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/Q'], {
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    console.warn(`[dev:electron] Warning: failed to update Windows sandbox ACL on ${distDir}`);
  }
}

async function waitForUrl(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  // 1. Rebuild changed Rust code before launching the daemon.
  const daemonOverride = process.env.SPACRON_DAEMON_BIN?.trim();
  if (!daemonOverride || !fs.existsSync(daemonOverride)) {
    console.log('[dev:electron] Building spacron-daemon...');
    await runStep('cargo', [
      'build',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '-p',
      'spacron-daemon',
      '--no-default-features',
    ]);
  }

  // 2. Build electron main & preload bundles
  await runStep(process.execPath, [path.join(root, 'scripts', 'build-electron.js')]);

  // 3. Resolve (and download if needed) Electron binary, and ensure Windows sandbox ACL
  const electronPath = await prepareWindowsDevElectron(
    require('electron'),
    path.join(root, 'src-tauri', 'icons', 'icon.ico'),
  );
  ensureWindowsElectronSandboxAcl(electronPath);

  // 4. Start Vite dev server if not already listening on :1420
  let viteProc = null;
  let viteAlreadyUp = false;
  try {
    const res = await fetch('http://localhost:1420');
    if (res.ok) viteAlreadyUp = true;
  } catch {
    // not up
  }

  if (!viteAlreadyUp) {
    const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    viteProc = spawn(process.execPath, [viteBin], {
      cwd: root,
      stdio: 'inherit',
    });
    await waitForUrl('http://localhost:1420');
  }

  // 5. Launch Electron pointing at Vite dev server + spacron-daemon
  let electronProc;

  const cleanup = () => {
    if (viteProc && !viteProc.killed) {
      viteProc.kill();
    }
  };

  const launchElectron = () => {
    electronProc = spawn(electronPath, ['.'], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, SPACRON_DEV_URL: 'http://localhost:1420', SPACRON_DEV_RESTART: '1' },
    });
    electronProc.on('exit', (code) => {
      if (code === 42) {
        launchElectron();
        return;
      }
      cleanup();
      process.exit(code ?? 0);
    });
  };
  launchElectron();

  process.on('SIGINT', () => {
    cleanup();
    electronProc.kill();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error('[dev:electron] failed:', err);
  process.exit(1);
});
