import { getElectronBridge } from '../bridge';

export class LogicalSize {
  readonly type = 'Logical';
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

export class LogicalPosition {
  readonly type = 'Logical';
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

export class PhysicalSize {
  readonly type = 'Physical';
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

export class PhysicalPosition {
  readonly type = 'Physical';
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

type DragDropPayload =
  | { type: 'enter'; paths: string[]; position: { x: number; y: number } }
  | { type: 'over'; position: { x: number; y: number } }
  | { type: 'drop'; paths: string[]; position: { x: number; y: number } }
  | { type: 'leave' };

type DragDropHandler = (event: { payload: DragDropPayload }) => void;

const dragDropHandlers = new Set<DragDropHandler>();
let domDndWired = false;

// Drops whose files were all resolved to OS paths and broadcast to the
// `onDragDropEvent` listeners. The same drop still bubbles to React `onDrop`
// handlers, which would attach the file a second time — they check this first.
const bridgeHandledDrops = new WeakSet<DataTransfer>();
export function isBridgeHandledDrop(dt: DataTransfer | null | undefined): boolean {
  return Boolean(dt && bridgeHandledDrops.has(dt));
}

function ensureDomDragDropBridge(): void {
  if (domDndWired || typeof window === 'undefined') return;
  domDndWired = true;
  const bridge = getElectronBridge();
  if (!bridge) return;

  const extractPaths = (dt: DataTransfer | null): string[] => {
    if (!dt || !dt.files || dt.files.length === 0) return [];
    const paths: string[] = [];
    for (const file of Array.from(dt.files)) {
      const p = bridge.getPathForFile(file);
      if (p) paths.push(p);
    }
    return paths;
  };

  let dragDepth = 0;
  window.addEventListener(
    'dragenter',
    (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      if (dragDepth === 1) {
        const paths = extractPaths(e.dataTransfer);
        const pos = { x: e.clientX, y: e.clientY };
        for (const h of dragDropHandlers) {
          h({ payload: { type: 'enter', paths, position: pos } });
        }
      }
    },
    true,
  );

  window.addEventListener(
    'dragover',
    (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      const pos = { x: e.clientX, y: e.clientY };
      for (const h of dragDropHandlers) {
        h({ payload: { type: 'over', position: pos } });
      }
    },
    true,
  );

  window.addEventListener(
    'dragleave',
    () => {
      if (dragDepth <= 0) return;
      dragDepth--;
      if (dragDepth === 0) {
        for (const h of dragDropHandlers) {
          h({ payload: { type: 'leave' } });
        }
      }
    },
    true,
  );

  window.addEventListener(
    'drop',
    (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth = 0;
      const paths = extractPaths(e.dataTransfer);
      const pos = { x: e.clientX, y: e.clientY };
      if (e.dataTransfer && dragDropHandlers.size > 0 && paths.length > 0 && paths.length === e.dataTransfer.files.length) {
        bridgeHandledDrops.add(e.dataTransfer);
      }
      for (const h of dragDropHandlers) {
        h({ payload: { type: 'drop', paths, position: pos } });
      }
    },
    true,
  );
}

type CloseRequestedEvent = {
  preventDefault(): void;
  isPreventDefault(): boolean;
  /** The app is quitting, so the window must not stay around. */
  quit?: boolean;
};

type CloseRequestedHandler = (event: CloseRequestedEvent) => void | Promise<void>;

const closeRequestedHandlers = new Set<CloseRequestedHandler>();
let closeListenerWired = false;

function ensureCloseListenerBridge(): void {
  if (closeListenerWired) return;
  const bridge = getElectronBridge();
  if (!bridge) return;
  closeListenerWired = true;
  bridge.listen('window:close-requested', (payload) => {
    void (async () => {
      let prevented = false;
      const ev: CloseRequestedEvent = {
        preventDefault() {
          prevented = true;
        },
        isPreventDefault() {
          return prevented;
        },
        quit: Boolean((payload as { quit?: boolean } | null)?.quit),
      };
      for (const h of Array.from(closeRequestedHandlers)) {
        try {
          await h(ev);
        } catch (err) {
          console.error('[window shim] onCloseRequested handler failed:', err);
        }
      }
      if (!prevented) {
        await bridge.window.destroy();
      }
    })();
  });
}

function createElectronWindowHandle() {
  const bridge = getElectronBridge()!;
  return {
    label: 'main',
    minimize: () => bridge.window.minimize(),
    unminimize: () => bridge.window.unminimize(),
    maximize: () => bridge.window.maximize(),
    unmaximize: () => bridge.window.unmaximize(),
    toggleMaximize: () => bridge.window.toggleMaximize(),
    isMaximized: () => bridge.window.isMaximized(),
    isFocused: () => bridge.window.isFocused(),
    isMinimized: () => bridge.window.isMinimized(),
    isVisible: () => bridge.window.isVisible(),
    show: () => bridge.window.show(),
    hide: () => bridge.window.hide(),
    close: () => bridge.window.close(),
    destroy: () => bridge.window.destroy(),
    setFocus: () => bridge.window.setFocus(),
    setTitle: (title: string) => bridge.window.setTitle(title),
    setIcon: async (icon: Uint8Array | ArrayBuffer | number[] | string) => {
      if (icon instanceof Uint8Array) {
        await bridge.window.setIcon(icon);
      } else if (icon instanceof ArrayBuffer) {
        await bridge.window.setIcon(new Uint8Array(icon));
      } else if (Array.isArray(icon)) {
        await bridge.window.setIcon(new Uint8Array(icon));
      }
    },
    setSize: (size: { width: number; height: number }) =>
      bridge.window.setSize(size.width, size.height),
    setPosition: (pos: { x: number; y: number }) => bridge.window.setPosition(pos.x, pos.y),
    innerSize: () => bridge.window.innerSize(),
    scaleFactor: () => bridge.window.scaleFactor(),
    theme: () => bridge.window.theme(),
    startDragging: () => bridge.window.startDragging(),
    async onCloseRequested(cb: CloseRequestedHandler) {
      ensureCloseListenerBridge();
      closeRequestedHandlers.add(cb);
      await bridge.window.setCloseInterceptor(closeRequestedHandlers.size > 0);
      return () => {
        closeRequestedHandlers.delete(cb);
        void bridge.window.setCloseInterceptor(closeRequestedHandlers.size > 0);
      };
    },
    async onResized(cb: () => void) {
      return bridge.listen('window:resized', cb);
    },
    async onFocusChanged(cb: (ev: { payload: boolean }) => void) {
      return bridge.listen('window:focus-changed', (p) => {
        const focused = Boolean((p as { focused?: boolean } | null)?.focused);
        cb({ payload: focused });
      });
    },
    async onThemeChanged(cb: (ev: { payload: 'light' | 'dark' }) => void) {
      return bridge.listen('window:theme-changed', (p) => {
        const theme = (p as { theme?: 'light' | 'dark' } | null)?.theme ?? 'dark';
        cb({ payload: theme });
      });
    },
    async onDragDropEvent(cb: DragDropHandler) {
      ensureDomDragDropBridge();
      dragDropHandlers.add(cb);
      return () => {
        dragDropHandlers.delete(cb);
      };
    },
  };
}

function createNoopWindowHandle() {
  return {
    label: 'main',
    minimize: async () => {},
    unminimize: async () => {},
    maximize: async () => {},
    unmaximize: async () => {},
    toggleMaximize: async () => {},
    isMaximized: async () => false,
    isFocused: async () => true,
    isMinimized: async () => false,
    isVisible: async () => true,
    show: async () => {},
    hide: async () => {},
    close: async () => {},
    destroy: async () => {},
    setFocus: async () => {},
    setTitle: async (_title: string) => {},
    setIcon: async (_icon: Uint8Array | ArrayBuffer | number[] | string) => {},
    setSize: async (_size: { width: number; height: number }) => {},
    setPosition: async (_pos: { x: number; y: number }) => {},
    innerSize: async () => ({ width: 1280, height: 800 }),
    scaleFactor: async () => 1,
    theme: async (): Promise<'light' | 'dark'> => 'dark',
    startDragging: async () => {},
    onCloseRequested: async (_cb: CloseRequestedHandler) => () => {},
    onResized: async (_cb: () => void) => () => {},
    onFocusChanged: async (_cb: (ev: { payload: boolean }) => void) => () => {},
    onThemeChanged: async (_cb: (ev: { payload: 'light' | 'dark' }) => void) => () => {},
    onDragDropEvent: async (_cb: DragDropHandler) => () => {},
  };
}

export function getCurrentWindow() {
  if (getElectronBridge()) {
    return createElectronWindowHandle();
  }
  return createNoopWindowHandle();
}

export async function currentMonitor() {
  const bridge = getElectronBridge();
  return bridge ? bridge.window.currentMonitor() : null;
}

export async function primaryMonitor() {
  const bridge = getElectronBridge();
  return bridge ? bridge.window.primaryMonitor() : null;
}
