import { contextBridge, ipcRenderer, webUtils } from 'electron';

// The isolated permission window cannot inherit the app's CSS variables.
function extensionDialogColors() {
  const style = getComputedStyle(document.body);
  const canvas = document.createElement('canvas').getContext('2d');
  if (!canvas) return {};
  const colors: Record<string, string> = {};
  for (const token of ['surface-menu', 'text-primary', 'text-secondary', 'border', 'bg-hover', 'bg-active',
    'button-bg', 'button-hover-bg', 'button-text', 'warning', 'accent']) {
    const value = style.getPropertyValue('--' + token).trim();
    if (value && CSS.supports('color', value)) {
      canvas.fillStyle = value;
      colors[token] = canvas.fillStyle;
    }
  }
  return colors;
}

type EventCallback = (payload: unknown) => void;
type ChannelCallback = (payload: unknown) => void;

/** Replies find their page by this name (native/appPages.ts). */
const PAGE = location.pathname.endsWith('/dash.html') ? 'dash' : 'main';

const eventListeners = new Map<string, Set<EventCallback>>();
const channelListeners = new Map<string, ChannelCallback>();

ipcRenderer.on('spacron:event', (_e, eventName: string, payload: unknown) => {
  const set = eventListeners.get(eventName);
  if (!set) return;
  for (const cb of Array.from(set)) {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[spacronBridge] listener error for '${eventName}':`, err);
    }
  }
});

ipcRenderer.on('spacron:channel-json', (_e, channelId: string, payload: unknown) => {
  const cb = channelListeners.get(channelId);
  if (cb) {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[spacronBridge] channel listener error for '${channelId}':`, err);
    }
  }
});

ipcRenderer.on('spacron:channel-binary', (_e, channelId: string, bytes: Uint8Array) => {
  const cb = channelListeners.get(channelId);
  if (cb) {
    try {
      // Deliver an ArrayBuffer slice matching Tauri's Channel<ArrayBuffer> contract.
      const ab =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      cb(ab);
    } catch (err) {
      console.error(`[spacronBridge] binary channel listener error for '${channelId}':`, err);
    }
  }
});

let nextChannelSeq = 1;

/** This computer's own name, handed over by the main process. */
function computerName(): string {
  const flag = '--spacron-computer-name=';
  const value = process.argv.find((arg) => arg.startsWith(flag))?.slice(flag.length) ?? '';
  try { return decodeURIComponent(value); } catch { return ''; }
}

const separateDashEngine = !process.argv.includes('--spacron-dash-in-main');

const bridge = {
  runtime: 'electron' as const,
  platform: process.platform,
  computerName: computerName(),

  async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const res = (await ipcRenderer.invoke('spacron:rpc', cmd, args ?? {})) as
      | { kind: 'json'; value: T }
      | { kind: 'binary'; bytes: Uint8Array }
      | { kind: 'error'; message: string };
    if (res.kind === 'error') throw new Error(`RPC '${cmd}': ${res.message}`);
    if (res && res.kind === 'binary') {
      const b = res.bytes;
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as unknown as T;
    }
    return (res as { kind: 'json'; value: T }).value;
  },

  listen(eventName: string, cb: EventCallback): () => void {
    let set = eventListeners.get(eventName);
    if (!set) {
      set = new Set();
      eventListeners.set(eventName, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) eventListeners.delete(eventName);
    };
  },

  emitLocal(eventName: string, payload?: unknown): void {
    ipcRenderer.send('spacron:emit-local', eventName, payload ?? null);
  },

  registerChannel(cb: ChannelCallback): { id: string; dispose: () => void } {
    const id = `ch_${PAGE}_${Date.now()}_${nextChannelSeq++}`;
    channelListeners.set(id, cb);
    return {
      id,
      dispose: () => {
        channelListeners.delete(id);
      },
    };
  },

  convertFileSrc(filePath: string): string {
    return `spacron-asset://local/?path=${encodeURIComponent(filePath)}`;
  },

  getPathForFile(file: File): string {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },

  window: {
    minimize: () => ipcRenderer.invoke('spacron:window:minimize'),
    unminimize: () => ipcRenderer.invoke('spacron:window:unminimize'),
    maximize: () => ipcRenderer.invoke('spacron:window:maximize'),
    unmaximize: () => ipcRenderer.invoke('spacron:window:unmaximize'),
    toggleMaximize: () => ipcRenderer.invoke('spacron:window:toggleMaximize'),
    isMaximized: () => ipcRenderer.invoke('spacron:window:isMaximized') as Promise<boolean>,
    isFocused: () => ipcRenderer.invoke('spacron:window:isFocused') as Promise<boolean>,
    isMinimized: () => ipcRenderer.invoke('spacron:window:isMinimized') as Promise<boolean>,
    isVisible: () => ipcRenderer.invoke('spacron:window:isVisible') as Promise<boolean>,
    show: () => ipcRenderer.invoke('spacron:window:show'),
    hide: () => ipcRenderer.invoke('spacron:window:hide'),
    hideToBackground: () => ipcRenderer.invoke('spacron:window:hideToBackground') as Promise<boolean>,
    close: () => ipcRenderer.invoke('spacron:window:close'),
    destroy: () => ipcRenderer.invoke('spacron:window:destroy'),
    setCloseInterceptor: (enabled: boolean) =>
      ipcRenderer.invoke('spacron:window:setCloseInterceptor', enabled),
    setIcon: (iconBytes: Uint8Array) => ipcRenderer.invoke('spacron:window:setIcon', iconBytes),
    setFocus: () => ipcRenderer.invoke('spacron:window:setFocus'),
    setTitle: (title: string) => ipcRenderer.invoke('spacron:window:setTitle', title),
    setSize: (width: number, height: number) =>
      ipcRenderer.invoke('spacron:window:setSize', width, height),
    setPosition: (x: number, y: number) =>
      ipcRenderer.invoke('spacron:window:setPosition', x, y),
    innerSize: () =>
      ipcRenderer.invoke('spacron:window:innerSize') as Promise<{ width: number; height: number }>,
    scaleFactor: () => ipcRenderer.invoke('spacron:window:scaleFactor') as Promise<number>,
    theme: () => ipcRenderer.invoke('spacron:window:theme') as Promise<'light' | 'dark'>,
    startDragging: () => ipcRenderer.invoke('spacron:window:startDragging'),
    currentMonitor: () => ipcRenderer.invoke('spacron:window:currentMonitor'),
    primaryMonitor: () => ipcRenderer.invoke('spacron:window:primaryMonitor'),
  },

  app: {
    getVersion: () => ipcRenderer.invoke('spacron:app:getVersion') as Promise<string>,
    homeDir: () => ipcRenderer.invoke('spacron:app:homeDir') as Promise<string>,
    tempDir: () => ipcRenderer.invoke('spacron:app:tempDir') as Promise<string>,
    relaunch: () => ipcRenderer.invoke('spacron:app:relaunch'),
    factoryReset: () => ipcRenderer.invoke('spacron:app:factoryReset'),
    exit: (code?: number) => ipcRenderer.invoke('spacron:app:exit', code ?? 0),
  },

  dialog: {
    open: (options?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:dialog:open', options ?? {}),
    save: (options?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:dialog:save', options ?? {}),
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:dialog:ask', message, options ?? {}) as Promise<boolean>,
    message: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:dialog:message', message, options ?? {}),
  },

  clipboard: {
    readText: () => ipcRenderer.invoke('spacron:clipboard:readText') as Promise<string>,
    writeText: (text: string) => ipcRenderer.invoke('spacron:clipboard:writeText', text),
    readImage: () =>
      ipcRenderer.invoke('spacron:clipboard:readImage') as Promise<{
        rgba: Uint8Array;
        width: number;
        height: number;
      } | null>,
    writeImage: (pngBytes: Uint8Array) =>
      ipcRenderer.invoke('spacron:clipboard:writeImage', pngBytes),
  },

  notification: {
    show: (title: string, body: string) =>
      ipcRenderer.invoke('spacron:notification:show', title, body),
  },

  shortcuts: {
    setSnapshot: (accelerator: string | null) =>
      ipcRenderer.invoke('spacron:shortcuts:setSnapshot', accelerator) as Promise<{ ok: boolean; error?: string }>,
  },

  pill: {
    update: (state: Record<string, unknown> | null) =>
      ipcRenderer.invoke('spacron:pill:update', state) as Promise<{ shortcut: string | null }>,
    level: (level: number) => ipcRenderer.send('spacron:pill:level', level),
    focus: () => ipcRenderer.send('spacron:pill:focus'),
  },

  ...(separateDashEngine ? {
    dash: {
      attachMain: () => ipcRenderer.invoke('spacron:dash:attachMain') as Promise<{ enabled: boolean; shortcut: string | null; busy: boolean }>,
      toggle: () => ipcRenderer.invoke('spacron:dash:toggle') as Promise<void>,
      setEnabled: (enabled: boolean, focus?: boolean) =>
        ipcRenderer.invoke('spacron:dash:setEnabled', Boolean(enabled), Boolean(focus)) as Promise<void>,
      setTheme: (theme: { bg: string; fg: string; accent?: string } | null) =>
        ipcRenderer.send('spacron:dash:setTheme', theme),
      syncSettings: (kind: string) =>
        ipcRenderer.send('spacron:dash:syncSettings', kind),
      ready: () => ipcRenderer.invoke('spacron:dash:ready') as Promise<{
        enabled: boolean;
        focus: boolean;
        recover: boolean;
        theme: { bg: string; fg: string; accent?: string } | null;
      }>,
      reportState: (state: { enabled: boolean; shortcut: string | null; busy: boolean }) =>
        ipcRenderer.send('spacron:dash:reportState', state),
      hostRequest: (request: { kind: 'openChat' | 'openSettings' | 'showError' | 'voiceHistory'; payload: Record<string, unknown> }) =>
        ipcRenderer.invoke('spacron:dash:hostRequest', request) as Promise<void>,
    },
  } : {}),

  snapshot: {
    capture: (mode: 'area' | 'screen') =>
      ipcRenderer.invoke('spacron:snapshot:capture', mode) as Promise<{ pngBase64: string; cropped: boolean } | null>,
  },

  updater: {
    check: () => ipcRenderer.invoke('spacron:updater:check'),
    downloadAndInstall: () => ipcRenderer.invoke('spacron:updater:downloadAndInstall'),
  },

  excalidraw: {
    getStatus: () => ipcRenderer.invoke('spacron:excalidraw:getStatus'),
    checkForUpdate: () => ipcRenderer.invoke('spacron:excalidraw:checkForUpdate'),
    reportFailure: (version: string) => ipcRenderer.invoke('spacron:excalidraw:reportFailure', version),
  },

  // Native Chromium in-app browser controls (Phase 3 & 4)
  browser: {
    attachTab: (
      tabId: string,
      webContentsId: number,
      opts?: { url?: string; partition?: string; projectId?: string; activate?: boolean; pageTheme?: 'light' | 'dark' },
    ) => ipcRenderer.invoke('spacron:browser:attachTab', tabId, webContentsId, opts ?? {}),
    detachTab: (tabId: string) => ipcRenderer.invoke('spacron:browser:detachTab', tabId),
    createTab: (opts?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:browser:createTab', opts ?? {}),
    listTabs: () => ipcRenderer.invoke('spacron:browser:listTabs'),
    selectTab: (tabId: string) => ipcRenderer.invoke('spacron:browser:selectTab', tabId),
    closeTab: (tabId: string) => ipcRenderer.invoke('spacron:browser:closeTab', tabId),
    navigate: (tabId: string, url: string) =>
      ipcRenderer.invoke('spacron:browser:navigate', tabId, url),
    goBack: (tabId: string) => ipcRenderer.invoke('spacron:browser:goBack', tabId),
    goForward: (tabId: string) => ipcRenderer.invoke('spacron:browser:goForward', tabId),
    reload: (tabId: string, ignoreCache?: boolean) =>
      ipcRenderer.invoke('spacron:browser:reload', tabId, Boolean(ignoreCache)),
    stop: (tabId: string) => ipcRenderer.invoke('spacron:browser:stop', tabId),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('spacron:browser:setBounds', bounds),
    setVisible: (visible: boolean) => ipcRenderer.invoke('spacron:browser:setVisible', visible),
    freeze: () =>
      ipcRenderer.invoke('spacron:browser:freeze') as Promise<{ dataUrl: string | null }>,
    unfreeze: () => ipcRenderer.invoke('spacron:browser:unfreeze'),
    setZoomFactor: (tabId: string, factor: number) =>
      ipcRenderer.invoke('spacron:browser:setZoomFactor', tabId, factor),
    setPageTheme: (tabId: string, theme: 'light' | 'dark') =>
      ipcRenderer.invoke('spacron:browser:setPageTheme', tabId, theme),
    setDefaultPageTheme: (theme: 'light' | 'dark') =>
      ipcRenderer.invoke('spacron:browser:setDefaultPageTheme', theme),
    setAgentBrowserAutoShow: (enabled: boolean) =>
      ipcRenderer.invoke('spacron:browser:setAgentBrowserAutoShow', Boolean(enabled)),
    setSleepingTabs: (tabs: unknown, parked?: string[]) => ipcRenderer.invoke('spacron:browser:setSleepingTabs', tabs, parked),
    prepareSleep: (tabId: string) => ipcRenderer.invoke('spacron:browser:prepareSleep', tabId),
    setAgentChatPlaces: (places: Record<string, 'behind' | 'elsewhere'>) =>
      ipcRenderer.invoke('spacron:browser:setAgentChatPlaces', places),
    setDeviceEmulation: (tabId: string, params: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:browser:setDeviceEmulation', tabId, params),
    showMenu: (request: unknown) => ipcRenderer.invoke('spacron:browser:showMenu', request),
    editField: (command: string) => ipcRenderer.invoke('spacron:browser:editField', command),
    answerPermission: (id: string, answer: string) => ipcRenderer.invoke('spacron:browser:answerPermission', id, answer),
    showSitePermissions: (tabId: string) => ipcRenderer.invoke('spacron:browser:showSitePermissions', tabId),
    toggleDevTools: (tabId: string, mode?: 'bottom' | 'right' | 'detach') =>
      ipcRenderer.invoke('spacron:browser:toggleDevTools', tabId, mode ?? 'detach'),
    setDesignMode: (tabId: string, enabled: boolean) =>
      ipcRenderer.invoke('spacron:browser:setDesignMode', tabId, enabled),
    captureScreenshot: (opts?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:browser:captureScreenshot', opts ?? {}),
    profileTools: (partition: string, request: { action: string }) =>
      ipcRenderer.invoke('spacron:browser:profileTools', partition, request,
        request.action === 'store' || request.action === 'folder' ? extensionDialogColors() : undefined),
    clearBrowsingData: (partition?: string) =>
      ipcRenderer.invoke('spacron:browser:clearBrowsingData', partition),
    pauseAgentControl: (tabId: string) =>
      ipcRenderer.invoke('spacron:browser:pauseAgentControl', tabId),
    releaseAgentControl: (agentId: string) => ipcRenderer.invoke('spacron:browser:releaseAgentControl', agentId),
    resumeAgentControl: (tabId: string) =>
      ipcRenderer.invoke('spacron:browser:resumeAgentControl', tabId),
    callAgentTool: (tool: string, args: Record<string, unknown>, ctx?: Record<string, unknown>) =>
      ipcRenderer.invoke('spacron:browser:callAgentTool', tool, args, ctx ?? {}),
    // Local bug recording + replay (memory-only, no model calls).
    bugRecorder: {
      start: (tabId: string) => ipcRenderer.invoke('spacron:browser:bugStart', tabId),
      stop: () => ipcRenderer.invoke('spacron:browser:bugStop'),
      discard: () => ipcRenderer.invoke('spacron:browser:bugDiscard'),
      get: () => ipcRenderer.invoke('spacron:browser:bugGet'),
      replay: (assertion: { kind: 'text' | 'urlPath'; value: string }) =>
        ipcRenderer.invoke('spacron:browser:bugReplay', assertion),
      replaySaved: (request: {
        tabId: string;
        startUrl: string;
        steps: unknown[];
        assertion?: { kind: 'text' | 'urlPath'; value: string } | null;
      }) => ipcRenderer.invoke('spacron:browser:bugReplaySaved', request),
    },
  },
};

contextBridge.exposeInMainWorld('__spacronBridge', bridge);
