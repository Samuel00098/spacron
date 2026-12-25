import { BrowserWindow, globalShortcut, screen, type Display, type IpcMainEvent, type Rectangle } from 'electron';
import path from 'node:path';

/** Not Ctrl+Alt+<key>: on Windows that is AltGr. */
export const PILL_SHORTCUT = 'Alt+Shift+Space';
const EDGE_GAP = 6;
const START_SIZE = { width: 220, height: 44 };
const MAX_SIZE = { width: 520, height: 360 };

/** Nine places: `<top|middle|bottom>-<left|center|right>`. */
export const DEFAULT_SPOT = 'top-center';

/** Where that place is in a screen's usable area. The pill grows away from the edge it is at, and downwards from the middle. */
export function pillBounds(area: Rectangle, size: { width: number; height: number }, spot = DEFAULT_SPOT): Rectangle {
  const side = (value: number, max: number) => Math.min(max, Math.max(1, Math.ceil(Number.isFinite(value) ? value : 1)));
  const width = side(size.width, Math.min(MAX_SIZE.width, area.width));
  const height = side(size.height, Math.min(MAX_SIZE.height, area.height));
  const [row, column] = spot.split('-');
  const along = (place: string, start: number, room: number) => Math.round(
    place === 'top' || place === 'left' ? start + Math.min(EDGE_GAP, room)
      : place === 'bottom' || place === 'right' ? start + Math.max(0, room - EDGE_GAP) : start + room / 2,
  );
  // In the middle its top line stays still while the rest opens below it.
  const y = row === 'middle'
    ? Math.round(area.y + Math.max(0, Math.min((area.height - START_SIZE.height) / 2, area.height - height - EDGE_GAP)))
    : along(row, area.y, area.height - height);
  return { x: along(column, area.x, area.width - width), y, width, height };
}

/** The place nearest to where the pill was let go. */
export function nearestSpot(area: Rectangle, bounds: Rectangle): string {
  const third = (centre: number, names: string[]) => names[Math.min(2, Math.max(0, Math.floor(centre * 3)))];
  const row = third((bounds.y + bounds.height / 2 - area.y) / area.height, ['top', 'middle', 'bottom']);
  return `${row}-${third((bounds.x + bounds.width / 2 - area.x) / area.width, ['left', 'center', 'right'])}`;
}

/**
 * The computer agent's pill: a small window above every app, at the top of
 * the screen until it is dragged elsewhere. It can take focus only while it shows its text box, so the app an
 * agent is working in keeps it. All logic lives in the main window
 * (`src/lib/services/agent-pill.ts`); this only draws the state it is given and
 * passes clicks and typed text back.
 */
export class AgentPill {
  private win: BrowserWindow | null = null;
  private state: Record<string, unknown> | null = null;
  private display: Display | null = null;
  private size = START_SIZE;
  private spot = DEFAULT_SPOT;
  /** While dragged: from the mouse to the window's corner, and whether it has moved. */
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private shortcutOk = false;
  private hovered = false;
  private focusable = false;
  /** Set until the page has drawn itself once. */
  private loading = false;
  private wantsFocus = false;

  constructor(
    private readonly htmlPath: string,
    private readonly preloadPath: string,
    private readonly onAction: (action: { id: string; text?: string }) => void,
  ) {}

  /** Show, redraw, or (null) hide the pill. Returns whether its shortcut works. */
  update(state: Record<string, unknown> | null): { shortcut: string | null } {
    this.state = state;
    if (!state) {
      this.destroy();
      return { shortcut: null };
    }
    if (!this.win) this.create();
    else this.win.webContents.send('pill:state', state);
    this.applyClickThrough();
    this.applyFocusable();
    return { shortcut: this.shortcutOk ? PILL_SHORTCUT : null };
  }

  /** Put the cursor in the text box, once there is one. */
  focus(): void {
    this.wantsFocus = true;
    if (!this.win || this.loading) return;
    this.wantsFocus = false;
    if (this.focusable) this.win.focus();
  }

  level(value: number): void {
    this.win?.webContents.send('pill:level', value);
  }

  /** A message from a pill page. Anything not sent by our own window is ignored. */
  handle(event: IpcMainEvent, type: unknown, value: unknown): void {
    if (!this.win || event.sender !== this.win.webContents) return;
    if (type === 'ready') {
      this.win.webContents.send('pill:state', this.state);
    } else if (type === 'size') {
      const size = value as { width?: unknown; height?: unknown } | null;
      this.size = { width: Number(size?.width), height: Number(size?.height) };
      this.place();
      this.win.showInactive();
      this.loading = false;
      if (this.wantsFocus) this.focus();
    } else if (type === 'hover') {
      this.hovered = value === true;
      this.applyClickThrough();
    } else if (type === 'drag') {
      this.dragged(value);
    } else if (type === 'blur') {
      this.win.blur();
    } else if (type === 'action') {
      const { id, text } = (value ?? {}) as { id?: unknown; text?: unknown };
      if (typeof id !== 'string') return;
      this.onAction({ id: id.slice(0, 100), ...(typeof text === 'string' ? { text: text.slice(0, 20_000) } : {}) });
    }
  }

  destroy(): void {
    if (this.shortcutOk) globalShortcut.unregister(PILL_SHORTCUT);
    this.shortcutOk = false;
    this.hovered = false;
    this.focusable = false;
    this.wantsFocus = false;
    this.drag = null;
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy();
  }

  private create(): void {
    this.display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    // Only here: later states may have been sent before the last drag was known.
    if (typeof this.state?.spot === 'string') this.spot = this.state.spot;
    const win = new BrowserWindow({
      ...pillBounds(this.display.workArea, this.size, this.spot),
      title: 'Spacron agent',
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    this.loading = true;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // The user is about to ask something: the agent looks at the screen now.
    win.on('focus', () => this.onAction({ id: 'look' }));
    win.on('closed', () => { if (this.win === win) this.win = null; });
    void win.loadFile(this.htmlPath).catch((error) => console.error('[pill] could not load:', error));
    try {
      this.shortcutOk = globalShortcut.register(PILL_SHORTCUT, () => {
        this.display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        this.place();
        this.onAction({ id: 'talk' });
      });
    } catch (error) {
      console.error('[pill] could not register the shortcut:', error);
    }
  }

  private dragged(step: unknown): void {
    if (!this.win) return;
    const mouse = screen.getCursorScreenPoint();
    const bounds = this.win.getBounds();
    if (step === 'start') {
      this.drag = { x: bounds.x - mouse.x, y: bounds.y - mouse.y, moved: false };
    } else if (step === 'move' && this.drag) {
      const x = mouse.x + this.drag.x;
      const y = mouse.y + this.drag.y;
      // A shaky click is not a drag.
      if (!this.drag.moved && Math.hypot(x - bounds.x, y - bounds.y) < 5) return;
      this.drag.moved = true;
      // With its size: on a scaled screen, moving alone makes a window grow.
      const { width, height } = pillBounds(screen.getDisplayNearestPoint(mouse).workArea, this.size);
      this.win.setBounds({ x, y, width, height });
    } else if (step === 'end' && this.drag) {
      const { moved } = this.drag;
      this.drag = null;
      if (moved) {
        this.display = screen.getDisplayNearestPoint(mouse);
        this.spot = nearestSpot(this.display.workArea, bounds);
        this.onAction({ id: 'moved', text: this.spot });
      }
      this.place();
    }
  }

  private place(): void {
    if (!this.win || !this.display || this.drag) return;
    // The screen may have been unplugged or rescaled since.
    const display = screen.getAllDisplays().find((entry) => entry.id === this.display?.id) ?? screen.getPrimaryDisplay();
    this.win.setBounds(pillBounds(display.workArea, this.size, this.spot));
  }

  private applyFocusable(): void {
    const focusable = Boolean(this.state?.compose);
    if (!this.win || focusable === this.focusable) return;
    this.focusable = focusable;
    // Hands the keyboard back to the app the user was in.
    if (!focusable && this.win.isFocused()) this.win.blur();
    this.win.setFocusable(focusable);
    // Windows ties the two together.
    this.win.setSkipTaskbar(true);
  }

  /**
   * While an agent works, its clicks must reach the app under the pill (often a
   * tab bar), so the pill lets them through until a person rests the mouse on
   * it. Linux cannot report the mouse over a click-through window.
   */
  private applyClickThrough(): void {
    const through = this.state?.clickThrough === true && !this.hovered && process.platform !== 'linux';
    if (through) this.win?.setIgnoreMouseEvents(true, { forward: true });
    else this.win?.setIgnoreMouseEvents(false);
  }
}
