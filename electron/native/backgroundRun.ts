import { app, BrowserWindow, Menu, NativeImage, Tray } from 'electron';

/** A closed window gets this long to save before the app quits without it. */
const QUIT_BUDGET_MS = 10_000;
const TRAY_ICON_SIZE = process.platform === 'darwin' ? 18 : 16;

/**
 * Keeps Spacron running with its window closed.
 *
 * The computer agent, the chats and the terminals all live in the main window's
 * page, so closing hides that window instead of destroying it. The tray icon is
 * the way back in and the way to really quit.
 */
export class BackgroundRun {
  private tray: Tray | null = null;
  private quitRequested = false;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly getIcon: () => NativeImage | undefined,
  ) {}

  /** True once the next close must end the app instead of hiding it. */
  get quitting(): boolean {
    return this.quitRequested;
  }

  /** Hides the window. False when there would be no way back to it. */
  hide(): boolean {
    const win = this.window();
    if (!win || this.quitRequested || !this.showTray()) return false;
    if (process.platform === 'darwin' && win.isFullScreen()) {
      // Hiding a full-screen window leaves its empty black space behind.
      win.once('leave-full-screen', () => win.hide());
      win.setFullScreen(false);
    } else {
      win.hide();
    }
    return true;
  }

  show(): void {
    const win = this.window();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  /** The next close is a real one, for quits that close the window themselves. */
  allowQuit(): void {
    this.quitRequested = true;
  }

  /** Closes the window the normal way, so the page saves first, then quits. */
  quit(): void {
    this.allowQuit();
    const win = this.window();
    if (!win) {
      app.quit();
      return;
    }
    // A hidden page's timers are slowed down, and saving relies on them.
    win.webContents.setBackgroundThrottling(false);
    setTimeout(() => app.quit(), QUIT_BUDGET_MS);
    win.close();
  }

  dispose(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  private window(): BrowserWindow | null {
    const win = this.getWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  private showTray(): boolean {
    if (this.tray && !this.tray.isDestroyed()) return true;
    const icon = this.getIcon();
    if (!icon) return false;
    try {
      const tray = new Tray(icon.resize({ width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE }));
      tray.setToolTip('Spacron is running');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Spacron', click: () => this.show() },
        { type: 'separator' },
        { label: 'Quit Spacron', click: () => this.quit() },
      ]));
      // On a Mac a click opens the menu.
      if (process.platform !== 'darwin') tray.on('click', () => this.show());
      this.tray = tray;
      return true;
    } catch (error) {
      console.error('[background] could not add the tray icon:', error);
      return false;
    }
  }
}
