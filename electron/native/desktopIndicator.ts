import { BrowserWindow, screen } from 'electron';
import path from 'node:path';

export interface IndicatorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopIndicatorState {
  agent?: string;
  action?: string;
  shortcut?: string;
  bounds: IndicatorBounds;
}

const PAD = 4;

export class DesktopIndicator {
  private win: BrowserWindow | null = null;
  private indicatorHtmlPath: string;

  constructor(staticDir: string) {
    this.indicatorHtmlPath = path.join(staticDir, 'desktop-indicator.html');
  }

  update(state: DesktopIndicatorState | null): void {
    if (!state || !state.bounds) {
      if (this.win && !this.win.isDestroyed()) {
        this.win.hide();
      }
      return;
    }

    const payloadJson = JSON.stringify(state);
    if (!this.win || this.win.isDestroyed()) {
      this.win = new BrowserWindow({
        title: 'Spacron — agent in control',
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        hasShadow: false,
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.win.setIgnoreMouseEvents(true, { forward: true });
      this.win.setAlwaysOnTop(true, 'screen-saver');
      const fragment = encodeURIComponent(payloadJson);
      void this.win.loadFile(this.indicatorHtmlPath, { hash: fragment });
      this.win.on('closed', () => {
        this.win = null;
      });
    } else {
      void this.win.webContents
        .executeJavaScript(
          `window.__spacronIndicator && window.__spacronIndicator(${payloadJson})`,
        )
        .catch(() => {});
    }

    const dipRect =
      process.platform === 'win32'
        ? screen.screenToDipRect(this.win, {
            x: state.bounds.x - PAD,
            y: state.bounds.y - PAD,
            width: state.bounds.width + PAD * 2,
            height: state.bounds.height + PAD * 2,
          })
        : {
            x: Math.round(state.bounds.x - PAD),
            y: Math.round(state.bounds.y - PAD),
            width: Math.round(state.bounds.width + PAD * 2),
            height: Math.round(state.bounds.height + PAD * 2),
          };

    this.win.setBounds(dipRect);
    this.win.showInactive();
  }

  destroy(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }
}
