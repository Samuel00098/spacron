import { registerProfileTools } from './browser/profileTools';
import { editFocusedField, showControlMenu } from './browser/contextMenu';
import type { BrowserMenuRequest, SitePermissionAnswer } from '../src/lib/platform/bridge';
import { botHookCommand, closeBotHooks } from './botHooks';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem as ElectronClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  protocol,
  safeStorage,
  screen,
  shell,
} from 'electron';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DaemonRpcError, DaemonSupervisor } from './daemon/DaemonSupervisor';
import { BinaryChannelBatcher } from './daemon/channelBatcher';
import { configureWindowsNotificationIdentity, configureWindowsTaskbarIdentity } from './native/windowsNotificationIdentity';
import { applyPendingFactoryReset, factoryResetMarker, hasPendingFactoryReset } from './native/factoryReset';
import { prepareDevSessionData } from './native/devSession';
import { AppPages, type DesktopGrantRoutingPayload } from './native/appPages';
import { AgentPill } from './native/agentPill';
import { BackgroundRun } from './native/backgroundRun';
import { DashEngine, type DashHostRequest, type DashThemeColors } from './native/dashEngine';
import { DesktopIndicator, DesktopIndicatorState } from './native/desktopIndicator';
import { setComputerUseStopShortcut, setSnapshotShortcut, unregisterAllShortcuts } from './native/shortcuts';
import { captureScreenSnapshot } from './native/screenSnapshot';
import { connectWebSession, WebSessionConnectParams } from './native/webSession';
import {
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  relaunchApp,
} from './native/updater';
import {
  EXCALIDRAW_BUNDLE_SCHEME,
  ExcalidrawUpdater,
  resolveBundledExcalidrawVersion,
} from './native/excalidrawUpdater';
import { BrowserBounds, BrowserManager, DeviceEmulationParams } from './browser/BrowserManager';
import { BugRecorder } from './browser/BugRecorder';
import type { BugAssertion } from '../src/lib/services/bugRecorderTypes';
import { PhoneLinkServer } from './phoneLink/PhoneLinkServer';
import { AgentCdpController, AgentToolContext } from './browser/AgentCdpController';
import { renderHtmlOffscreen, OffscreenRenderParams } from './browser/OffscreenHtmlRenderer';

// Register spacron-asset:// as a privileged scheme before app ready so <img>,
// <video>, and fetch() inside the React shell can load allowlisted local assets
// without ever exposing the daemon's bearer token to the renderer.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'spacron-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
  {
    scheme: 'spacron-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      bypassCSP: false,
    },
  },
  {
    scheme: EXCALIDRAW_BUNDLE_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

app.setName('Spacron');

const APP_ROOT = path.resolve(__dirname, '..');
configureWindowsNotificationIdentity(APP_ROOT);
const STATIC_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'static')
  : path.join(APP_ROOT, 'static');
const DEV_SERVER_URL = process.env.SPACRON_DEV_URL || 'http://localhost:1420';

function getSystemAppIconName(): string {
  const systemIsDark = process.platform === 'win32'
    ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
    : nativeTheme.shouldUseDarkColors;
  return systemIsDark ? 'icon' : 'icon-dark';
}

function getSystemAppIcon(): Electron.NativeImage | undefined {
  const candidates = [
    path.join(STATIC_DIR, `${getSystemAppIconName()}.png`),
    path.join(STATIC_DIR, 'icon.png'),
    path.join(APP_ROOT, 'src-tauri', 'icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const img = nativeImage.createFromPath(candidate);
    if (!img.isEmpty()) return img;
  }
  return undefined;
}

function applyNativeIcon(img: Electron.NativeImage | undefined): void {
  if (!img || img.isEmpty()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIcon(img);
  }
  if (process.platform === 'darwin') {
    app.dock?.setIcon(img);
  }
}

let mainWindow: BrowserWindow | null = null;
const appPages = new AppPages();
const SEPARATE_DASH_ENGINE = process.env.SPACRON_DASH_IN_MAIN !== '1';
let daemon: DaemonSupervisor | null = null;
let binaryBatcher: BinaryChannelBatcher | null = null;
let browserManager: BrowserManager | null = null;
let agentCdp: AgentCdpController | null = null;
let bugRecorder: BugRecorder | null = null;
let desktopIndicator: DesktopIndicator | null = null;
let agentPill: AgentPill | null = null;
let dashEngine: DashEngine | null = null;
let allowWindowClose = false;
let hasCloseRequestedListeners = false;
let gotInstanceLock = true;
let resetting = false;
let phoneLink: PhoneLinkServer | null = null;
let excalidrawUpdater: ExcalidrawUpdater | null = null;
let excalidrawStartupTimer: ReturnType<typeof setTimeout> | null = null;
let excalidrawPollTimer: ReturnType<typeof setInterval> | null = null;
let restartForFactoryReset = false;

function getExcalidrawUpdater(): ExcalidrawUpdater {
  if (!excalidrawUpdater) {
    excalidrawUpdater = new ExcalidrawUpdater({
      storageDir: path.join(app.getPath('userData'), 'excalidraw'),
      bundledVersion: resolveBundledExcalidrawVersion(),
      manifestUrl: process.env.SPACRON_EXCALIDRAW_MANIFEST_URL || undefined,
      onUpdated: (status) => emitToRenderer('excalidraw:updated', status),
    });
  }
  return excalidrawUpdater;
}
const backgroundRun = new BackgroundRun(() => mainWindow, getSystemAppIcon);

function getPhoneLink(): PhoneLinkServer {
  if (!phoneLink) {
    phoneLink = new PhoneLinkServer({
      browser: () => browserManager,
      dataDir: path.join(app.getPath('userData'), 'phone-link'),
      askRenderer: (reqId, method, params) => emitToRenderer('phone-link:request', { reqId, method, params }),
      protect: safeStorage.isEncryptionAvailable()
        ? { encrypt: (v) => safeStorage.encryptString(v), decrypt: (b) => safeStorage.decryptString(b) }
        : null,
    });
  }
  return phoneLink;
}

/** Renderer commands for Settings > Phone. Returns undefined when `cmd` isn't one of ours. */
async function handlePhoneLinkCommand(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const pl = getPhoneLink();
  switch (cmd) {
    case 'phone_link_status': return pl.status();
    case 'phone_link_set_enabled': return await pl.setEnabled(args.enabled === true);
    case 'phone_link_set_port': return await pl.setPort(Number(args.port));
    case 'phone_link_pair': return await pl.createPairing(typeof args.name === 'string' ? args.name : 'Phone');
    case 'phone_link_revoke': return pl.revoke(String(args.deviceId ?? ''));
    case 'phone_link_set_alerts': return pl.setAlerts(String(args.deviceId ?? ''), args.alerts);
    case 'phone_link_notify': {
      const kind = args.kind;
      if (kind !== 'finished' && kind !== 'needs_input' && kind !== 'failed') return 0;
      return await pl.notify(kind, String(args.title ?? '').slice(0, 80), String(args.body ?? '').slice(0, 160));
    }
    case 'phone_link_reply':
      pl.reply(String(args.reqId ?? ''), args.result, typeof args.error === 'string' ? args.error : null);
      return true;
    case 'phone_link_broadcast':
      pl.broadcast(String(args.event ?? ''), args.data);
      return true;
    default: throw new Error(`Unknown phone link command: ${cmd}`);
  }
}

function emitToRenderer(event: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('spacron:event', event, payload);
  }
}

// The reset startup must also hold the profile lock in development.
if (app.isPackaged || hasPendingFactoryReset(app.getPath('userData'))) {
  const gotLock = app.requestSingleInstanceLock();
  gotInstanceLock = gotLock;
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, argv, workingDirectory) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
      const targets = argv
        .slice(1)
        .filter((a) => !a.startsWith('-'))
        .map((p) => path.resolve(workingDirectory, p));
      if (targets.length > 0) {
        emitToRenderer(
          'app:open-paths',
          targets.map((folder) => ({ folder, file: null })),
        );
      }
    });
  }
}

let factoryResetError: unknown;
if (gotInstanceLock) {
  try {
    applyPendingFactoryReset(app.getPath('userData'), app.getPath('appData'));
  } catch (error) {
    factoryResetError = error;
  }
}

// The installed app usually runs next to the development one, and holds the
// Chromium profile. App files stay shared; only browser storage is separate.
if (!app.isPackaged && !factoryResetError) {
  app.setPath('sessionData', prepareDevSessionData(app.getPath('userData')));
}

// Notifications still in Windows' notification center. Each one adds to the
// number on the taskbar icon until it is dismissed, so they are closed once the
// window is in front and the person can see what they were about.
const liveNotifications = new Set<Notification>();

function clearNativeNotifications(): void {
  for (const n of liveNotifications) {
    try { n.close(); } catch { /* already gone */ }
  }
  liveNotifications.clear();
  // Windows keeps dismissed banners and notifications from earlier processes.
  // Electron only has handles for notifications created during this run.
  if (process.platform === 'win32') {
    void daemon?.invoke('notification_clear_history', { packaged: app.isPackaged }).catch((error) => {
      console.warn('[notifications] Could not clear Windows notification history', error);
    });
  }
}

function showNativeNotification(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: getSystemAppIcon() });
  liveNotifications.add(n);
  n.on('close', () => liveNotifications.delete(n));
  n.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  n.show();
}

function serializeDisplay(d: Electron.Display) {
  return {
    name: d.label || null,
    scaleFactor: d.scaleFactor,
    size: {
      width: Math.round(d.bounds.width * d.scaleFactor),
      height: Math.round(d.bounds.height * d.scaleFactor),
    },
    position: {
      x: Math.round(d.bounds.x * d.scaleFactor),
      y: Math.round(d.bounds.y * d.scaleFactor),
    },
    workArea: {
      size: {
        width: Math.round(d.workArea.width * d.scaleFactor),
        height: Math.round(d.workArea.height * d.scaleFactor),
      },
      position: {
        x: Math.round(d.workArea.x * d.scaleFactor),
        y: Math.round(d.workArea.y * d.scaleFactor),
      },
    },
  };
}

const hookOwners = new WeakSet<Electron.WebContents>();
function registerIpcHandlers(): void {
  // ── Core Rust daemon RPC bridge ──────────────────────────────────────────
  ipcMain.handle('spacron:rpc', async (_e, cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'prepare_factory_reset' || cmd === 'factory_reset_credentials') throw new Error('Factory reset requires native confirmation.');
    if (cmd.startsWith('bot_hook_')) {
      const owner = _e.sender.id;
      let selectedFile: string | undefined;
      if (cmd === 'bot_hook_start' && args.watchFile === true) {
        const result = await dialog.showOpenDialog({ title: 'Run bot when this file changes', properties: ['openFile'] });
        if (result.canceled || !result.filePaths.length) return { kind: 'json', value: null };
        selectedFile = result.filePaths[0];
      }
      const value = await botHookCommand(owner, cmd, { ...args, selectedFile });
      if (cmd === 'bot_hook_start') {
        if (_e.sender.isDestroyed()) closeBotHooks(owner);
        else if (!hookOwners.has(_e.sender)) {
          hookOwners.add(_e.sender);
          _e.sender.once('destroyed', () => closeBotHooks(owner));
          _e.sender.on('did-start-navigation', (_event, _url, inPlace, main) => {
            if (main && !inPlace) closeBotHooks(owner);
          });
        }
      }
      return { kind: 'json', value };
    }
    if (cmd.startsWith('phone_link_')) {
      // The preload bridge unwraps `{ kind: 'json', value }`, same as daemon replies.
      try {
        return { kind: 'json', value: (await handlePhoneLinkCommand(cmd, args ?? {})) ?? null };
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (!daemon) throw new Error('Spacron daemon is not running');
    try {
      const result = await daemon.invoke(cmd, args);
      if (dashEngine && appPages.isPage('dash', _e.sender)) {
        if (cmd === 'acp_start' && result.kind === 'json') {
          const id = (result.value as { id?: unknown } | null)?.id;
          if (typeof id === 'number') dashEngine.trackAcpStart(id);
        } else if (cmd === 'acp_close') {
          dashEngine.trackAcpClose(Number(args?.id));
        }
      }
      return result;
    } catch (error) {
      if (error instanceof DaemonRpcError) return { kind: 'error', message: error.message };
      throw error;
    }
  });

  ipcMain.on('spacron:emit-local', (event, eventName: string, payload: unknown) => {
    if (!event.sender.isDestroyed()) event.sender.send('spacron:event', eventName, payload);
  });

  // ── Window controls ──────────────────────────────────────────────────────
  ipcMain.handle('spacron:window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('spacron:window:unminimize', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
  });
  ipcMain.handle('spacron:window:maximize', () => mainWindow?.maximize());
  ipcMain.handle('spacron:window:unmaximize', () => mainWindow?.unmaximize());
  ipcMain.handle('spacron:window:toggleMaximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('spacron:window:isMaximized', () => mainWindow?.isMaximized() ?? false);
  ipcMain.handle('spacron:window:isFocused', () => mainWindow?.isFocused() ?? false);
  ipcMain.handle('spacron:window:isMinimized', () => mainWindow?.isMinimized() ?? false);
  ipcMain.handle('spacron:window:isVisible', () => mainWindow?.isVisible() ?? false);
  ipcMain.handle('spacron:window:show', () => mainWindow?.show());
  ipcMain.handle('spacron:window:hide', () => mainWindow?.hide());
  ipcMain.handle('spacron:window:hideToBackground', () => backgroundRun.hide());
  ipcMain.handle('spacron:window:close', () => mainWindow?.close());
  ipcMain.handle('spacron:window:destroy', () => {
    allowWindowClose = true;
    mainWindow?.destroy();
  });
  ipcMain.handle('spacron:window:setCloseInterceptor', (_e, enabled: boolean) => {
    hasCloseRequestedListeners = Boolean(enabled);
  });
  ipcMain.handle('spacron:window:setIcon', (_e, iconBytes: Uint8Array) => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const img = nativeImage.createFromBuffer(Buffer.from(iconBytes));
      if (!img.isEmpty()) {
        applyNativeIcon(img);
      }
    } catch {
      // Ignore invalid/unsupported icon buffers (e.g. SVG on some platforms)
    }
  });
  ipcMain.handle('spacron:window:setFocus', () => mainWindow?.focus());
  ipcMain.handle('spacron:window:setTitle', (_e, title: string) => mainWindow?.setTitle(title));
  ipcMain.handle('spacron:window:setSize', (_e, width: number, height: number) => {
    mainWindow?.setContentSize(Math.round(width), Math.round(height));
  });
  ipcMain.handle('spacron:window:setPosition', (_e, x: number, y: number) => {
    mainWindow?.setPosition(Math.round(x), Math.round(y));
  });
  ipcMain.handle('spacron:window:innerSize', () => {
    if (!mainWindow) return { width: 1280, height: 800 };
    const [w, h] = mainWindow.getContentSize();
    const scale = screen.getDisplayMatching(mainWindow.getBounds()).scaleFactor || 1;
    return { width: Math.round(w * scale), height: Math.round(h * scale) };
  });
  ipcMain.handle('spacron:window:scaleFactor', () => {
    if (!mainWindow) return 1;
    return screen.getDisplayMatching(mainWindow.getBounds()).scaleFactor || 1;
  });
  ipcMain.handle('spacron:window:theme', () =>
    nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  );
  ipcMain.handle('spacron:window:startDragging', () => {
    // Handled natively by CSS `-webkit-app-region: drag` in Electron.
  });
  ipcMain.handle('spacron:window:currentMonitor', () => {
    if (!mainWindow) return serializeDisplay(screen.getPrimaryDisplay());
    return serializeDisplay(screen.getDisplayMatching(mainWindow.getBounds()));
  });
  ipcMain.handle('spacron:window:primaryMonitor', () =>
    serializeDisplay(screen.getPrimaryDisplay()),
  );

  // ── App & Paths ──────────────────────────────────────────────────────────
  ipcMain.handle('spacron:app:getVersion', () => app.getVersion());
  ipcMain.handle('spacron:app:homeDir', () => os.homedir());
  ipcMain.handle('spacron:app:tempDir', () => os.tmpdir());
  ipcMain.handle('spacron:app:relaunch', () => {
    // A Mac update closes the window itself and waits for it to go.
    backgroundRun.allowQuit();
    relaunchApp();
  });
  ipcMain.handle('spacron:app:factoryReset', async (event) => {
    const win = mainWindow;
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || resetting) return;
    resetting = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Factory reset',
        message: 'Reset Spacron and restart setup?',
        detail: 'This closes running agents and terminals and clears workspace history, chats, settings, and preview browser data. Your agent accounts, saved sign-ins, and project folders are kept.',
        buttons: ['Cancel', 'Erase and restart'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return;
      if (!app.hasSingleInstanceLock() && !app.requestSingleInstanceLock()) {
        throw new Error('Close the other Spacron instance before resetting.');
      }
      if (!daemon) throw new Error('The Spacron background service is unavailable.');
      await daemon.invoke('prepare_factory_reset', {});
      fs.writeFileSync(factoryResetMarker(app.getPath('userData')), '');
      restartForFactoryReset = true;
      // Let the IPC reply complete before quitting destroys the renderer.
      setImmediate(() => app.quit());
    } finally {
      if (!restartForFactoryReset) resetting = false;
    }
  });
  ipcMain.handle('spacron:app:exit', (_e, code: number) => app.exit(code));

  // ── Dialogs ──────────────────────────────────────────────────────────────
  ipcMain.handle('spacron:dialog:open', async (_e, opts: Record<string, unknown>) => {
    const props: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles'> = [];
    if (opts.directory) props.push('openDirectory');
    else props.push('openFile');
    if (opts.multiple) props.push('multiSelections');

    const filters = Array.isArray(opts.filters)
      ? (opts.filters as Array<{ name: string; extensions: string[] }>)
      : undefined;

    const result = await dialog.showOpenDialog(mainWindow!, {
      title: typeof opts.title === 'string' ? opts.title : undefined,
      defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : undefined,
      filters,
      properties: props,
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return opts.multiple ? result.filePaths : result.filePaths[0];
  });

  ipcMain.handle('spacron:dialog:save', async (_e, opts: Record<string, unknown>) => {
    const filters = Array.isArray(opts.filters)
      ? (opts.filters as Array<{ name: string; extensions: string[] }>)
      : undefined;
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: typeof opts.title === 'string' ? opts.title : undefined,
      defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : undefined,
      filters,
    });
    return result.canceled ? null : result.filePath ?? null;
  });

  ipcMain.handle(
    'spacron:dialog:ask',
    async (_e, message: string, opts: Record<string, unknown>) => {
      const okLabel = typeof opts.okLabel === 'string' ? opts.okLabel : 'OK';
      const cancelLabel = typeof opts.cancelLabel === 'string' ? opts.cancelLabel : 'Cancel';
      const res = await dialog.showMessageBox(mainWindow!, {
        type: opts.kind === 'warning' ? 'warning' : opts.kind === 'error' ? 'error' : 'question',
        title: typeof opts.title === 'string' ? opts.title : 'Spacron',
        message,
        buttons: [okLabel, cancelLabel],
        defaultId: 0,
        cancelId: 1,
      });
      return res.response === 0;
    },
  );

  ipcMain.handle(
    'spacron:dialog:message',
    async (_e, message: string, opts: Record<string, unknown>) => {
      await dialog.showMessageBox(mainWindow!, {
        type: opts.kind === 'error' ? 'error' : opts.kind === 'warning' ? 'warning' : 'info',
        title: typeof opts.title === 'string' ? opts.title : 'Spacron',
        message,
      });
    },
  );

  // ── Clipboard ────────────────────────────────────────────────────────────
  ipcMain.handle('spacron:clipboard:readText', () => clipboard.readText());
  ipcMain.handle('spacron:clipboard:writeText', (_e, text: string) => clipboard.writeText(text));
  ipcMain.handle('spacron:clipboard:readImage', async () => {
    try {
      const items = await clipboard.read();
      for (const item of items) {
        const mime = item.types.find((t) => t === 'image/png' || t.startsWith('image/'));
        if (!mime) continue;
        const blob = await item.getType(mime);
        if (!(blob instanceof Blob)) continue;
        const buf = Buffer.from(await blob.arrayBuffer());
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) continue;
        const { width, height } = img.getSize();
        const bitmap = img.toBitmap(); // BGRA on Windows/Linux, convert to RGBA
        const rgba = new Uint8Array(bitmap.length);
        for (let i = 0; i < bitmap.length; i += 4) {
          rgba[i] = bitmap[i + 2];
          rgba[i + 1] = bitmap[i + 1];
          rgba[i + 2] = bitmap[i];
          rgba[i + 3] = bitmap[i + 3];
        }
        return { rgba, width, height };
      }
    } catch {
      // clipboard has no image
    }
    return null;
  });
  ipcMain.handle('spacron:clipboard:writeImage', async (_e, pngBytes: Uint8Array) => {
    const copy = new Uint8Array(pngBytes);
    const blob = new Blob([copy.buffer], { type: 'image/png' });
    await clipboard.write([new ElectronClipboardItem({ 'image/png': blob })]);
  });

  // ── Notifications ────────────────────────────────────────────────────────
  ipcMain.handle('spacron:notification:show', (_e, title: string, body: string) => {
    showNativeNotification(String(title), String(body));
  });

  // ── Global Shortcuts (SnapShots) ─────────────────────────────────────────
  ipcMain.handle('spacron:shortcuts:setSnapshot', (_e, accelerator: string | null) => {
    return setSnapshotShortcut(typeof accelerator === 'string' ? accelerator : null, () => {
      emitToRenderer('snapshot:triggered', { timestamp: Date.now() });
    });
  });

  // ── Computer agent pill ──────────────────────────────────────────────────
  ipcMain.handle('spacron:pill:update', (event, state: Record<string, unknown> | null) => {
    if (event.sender !== appPages.runsDash()) throw new Error('Not allowed.');
    // The microphone and the agent run in this page, which is usually
    // minimised or covered while the pill is in use.
    event.sender.setBackgroundThrottling(!state || state.phase === 'idle' || state.phase === 'done');
    return agentPill?.update(state) ?? { shortcut: null };
  });
  ipcMain.on('spacron:pill:focus', (event) => {
    if (event.sender === appPages.runsDash()) agentPill?.focus();
  });
  ipcMain.on('spacron:pill:level', (event, level: unknown) => {
    if (event.sender === appPages.runsDash()) agentPill?.level(Number(level) || 0);
  });
  ipcMain.on('spacron-pill', (event, type: unknown, value: unknown) => agentPill?.handle(event, type, value));

  // ── Dash separate engine bridge ──────────────────────────────────────────
  ipcMain.handle('spacron:dash:attachMain', (event) => {
    if (!dashEngine || !appPages.isPage('main', event.sender)) return { enabled: false, shortcut: null, busy: false };
    return dashEngine.attachMain();
  });
  ipcMain.handle('spacron:dash:toggle', (event) => {
    if (!dashEngine || !appPages.isPage('main', event.sender)) return;
    dashEngine.toggle();
  });
  ipcMain.handle('spacron:dash:setEnabled', (event, enabled: unknown, focus: unknown) => {
    if (!dashEngine || !appPages.isPage('main', event.sender)) return;
    dashEngine.setEnabled(enabled === true, focus === true);
  });
  ipcMain.on('spacron:dash:setTheme', (event, theme: unknown) => {
    if (!dashEngine || !appPages.isPage('main', event.sender)) return;
    dashEngine.setTheme((theme as DashThemeColors | null) ?? null);
  });
  ipcMain.on('spacron:dash:syncSettings', (event, kind: unknown) => {
    if (!dashEngine || !appPages.isPage('main', event.sender)) return;
    if (typeof kind === 'string') dashEngine.syncSettings(kind);
  });
  ipcMain.handle('spacron:dash:ready', (event) => {
    if (!dashEngine || !appPages.isPage('dash', event.sender)) {
      return { enabled: false, focus: false, recover: false, theme: null };
    }
    return dashEngine.handleDashReady();
  });
  ipcMain.on('spacron:dash:reportState', (event, state: unknown) => {
    if (!dashEngine || !appPages.isPage('dash', event.sender)) return;
    if (state && typeof state === 'object') {
      dashEngine.handleDashState(state as { enabled?: boolean; shortcut?: string | null; busy?: boolean });
    }
  });
  ipcMain.handle('spacron:dash:hostRequest', (event, request: unknown) => {
    if (!dashEngine || !appPages.isPage('dash', event.sender)) return;
    if (request && typeof request === 'object' && 'kind' in request) {
      dashEngine.handleHostRequest(request as DashHostRequest);
    }
  });

  ipcMain.handle('spacron:snapshot:capture', (event, mode: unknown) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('Not allowed.');
    return captureScreenSnapshot(mode === 'screen' ? 'screen' : 'area');
  });

  // ── Updater ──────────────────────────────────────────────────────────────
  ipcMain.handle('spacron:updater:check', () => checkForAppUpdate());
  ipcMain.handle('spacron:updater:downloadAndInstall', () =>
    downloadAndInstallAppUpdate((ev) => emitToRenderer('updater:progress', ev)),
  );

  // ── Self-updating Excalidraw bundle ──────────────────────────────────────
  ipcMain.handle('spacron:excalidraw:getStatus', () => getExcalidrawUpdater().getStatus());
  ipcMain.handle('spacron:excalidraw:checkForUpdate', () => getExcalidrawUpdater().checkAndUpdate());
  ipcMain.handle('spacron:excalidraw:reportFailure', (_e, version: string) =>
    getExcalidrawUpdater().markVersionFailed(String(version ?? '')),
  );

  // ── Native Chromium In-App Browser (Phase 3 & 4) ─────────────────────────
  ipcMain.handle(
    'spacron:browser:attachTab',
    (
      _e,
      tabId: string,
      webContentsId: number,
      opts?: { url?: string; partition?: string; projectId?: string; activate?: boolean; pageTheme?: 'light' | 'dark' },
    ) => browserManager?.attachGuestWebContents(tabId, webContentsId, opts) ?? null,
  );
  ipcMain.handle('spacron:browser:detachTab', (_e, tabId: string) =>
    browserManager?.detachGuestTab(tabId) ?? false,
  );
  ipcMain.handle('spacron:browser:createTab', (_e, opts: Record<string, unknown>) =>
    browserManager?.createTab(opts as Parameters<BrowserManager['createTab']>[0]),
  );
  ipcMain.handle('spacron:browser:listTabs', () => browserManager?.listTabs() ?? []);
  ipcMain.handle('spacron:browser:selectTab', (_e, tabId: string) =>
    browserManager?.selectTab(tabId),
  );
  ipcMain.handle('spacron:browser:closeTab', (_e, tabId: string) =>
    browserManager?.closeTab(tabId),
  );
  ipcMain.handle('spacron:browser:navigate', (_e, tabId: string, url: string) =>
    browserManager?.navigate(tabId, url),
  );
  ipcMain.handle('spacron:browser:goBack', (_e, tabId: string) => browserManager?.goBack(tabId));
  ipcMain.handle('spacron:browser:goForward', (_e, tabId: string) =>
    browserManager?.goForward(tabId),
  );
  ipcMain.handle('spacron:browser:reload', (_e, tabId: string, ignoreCache: boolean) =>
    browserManager?.reload(tabId, ignoreCache),
  );
  ipcMain.handle('spacron:browser:stop', (_e, tabId: string) => browserManager?.stop(tabId));
  ipcMain.handle('spacron:browser:setBounds', (_e, bounds: BrowserBounds) =>
    browserManager?.setBounds(bounds),
  );
  ipcMain.handle('spacron:browser:setVisible', (_e, visible: boolean) =>
    browserManager?.setVisible(visible),
  );
  ipcMain.handle('spacron:browser:freeze', () => browserManager?.freeze() ?? { dataUrl: null });
  ipcMain.handle('spacron:browser:unfreeze', () => browserManager?.unfreeze());
  ipcMain.handle('spacron:browser:setZoomFactor', (_e, tabId: string, factor: number) =>
    browserManager?.setZoomFactor(tabId, factor),
  );
  ipcMain.handle('spacron:browser:setPageTheme', (_e, tabId: string, theme: unknown) => {
    if (theme === 'light' || theme === 'dark') return browserManager?.setPageTheme(tabId, theme);
  });
  ipcMain.handle('spacron:browser:setDefaultPageTheme', (_e, theme: unknown) => {
    if (theme === 'light' || theme === 'dark') return browserManager?.setDefaultPageTheme(theme);
  });
  ipcMain.handle('spacron:browser:setAgentBrowserAutoShow', (_e, enabled: unknown) => {
    agentCdp?.setDefaultAgentBrowserAutoShow(enabled !== false);
  });
  ipcMain.handle('spacron:browser:setSleepingTabs', (_e, tabs: unknown, parked: unknown) => {
    browserManager?.setSleepingTabs(tabs, parked);
  });
  ipcMain.handle('spacron:browser:prepareSleep', (_e, tabId: string) =>
    browserManager?.prepareSleep(tabId) ?? true,
  );
  ipcMain.handle('spacron:browser:setAgentChatPlaces', (_e, places: unknown) => {
    agentCdp?.setAgentChatPlaces(places);
  });
  ipcMain.handle(
    'spacron:browser:setDeviceEmulation',
    (_e, tabId: string, params: DeviceEmulationParams) =>
      browserManager?.setDeviceEmulation(tabId, params),
  );
  ipcMain.handle('spacron:browser:showMenu', (event, request: BrowserMenuRequest) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return window ? showControlMenu(window, request) : null;
  });
  ipcMain.handle('spacron:browser:editField', editFocusedField);
  ipcMain.handle('spacron:browser:answerPermission', (_e, id: string, answer: SitePermissionAnswer) =>
    browserManager?.sitePermissions.answer(id, answer),
  );
  ipcMain.handle('spacron:browser:showSitePermissions', (_e, tabId: string) =>
    browserManager?.showSitePermissions(tabId),
  );
  ipcMain.handle(
    'spacron:browser:toggleDevTools',
    (_e, tabId: string, mode: 'bottom' | 'right' | 'detach') =>
      browserManager?.toggleDevTools(tabId, mode),
  );
  ipcMain.handle('spacron:browser:setDesignMode', (_e, tabId: string, enabled: boolean) =>
    browserManager?.setDesignMode(tabId, enabled),
  );
  ipcMain.handle('spacron:browser:captureScreenshot', (_e, opts: Record<string, unknown>) =>
    browserManager?.captureScreenshot(opts as Parameters<BrowserManager['captureScreenshot']>[0]),
  );
  ipcMain.handle('spacron:browser:clearBrowsingData', (_e, partition?: string) =>
    browserManager?.clearBrowsingData(partition),
  );
  ipcMain.handle('spacron:browser:pauseAgentControl', (_e, tabId: string) =>
    agentCdp?.pauseTabForUser(tabId),
  );
  ipcMain.handle('spacron:browser:releaseAgentControl', (_e, agentId: string) =>
    agentId.startsWith('arena-')
      ? agentCdp?.releaseAgent(agentId, { closeHidden: true })
      : agentCdp?.endAgentTurn(agentId));
  ipcMain.handle('spacron:browser:resumeAgentControl', (_e, tabId: string) =>
    agentCdp?.resumeTabForAgent(tabId),
  );
  ipcMain.handle(
    'spacron:browser:callAgentTool',
    (_e, tool: string, args: Record<string, unknown>, ctx: AgentToolContext) => {
      if (!agentCdp) throw new Error('In-app browser CDP controller is not initialized');
      return agentCdp.callTool(tool, args, ctx);
    },
  );
  // Local bug recording + replay (no model calls, memory-only).
  ipcMain.handle('spacron:browser:bugStart', (_e, tabId: string) => {
    if (!bugRecorder) return { ok: false, error: 'Bug recorder is not available.' };
    return bugRecorder.start(String(tabId ?? ''));
  });
  ipcMain.handle('spacron:browser:bugStop', () => bugRecorder?.stop() ?? null);
  ipcMain.handle('spacron:browser:bugDiscard', () => bugRecorder?.discard() ?? null);
  ipcMain.handle('spacron:browser:bugGet', () => bugRecorder?.getSnapshot() ?? null);
  ipcMain.handle('spacron:browser:bugReplay', (_e, assertion: Partial<BugAssertion> | undefined) => {
    if (!bugRecorder) throw new Error('Bug recorder is not available.');
    const kind: BugAssertion['kind'] = assertion?.kind === 'urlPath' ? 'urlPath' : 'text';
    const value = typeof assertion?.value === 'string' ? assertion.value : '';
    if (Array.from(value).length > 1200) {
      throw new Error('Expected result is too long (1200 characters max).');
    }
    return bugRecorder.replay({ kind, value });
  });
  ipcMain.handle('spacron:browser:bugReplaySaved', (_e, request: unknown) => {
    if (!bugRecorder) throw new Error('Bug recorder is not available.');
    return bugRecorder.replaySaved(request);
  });
}

function registerDaemonShellHandlers(supervisor: DaemonSupervisor): void {
  supervisor.registerShellHandler('browser.openSignIn', async (params) => {
    const url = new URL(String(params.url ?? ''));
    if (url.protocol !== 'https:') throw new Error('Invalid sign-in URL');
    if (url.hostname === 'accounts.google.com') {
      await shell.openExternal(url.href);
      return { ok: true };
    }
    const win = new BrowserWindow({
      width: 760,
      height: 780,
      parent: mainWindow ?? undefined,
      title: 'Spacron sign-in',
      icon: getSystemAppIcon(),
      autoHideMenuBar: true,
      webPreferences: {
        partition: `spacron-sign-in-${randomUUID()}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    try {
      await win.loadURL(url.href);
    } catch {
      if (!win.isDestroyed()) win.close();
      throw new Error('Could not load the sign-in page');
    }
    return { ok: true };
  });

  supervisor.registerShellHandler('shell.openExternal', async (params) => {
    const target = String(params.target || '');
    if (!target) return;
    if (/^https?:\/\//i.test(target)) {
      await shell.openExternal(target);
    } else {
      await shell.openPath(target);
    }
    return { ok: true };
  });

  supervisor.registerShellHandler('notification.show', (params) => {
    showNativeNotification(String(params.title || 'Spacron'), String(params.body || ''));
    return { ok: true };
  });

  supervisor.registerShellHandler('webSession.connect', async (params) => {
    return connectWebSession(params as unknown as WebSessionConnectParams, getSystemAppIcon());
  });

  supervisor.registerShellHandler('desktop.indicator', (params) => {
    if (!params || Object.keys(params).length === 0 || !params.bounds) {
      desktopIndicator?.update(null);
    } else {
      desktopIndicator?.update(params as unknown as DesktopIndicatorState);
    }
    return { ok: true };
  });

  supervisor.registerShellHandler('desktop.stopShortcut', (params) => {
    setComputerUseStopShortcut(Boolean(params.enabled), () => {
      void daemon?.invoke('mcp_desktop_stop', {}).catch((error) => {
        console.error('[computer-use] Stop shortcut failed:', error);
      });
    });
    return { ok: true };
  });

  supervisor.registerShellHandler('browser.clearBrowsingData', async (params) => {
    await browserManager?.clearBrowsingData(
      typeof params.partition === 'string' ? params.partition : undefined,
    );
    return { ok: true };
  });

  supervisor.registerShellHandler('browser.captureScreenshot', async (params) => {
    if (!browserManager) throw new Error('BrowserManager not initialized');
    const x = typeof params.x === 'number' ? Math.max(0, Math.round(params.x)) : undefined;
    const y = typeof params.y === 'number' ? Math.max(0, Math.round(params.y)) : undefined;
    const width = typeof params.width === 'number' ? Math.round(params.width) : undefined;
    const height = typeof params.height === 'number' ? Math.round(params.height) : undefined;
    const rect =
      x !== undefined && y !== undefined && width && height
        ? { x, y, width, height }
        : undefined;
    return browserManager.captureScreenshot({ rect });
  });

  // Phase 4: Agent browser CDP calls routed from spacron-mcp & orchestrator via Rust daemon!
  supervisor.registerShellHandler('browser.agentCallTool', async (params) => {
    if (!agentCdp) throw new Error('In-app browser CDP controller is not initialized');
    const tool = String(params.tool || '');
    const args = (params.args && typeof params.args === 'object'
      ? params.args
      : {}) as Record<string, unknown>;
    const ctx: AgentToolContext = {
      agentId: String(params.agentId || params.conversation || 'default'),
      agentName: typeof params.agentName === 'string' ? params.agentName : undefined,
      tabId: typeof params.tabId === 'string' ? params.tabId : undefined,
      reuseActiveTab:
        typeof params.reuseActiveTab === 'boolean' ? params.reuseActiveTab : undefined,
      hidden: typeof params.hidden === 'boolean' ? params.hidden : undefined,
      partition: typeof params.partition === 'string' && params.partition ? params.partition : undefined,
      forceNewTab: typeof params.forceNewTab === 'boolean' ? params.forceNewTab : undefined,
    };
    return agentCdp.callTool(tool, args, ctx);
  });

  supervisor.registerShellHandler('browser.agentCloseSession', (params) => {
    const agentId = String(params.agentId || params.conversation || 'default');
    agentCdp?.releaseAgent(agentId, { closeHidden: Boolean(params.closeHidden) });
    return { ok: true };
  });

  // Phase 4: Offscreen HTML renderer replacing node_with_playwright() for html_preview / html_render
  supervisor.registerShellHandler('browser.renderHtmlOffscreen', async (params) => {
    return renderHtmlOffscreen(params as unknown as OffscreenRenderParams);
  });
}

function configureApplicationMenu(): void {
  // Electron's default application menu registers native accelerators
  // (CmdOrCtrl+Shift+R Force Reload, CmdOrCtrl+Shift+V Paste and Match Style,
  // CmdOrCtrl+=/CmdOrCtrl+-/CmdOrCtrl+0 native zoom, CmdOrCtrl+W Close) that
  // intercept Spacron's own shortcuts before the renderer handles them.
  if (process.platform === 'darwin') {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } else {
    Menu.setApplicationMenu(null);
  }
}

async function createMainWindow(): Promise<void> {
  const isMac = process.platform === 'darwin';
  const appIcon = getSystemAppIcon();
  const win = new BrowserWindow({
    title: 'Spacron',
    icon: appIcon,
    width: 1280,
    height: 820,
    minWidth: 640,
    minHeight: 480,
    resizable: true,
    maximizable: true,
    minimizable: true,
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    vibrancy: isMac ? 'under-window' : undefined,
    backgroundColor: '#101014',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      // A voice call can be started from the pill, which is another window.
      autoplayPolicy: 'no-user-gesture-required',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      // The sandboxed preload cannot ask for this itself.
      additionalArguments: [
        `--spacron-computer-name=${encodeURIComponent(os.hostname())}`,
        ...(SEPARATE_DASH_ENGINE ? [] : ['--spacron-dash-in-main']),
      ],
    },
  });

  let iconName = getSystemAppIconName();
  configureWindowsTaskbarIdentity(win, APP_ROOT, path.join(STATIC_DIR, `${iconName}.ico`));

  function updateSystemIcon() {
    if (win.isDestroyed()) return;
    const nextIconName = getSystemAppIconName();
    if (nextIconName === iconName) return;
    iconName = nextIconName;
    applyNativeIcon(getSystemAppIcon());
    configureWindowsTaskbarIdentity(win, APP_ROOT, path.join(STATIC_DIR, `${iconName}.ico`));
  }

  if (process.platform === 'win32') {
    // WM_SETTINGCHANGE also covers changing Windows mode while app mode stays fixed.
    win.hookWindowMessage(0x001a, () => setImmediate(updateSystemIcon));
  }

  // Security guard for DOM-embedded Chromium <webview> browser tabs:
  // strip any preload script, enforce sandbox + contextIsolation + webSecurity,
  // and restrict initial URLs to http(s) or about:blank.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    params.src = browserManager?.sleepingPages.resolveSource((params.src || '').trim()) ?? params.src;
    const src = (params.src || '').trim();
    if (src && src !== 'about:blank' && !/^https?:\/\//i.test(src)) {
      event.preventDefault();
    }
  });

  win.webContents.on('did-attach-webview', (_event, guest) => {
    void browserManager?.sleepingPages.restore(guest);
  });

  // Links that bypass the renderer's click handler still belong in Preview.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) emitToRenderer('app:open-web-link', url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!/^https?:\/\//i.test(url)) return;
    if (!app.isPackaged && new URL(url).origin === new URL(DEV_SERVER_URL).origin) return;
    event.preventDefault();
    emitToRenderer('app:open-web-link', url);
  });

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12' && !input.control && !input.meta && !input.alt && !input.shift) {
        event.preventDefault();
        win.webContents.toggleDevTools();
      }
    });
  }

  mainWindow = win;
  const page = win.webContents;
  appPages.attach('main', page);
  allowWindowClose = false;
  hasCloseRequestedListeners = false;
  browserManager = new BrowserManager(win, emitToRenderer, getSystemAppIcon);
  agentCdp = new AgentCdpController(browserManager);
  bugRecorder = new BugRecorder({
    getWebContents: (tabId) => browserManager?.getTabWebContents(tabId) ?? null,
    emit: (snapshot) => emitToRenderer('browser:bug-recording', snapshot),
    captureScreenshot: async (tabId) => {
      const shot = await browserManager?.captureScreenshot({ tabId });
      return shot ? { pngBase64: shot.pngBase64 } : null;
    },
  });

  // Main window reload or crash must not disturb the hidden Dash engine;
  // detachMain buffers Dash host requests until the main page attaches again.
  page.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
    if (isMainFrame && !inPlace) dashEngine?.detachMain();
  });
  page.on('render-process-gone', () => {
    dashEngine?.detachMain();
  });

  win.on('close', (e) => {
    if (allowWindowClose || !hasCloseRequestedListeners) return;
    e.preventDefault();
    emitToRenderer('window:close-requested', { quit: backgroundRun.quitting });
  });

  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
    // A launch in the background may show the window without a focus event.
    if (process.platform === 'win32' && !win.isFocused()) clearNativeNotifications();
  });

  win.on('resize', () => {
    emitToRenderer('window:resized', {});
  });
  win.on('focus', () => {
    emitToRenderer('window:focus-changed', { focused: true });
    clearNativeNotifications();
  });
  win.on('blur', () => {
    emitToRenderer('window:focus-changed', { focused: false });
  });

  const handleThemeUpdated = () => {
    updateSystemIcon();
    emitToRenderer('window:theme-changed', {
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    });
  };
  nativeTheme.on('updated', handleThemeUpdated);

  win.on('closed', () => {
    nativeTheme.off('updated', handleThemeUpdated);
    bugRecorder?.dispose();
    bugRecorder = null;
    browserManager?.destroyAll();
    dashEngine?.detachMain();
    appPages.detach('main', page);
    mainWindow = null;
    // The hidden Dash engine window stays open until the app quits, so closing
    // the main window for real (not hiding to tray) must end the app cleanly.
    if (!quitting && (process.platform !== 'darwin' || backgroundRun.quitting || allowWindowClose)) {
      app.quit();
    }
  });

  if (app.isPackaged) {
    await win.loadURL('spacron-app://app/index.html');
  } else {
    await win.loadURL(DEV_SERVER_URL);
  }
}

app.whenReady().then(async () => {
  if (!gotInstanceLock) return;
  if (factoryResetError) {
    const code = (factoryResetError as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: 'Factory reset paused',
        message: 'Windows could not clear a Spacron data folder.',
        detail: 'Quit any other Spacron window, including the old Tauri app, and close any agent or terminal using that folder. Then choose Retry.\n\n' + String(factoryResetError),
        buttons: ['Quit', 'Retry'],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
      });
      if (response === 1) {
        restartAfterFactoryReset();
        return;
      }
    } else {
      dialog.showErrorBox('Factory reset could not finish', String(factoryResetError));
    }
    app.exit(1);
    return;
  }
  void getPhoneLink().resume();
  if (process.platform === 'darwin') {
    const dockIcon = getSystemAppIcon();
    if (dockIcon) app.dock?.setIcon(dockIcon);
  }

  // Serve built Vite frontend (`dist/`) under `spacron-app://app/...` in packaged
  // builds so root-relative paths (`/assets/...`, `/icon.png`) resolve cleanly.
  const distRoot = path.resolve(APP_ROOT, 'dist');
  protocol.handle('spacron-app', async (request) => {
    try {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel = `${rel}index.html`;
      const candidate = path.resolve(distRoot, rel);
      const safePath =
        candidate === distRoot || candidate.startsWith(distRoot + path.sep)
          ? fs.existsSync(candidate) && fs.statSync(candidate).isFile()
            ? candidate
            : path.join(distRoot, 'index.html')
          : null;
      if (!safePath || !fs.existsSync(safePath)) {
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(safePath).toString());
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  // Proxy spacron-asset://local/?path=... directly to spacron-daemon with the
  // main-process bearer token (the renderer never sees the secret).
  protocol.handle('spacron-asset', async (request) => {
    try {
      const url = new URL(request.url);
      const filePath = url.searchParams.get('path') || '';
      if (!filePath || !daemon) {
        return new Response('Not found', { status: 404 });
      }
      const response = await daemon.fetchAsset(filePath, request.headers.get('range'));
      const origin = request.headers.get('origin');
      const rendererOrigin = app.isPackaged ? 'spacron-app://app' : new URL(DEV_SERVER_URL).origin;
      const headers = new Headers(response.headers);
      headers.append('Vary', 'Origin');
      // Allow the app to read wallpaper pixels through a canvas.
      if (origin === rendererOrigin) headers.set('Access-Control-Allow-Origin', rendererOrigin);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  // Serve verified self-updating Excalidraw bundles strictly from userData.
  protocol.handle(EXCALIDRAW_BUNDLE_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      const filePath = getExcalidrawUpdater().resolveBundleFile(url.pathname);
      if (!filePath) {
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(filePath).toString());
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  // Check for a newer Excalidraw bundle quietly in the background without
  // blocking startup; repeat every 6 hours while the app stays open.
  const EXCALIDRAW_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
  excalidrawStartupTimer = setTimeout(() => {
    excalidrawStartupTimer = null;
    void getExcalidrawUpdater().checkAndUpdate();
  }, 8_000);
  excalidrawPollTimer = setInterval(() => {
    void getExcalidrawUpdater().checkAndUpdate();
  }, EXCALIDRAW_CHECK_INTERVAL_MS);

  binaryBatcher = new BinaryChannelBatcher((channelId, bytes) => {
    appPages.toChannel('binary', channelId, bytes);
  });

  desktopIndicator = new DesktopIndicator(STATIC_DIR);
  agentPill = new AgentPill(
    path.join(STATIC_DIR, 'agent-pill.html'),
    path.join(__dirname, 'pill-preload.cjs'),
    (action) => {
      if (dashEngine) dashEngine.handlePillAction(action);
      else appPages.runsDash()?.send('spacron:event', 'pill:action', action);
    },
  );
  if (SEPARATE_DASH_ENGINE) {
    dashEngine = new DashEngine({
      pages: appPages,
      createWindow: () => {
        const dashWin = new BrowserWindow({
          width: 320,
          height: 240,
          show: false,
          skipTaskbar: true,
          focusable: false,
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            autoplayPolicy: 'no-user-gesture-required',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
            additionalArguments: [`--spacron-computer-name=${encodeURIComponent(os.hostname())}`],
          },
        });
        dashWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        dashWin.webContents.on('will-navigate', (event, url) => {
          if (!app.isPackaged && /^https?:\/\//i.test(url) && new URL(url).origin === new URL(DEV_SERVER_URL).origin) return;
          event.preventDefault();
        });
        const targetUrl = app.isPackaged ? 'spacron-app://app/dash.html' : `${DEV_SERVER_URL.replace(/\/+$/, '')}/dash.html`;
        void dashWin.loadURL(targetUrl).catch((error) => console.error('[dash] could not load engine page:', error));
        return dashWin;
      },
      updatePill: (state) => agentPill?.update(state) ?? { shortcut: null },
      stopDaemonDesktop: async () => {
        await daemon?.invoke('mcp_desktop_stop', {}).catch((error) => {
          console.error('[dash] could not stop desktop control:', error);
        });
      },
      closeDaemonAcp: async (id) => {
        await daemon?.invoke('acp_close', { id }).catch(() => undefined);
      },
      wakeMainWindow: () => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          void createMainWindow();
          return;
        }
        if (mainWindow.webContents.isCrashed()) {
          mainWindow.reload();
        }
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      },
    });
  }

  daemon = new DaemonSupervisor({
    onEvent: (event, payload) => {
      if (event === 'mcp:desktop-grant-request') {
        const req = payload as DesktopGrantRoutingPayload | null;
        if (!appPages.routeDesktopGrant(req, SEPARATE_DASH_ENGINE) && typeof req?.requestId === 'string') {
          void daemon?.invoke('mcp_desktop_grant_respond', { requestId: req.requestId, allow: false }).catch(() => undefined);
        }
        return;
      }
      if (dashEngine && event.startsWith('acp://') && event.endsWith('/exit')) {
        const acpId = Number(event.slice('acp://'.length, -'/exit'.length));
        if (Number.isFinite(acpId)) dashEngine.trackAcpClose(acpId);
      }
      appPages.broadcast(event, payload);
    },
    onChannelJson: (channelId, payload) => appPages.toChannel('json', channelId, payload),
    onChannelBinary: (channelId, bytes) => {
      binaryBatcher?.push(channelId, bytes);
    },
  });

  registerDaemonShellHandlers(daemon);
  registerIpcHandlers();
  await registerProfileTools(() => mainWindow);

  await daemon.start({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: APP_ROOT,
  });

  configureApplicationMenu();
  await createMainWindow();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  } else if (mainWindow && !mainWindow.isVisible() && !backgroundRun.quitting) {
    backgroundRun.show();
  }
});

function restartAfterFactoryReset(): void {
  if (!app.isPackaged && process.env.SPACRON_DEV_RESTART === '1') {
    app.exit(42);
    return;
  }
  app.relaunch({ args: app.isPackaged ? [] : [APP_ROOT] });
  app.exit(0);
}

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  unregisterAllShortcuts();
  if (excalidrawStartupTimer) {
    clearTimeout(excalidrawStartupTimer);
    excalidrawStartupTimer = null;
  }
  if (excalidrawPollTimer) {
    clearInterval(excalidrawPollTimer);
    excalidrawPollTimer = null;
  }
  void phoneLink?.stop();
  backgroundRun.dispose();
  dashEngine?.dispose();
  binaryBatcher?.dispose();
  desktopIndicator?.destroy();
  agentPill?.destroy();
  browserManager?.destroyAll();
  void (daemon?.stop() ?? Promise.resolve()).finally(() => {
    if (restartForFactoryReset) {
      restartAfterFactoryReset();
      return;
    }
    app.exit(0);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || backgroundRun.quitting) {
    app.quit();
  }
});
