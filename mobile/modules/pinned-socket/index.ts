import { requireNativeModule } from 'expo-modules-core';

export type BackgroundAlertConfig = {
  hosts: string[];
  port: number;
  fingerprint: string;
  token: string;
  name: string;
  enabled: boolean;
};

type Native = {
  connect(id: number, url: string, protocols: string[], fingerprint: string): void;
  send(id: number, text: string): void;
  close(id: number): void;
  addListener(event: string, fn: (e: any) => void): { remove(): void };
  isBackgroundAlertsSupported?: () => boolean;
  isBackgroundAlertsRunning?: () => boolean;
  configureBackgroundAlerts?: (config: BackgroundAlertConfig | null) => boolean;
};

let native: Native | null = null;
/** Null in Expo Go / tests, where the native module is not compiled in. */
function load(): Native | null {
  if (native) return native;
  try { native = requireNativeModule<Native>('PinnedSocket'); } catch { native = null; }
  return native;
}

export function pinnedSocketAvailable(): boolean { return load() !== null; }

export function isBackgroundAlertsSupported(): boolean {
  try { return load()?.isBackgroundAlertsSupported?.() === true; } catch { return false; }
}

export function isBackgroundAlertsRunning(): boolean {
  try { return load()?.isBackgroundAlertsRunning?.() === true; } catch { return false; }
}

export function configureBackgroundAlerts(config: BackgroundAlertConfig | null): boolean {
  try { return load()?.configureBackgroundAlerts?.(config) === true; } catch { return false; }
}

let nextId = 1;

/** The subset of WebSocket that GatewayClient uses, backed by a certificate-pinned native socket. */
export class PinnedWebSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private id = nextId++;
  private subs: { remove(): void }[] = [];

  constructor(url: string, protocols: string[], fingerprint: string) {
    const n = load();
    if (!n) throw new Error('Pinned sockets need a Spacron dev-client build, not Expo Go.');
    const mine = (e: any) => e?.id === this.id;
    this.subs = [
      n.addListener('open', (e) => { if (mine(e)) { this.readyState = 1; this.onopen?.(); } }),
      n.addListener('message', (e) => { if (mine(e)) this.onmessage?.({ data: e.data }); }),
      n.addListener('error', (e) => { if (mine(e)) this.onerror?.(); }),
      n.addListener('close', (e) => {
        if (!mine(e)) return;
        this.readyState = 3;
        this.subs.forEach((s) => s.remove());
        this.onclose?.();
      }),
    ];
    n.connect(this.id, url, protocols, fingerprint);
  }

  send(text: string): void { load()?.send(this.id, text); }
  close(): void { this.readyState = 2; load()?.close(this.id); }
}
