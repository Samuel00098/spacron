import { BrowserWindow, screen } from 'electron';
import path from 'node:path';

export interface IndicatorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IndicatorAnnotation {
  kind: 'circle' | 'box' | 'arrow' | 'label';
  x: number;
  y: number;
  width?: number;
  height?: number;
  fromX?: number;
  fromY?: number;
  label?: string;
  color: string;
}

export interface DesktopIndicatorState {
  agent?: string;
  action?: string;
  shortcut?: string;
  bounds: IndicatorBounds;
  /** The agent's cursor, as fractions of the window; absent leaves it in place. */
  pointer?: { x: number; y: number; action: 'move' | 'click'; glideMs?: number } | null;
  /** Temporary highlights drawn on top of the window; absent leaves existing ones alone. */
  annotations?: IndicatorAnnotation[];
  /** How long highlights stay visible before fading out (ms). */
  annotationsTtlMs?: number;
}

const PAD = 4;

const CURSOR_HTML = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
#d{position:fixed;left:0;top:0;width:0;height:0;will-change:transform}
#d i{position:absolute;left:-9px;top:-9px;width:18px;height:18px;border-radius:50%;background:#3b82f6;border:2px solid #fff;box-shadow:0 0 0 5px rgba(59,130,246,.3),0 2px 10px rgba(0,0,0,.5)}
#d b{position:absolute;left:16px;top:12px;white-space:nowrap;font:600 12px 'Segoe UI',system-ui,sans-serif;color:#fff;background:#2563eb;padding:3px 9px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.4)}
</style><div id="d"><i></i><b id="l"></b></div><script>
var d=document.getElementById('d'),l=document.getElementById('l');
window.__move=function(x,y,t){d.style.transform='translate('+x+'px,'+y+'px)';if(l.textContent!==t)l.textContent=t};
</script>`;


export class DesktopIndicator {
  private win: BrowserWindow | null = null;
  private indicatorHtmlPath: string;
  /** Set while the page loads: the newest state, sent once it can be shown. */
  private loading: { latest: string } | null = null;
  /** Follows the real pointer while the window is shown. */
  private cursorTimer: ReturnType<typeof setInterval> | null = null;
  private label = 'Control computer';
  private cursorWin: BrowserWindow | null = null;
  private lift = 0;

  constructor(staticDir: string) {
    this.indicatorHtmlPath = path.join(staticDir, 'desktop-indicator.html');
  }

  update(state: DesktopIndicatorState | null): void {
    if (!state || !state.bounds) {
      if (this.win && !this.win.isDestroyed()) {
        this.send('null');
        this.stopCursor();
        this.win.hide();
      }
      return;
    }

    const payloadJson = JSON.stringify(state);
    this.label = (state.action || state.agent || 'Control computer').slice(0, 60);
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
      const loading = { latest: payloadJson };
      this.loading = loading;
      this.win.webContents.once('did-finish-load', () => {
        if (this.loading !== loading) return;
        this.loading = null;
        if (loading.latest !== payloadJson) this.send(loading.latest);
      });
      void this.win.loadFile(this.indicatorHtmlPath, { hash: fragment });
      this.win.on('closed', () => {
        this.win = null;
        this.loading = null;
      });
    } else {
      this.send(payloadJson);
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
    this.startCursor();
  }

  private startCursor(): void {
    if (this.cursorTimer) return;
    this.cursorTimer = setInterval(() => {
      const win = this.ensureCursorWin();
      const at = screen.getCursorScreenPoint();
      const area = screen.getDisplayNearestPoint(at).bounds;
      const box = win.getBounds();
      if (box.x !== area.x || box.y !== area.y || box.width !== area.width || box.height !== area.height) {
        win.setBounds(area);
      }
      if (!win.isVisible()) win.showInactive();
      // The taskbar, Start and Search are topmost too and take the top spot when
      // clicked, so claim it again about once a second.
      if (++this.lift % 30 === 1) {
        win.setAlwaysOnTop(true, 'screen-saver');
        win.moveTop();
      }
      void win.webContents
        .executeJavaScript(`window.__move && window.__move(${at.x - area.x}, ${at.y - area.y}, ${JSON.stringify(this.label)})`)
        .catch(() => {});
    }, 33);
  }

  private stopCursor(): void {
    if (this.cursorTimer) clearInterval(this.cursorTimer);
    this.cursorTimer = null;
    if (this.cursorWin && !this.cursorWin.isDestroyed()) this.cursorWin.hide();
  }

  /** A click-through layer over the whole screen, so the marker shows on the taskbar and Search too. */
  private ensureCursorWin(): BrowserWindow {
    if (this.cursorWin && !this.cursorWin.isDestroyed()) return this.cursorWin;
    const win = new BrowserWindow({
      title: 'Spacron — agent cursor',
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      hasShadow: false,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(CURSOR_HTML));
    win.on('closed', () => {
      this.cursorWin = null;
    });
    this.cursorWin = win;
    return win;
  }

  private send(json: string): void {
    if (this.loading) {
      this.loading.latest = json;
      return;
    }
    void this.win?.webContents
      .executeJavaScript(`window.__spacronIndicator && window.__spacronIndicator(${json})`)
      .catch(() => {});
  }

  destroy(): void {
    this.stopCursor();
    if (this.cursorWin && !this.cursorWin.isDestroyed()) this.cursorWin.destroy();
    this.cursorWin = null;
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }
}
