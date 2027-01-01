export interface SpacronMonitorInfo {
  name?: string | null;
  size: { width: number; height: number };
  position: { x: number; y: number };
  scaleFactor: number;
  workArea?: {
    size: { width: number; height: number };
    position: { x: number; y: number };
  };
}

export interface SpacronBrowserTabInfo {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  partition: string;
  ownerAgent?: { sessionId: string; name: string } | null;
  agentPaused?: boolean;
}

import type {
  BugAssertion,
  BugRecorderSnapshot,
  BugRecorderStartResult,
  BugReplayResult,
} from '../services/bugRecorderTypes';

export type BrowserMenuRequest =
  | { kind: 'address'; hasSelection: boolean; hasText: boolean; canUndo: boolean }
  | { kind: 'tab'; hasOthers: boolean; hasRight: boolean };

export interface BrowserMenuResult {
  action:
    | 'emoji' | 'undo' | 'cut' | 'copy' | 'paste' | 'paste-and-go' | 'delete' | 'selectAll' | 'search-settings'
    | 'new-tab' | 'reload' | 'duplicate' | 'close' | 'close-others' | 'close-right';
  /** Clipboard text, for `paste-and-go` only. */
  text?: string;
}

export type SitePermission = 'notifications' | 'microphone' | 'camera' | 'location' | 'clipboard';
/** `dismiss` refuses this once and remembers nothing. */
export type SitePermissionAnswer = 'allow' | 'block' | 'dismiss';
export interface SitePermissionRequest {
  id: string;
  tabId: string;
  origin: string;
  kinds: SitePermission[];
}

export interface SpacronBridge {
  runtime: 'electron';
  platform: string;
  /** The computer's own name, as its system knows it. */
  computerName?: string;
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen(eventName: string, cb: (payload: unknown) => void): () => void;
  emitLocal(eventName: string, payload?: unknown): void;
  registerChannel(cb: (payload: unknown) => void): { id: string; dispose: () => void };
  convertFileSrc(filePath: string): string;
  getPathForFile(file: File): string;
  window: {
    minimize(): Promise<void>;
    unminimize(): Promise<void>;
    maximize(): Promise<void>;
    unmaximize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    isMaximized(): Promise<boolean>;
    isFocused(): Promise<boolean>;
    isMinimized(): Promise<boolean>;
    isVisible(): Promise<boolean>;
    show(): Promise<void>;
    hide(): Promise<void>;
    close(): Promise<void>;
    destroy(): Promise<void>;
    /** Hides the window behind a tray icon. False when no icon could be added. */
    hideToBackground?(): Promise<boolean>;
    setCloseInterceptor(enabled: boolean): Promise<void>;
    setIcon(iconBytes: Uint8Array): Promise<void>;
    setFocus(): Promise<void>;
    setTitle(title: string): Promise<void>;
    setSize(width: number, height: number): Promise<void>;
    setPosition(x: number, y: number): Promise<void>;
    innerSize(): Promise<{ width: number; height: number }>;
    scaleFactor(): Promise<number>;
    theme(): Promise<'light' | 'dark'>;
    startDragging(): Promise<void>;
    currentMonitor(): Promise<SpacronMonitorInfo | null>;
    primaryMonitor(): Promise<SpacronMonitorInfo | null>;
  };
  app: {
    getVersion(): Promise<string>;
    homeDir(): Promise<string>;
    tempDir(): Promise<string>;
    relaunch(): Promise<void>;
    factoryReset(): Promise<void>;
    exit(code?: number): Promise<void>;
  };
  dialog: {
    open(options?: Record<string, unknown>): Promise<string | string[] | null>;
    save(options?: Record<string, unknown>): Promise<string | null>;
    ask(message: string, options?: Record<string, unknown>): Promise<boolean>;
    message(message: string, options?: Record<string, unknown>): Promise<void>;
  };
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
    readImage(): Promise<{ rgba: Uint8Array; width: number; height: number } | null>;
    writeImage(pngBytes: Uint8Array): Promise<void>;
  };
  notification: {
    show(title: string, body: string): Promise<void>;
  };
  updater: {
    check(): Promise<{ available: boolean; version?: string; body?: string; date?: string }>;
    downloadAndInstall(): Promise<void>;
  };
  excalidraw?: {
    getStatus(): Promise<{
      bundledVersion: string;
      activeVersion: string | null;
      bundleUrl: string | null;
      latestKnownVersion: string | null;
      lastCheckedAt: number;
    }>;
    checkForUpdate(): Promise<{
      bundledVersion: string;
      activeVersion: string | null;
      bundleUrl: string | null;
      latestKnownVersion: string | null;
      lastCheckedAt: number;
      updated: boolean;
      error?: string;
    }>;
    reportFailure(version: string): Promise<{
      bundledVersion: string;
      activeVersion: string | null;
      bundleUrl: string | null;
      latestKnownVersion: string | null;
      lastCheckedAt: number;
    }>;
  };
  browser: {
    attachTab(
      tabId: string,
      webContentsId: number,
      opts?: { url?: string; partition?: string; projectId?: string; activate?: boolean; pageTheme?: 'light' | 'dark' },
    ): Promise<SpacronBrowserTabInfo | null>;
    detachTab(tabId: string): Promise<boolean>;
    createTab(opts?: Record<string, unknown>): Promise<SpacronBrowserTabInfo>;
    listTabs(): Promise<SpacronBrowserTabInfo[]>;
    selectTab(tabId: string): Promise<SpacronBrowserTabInfo | null>;
    closeTab(tabId: string): Promise<boolean>;
    navigate(tabId: string, url: string): Promise<SpacronBrowserTabInfo>;
    goBack(tabId: string): Promise<boolean>;
    goForward(tabId: string): Promise<boolean>;
    reload(tabId: string, ignoreCache?: boolean): Promise<void>;
    stop(tabId: string): Promise<void>;
    setBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<void>;
    setVisible(visible: boolean): Promise<void>;
    freeze(): Promise<{ dataUrl: string | null }>;
    unfreeze(): Promise<void>;
    setZoomFactor(tabId: string, factor: number): Promise<void>;
    setPageTheme(tabId: string, theme: 'light' | 'dark'): Promise<void>;
    setDefaultPageTheme?(theme: 'light' | 'dark'): Promise<void>;
    setAgentBrowserAutoShow?(enabled: boolean): Promise<void>;
    /** Pages that are listed but not loaded, so an agent or phone can ask for one. */
    setSleepingTabs?(tabs: Array<{ id: string; url: string; title: string; partition: string; projectId?: string }>, parked?: string[]): Promise<void>;
    /** Save a page before it is unloaded. False: it has unsaved typing or a job to do, so leave it loaded. */
    prepareSleep?(tabId: string): Promise<boolean>;
    setAgentChatPlaces?(places: Record<string, 'behind' | 'elsewhere'>): Promise<void>;
    setDeviceEmulation(tabId: string, params: Record<string, unknown>): Promise<void>;
    /** Shows a native right-click menu; null when it was dismissed. */
    showMenu?(request: BrowserMenuRequest): Promise<BrowserMenuResult | null>;
    editField?(command: BrowserMenuResult['action']): Promise<void>;
    answerPermission?(id: string, answer: SitePermissionAnswer): Promise<void>;
    /** Native menu with what the page's site may use. */
    showSitePermissions?(tabId: string): Promise<void>;
    toggleDevTools(tabId: string, mode?: 'bottom' | 'right' | 'detach'): Promise<boolean>;
    setDesignMode(tabId: string, enabled: boolean): Promise<void>;
    captureScreenshot(opts?: Record<string, unknown>): Promise<{
      pngBase64: string;
      width: number;
      height: number;
    }>;
    profileTools?(partition: string, request: {
      action: 'list' | 'store' | 'folder' | 'toggle' | 'remove' | 'import' | 'chrome' | 'open'; value?: string;
    }): Promise<{ message: string; chrome?: Array<{ id: string; name: string }>;
      items: Array<{ id: string; name: string; version: string; enabled: boolean; failed: boolean; canOpen: boolean }> }>;
    clearBrowsingData(partition?: string): Promise<void>;
    pauseAgentControl(tabId: string): Promise<void>;
    releaseAgentControl?: (agentId: string) => Promise<void>;
    resumeAgentControl(tabId: string): Promise<void>;
    callAgentTool(
      tool: string,
      args: Record<string, unknown>,
      ctx?: Record<string, unknown>,
    ): Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean }>;
    bugRecorder: {
      start(tabId: string): Promise<BugRecorderStartResult>;
      stop(): Promise<BugRecorderSnapshot | null>;
      discard(): Promise<BugRecorderSnapshot | null>;
      get(): Promise<BugRecorderSnapshot | null>;
      replay(assertion: BugAssertion): Promise<BugReplayResult>;
      replaySaved?(request: {
        tabId: string;
        startUrl: string;
        steps: unknown[];
        assertion?: BugAssertion | null;
      }): Promise<BugReplayResult>;
    };
  };
  shortcuts?: {
    setSnapshot(accelerator: string | null): Promise<{ ok: boolean; error?: string }>;
  };
  /** The computer agent's pill at the top of the screen; null hides it. */
  pill?: {
    update(state: object | null): Promise<{ shortcut: string | null }>;
    level(level: number): void;
    /** Put the cursor in the pill's text box. */
    focus(): void;
  };
  /** Bridge between the main window and the hidden Dash engine page (`dash.html`). */
  dash?: {
    attachMain(): Promise<{ enabled: boolean; shortcut: string | null; busy: boolean }>;
    toggle(): Promise<void>;
    setEnabled(enabled: boolean, focus?: boolean): Promise<void>;
    setTheme(theme: { bg: string; fg: string; accent?: string } | null): void;
    syncSettings(kind: string): void;
    ready(): Promise<{
      enabled: boolean;
      focus: boolean;
      recover: boolean;
      theme: { bg: string; fg: string; accent?: string } | null;
    }>;
    reportState(state: { enabled: boolean; shortcut: string | null; busy: boolean }): void;
    hostRequest(request: { kind: 'openChat' | 'openSettings' | 'showError' | 'voiceHistory'; payload: Record<string, unknown> }): Promise<void>;
  };
  snapshot?: {
    /** The screen under the cursor, or a box dragged on it. Null when cancelled. */
    capture(mode: 'area' | 'screen'): Promise<{ pngBase64: string; cropped: boolean } | null>;
  };
}

declare global {
  interface Window {
    __spacronBridge?: SpacronBridge;
  }
}

export function getElectronBridge(): SpacronBridge | null {
  if (typeof window === 'undefined') return null;
  return window.__spacronBridge ?? null;
}

export function isElectronRuntime(): boolean {
  return getElectronBridge() !== null;
}
