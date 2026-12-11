import type { PairingPayload } from './pairing';

export const PROTOCOL = 'spacron.v1';

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
export type SocketFactory = (url: string, protocols: string[]) => WebSocket;

/**
 * Request/reply client for the desktop's phone gateway.
 * NOTE: React Native's WebSocket cannot pin a self-signed certificate. The
 * `socketFactory` seam is where a native pinning socket plugs in (needs a dev
 * client build); the default factory only works against a trusted certificate.
 */
export class GatewayClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(event: string, data: any) => void>();
  private stopped = false;
  private retry = 0;
  onState: (s: 'connecting' | 'online' | 'offline') => void = () => {};
  /** Which side answered: the laptop app, or the remote server (laptop off). */
  source: 'desktop' | 'server' | null = null;
  onSource: (s: 'desktop' | 'server' | null) => void = () => {};
  private reprobe: ReturnType<typeof setInterval> | null = null;

  constructor(
    private pairing: PairingPayload,
    private socketFactory: SocketFactory = (u, p) => new WebSocket(u, p),
  ) {}

  start(): void {
    this.stopped = false;
    void this.connectAny();
  }

  stop(): void {
    this.stopped = true;
    if (this.reprobe) clearInterval(this.reprobe);
    this.ws?.close();
    this.fail(new Error('closed'));
  }

  on(fn: (event: string, data: any) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  call<T = any>(method: string, params: unknown = {}, timeoutMs = 15000): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('offline'));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  private async connectAny(): Promise<void> {
    this.onState('connecting');
    // Prefer Tailscale (100.64.0.0/10) over the local network, also for older pairings.
    const isTs = (h: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || h.endsWith('.ts.net');
    const hosts = [...this.pairing.hosts].sort((a, b) => Number(isTs(b)) - Number(isTs(a)));
    for (const host of hosts) {
      if (this.stopped) return;
      if (await this.tryUrl(`wss://${host}:${this.pairing.port}`, this.pairing.token, 'desktop')) return;
    }
    const sv = this.pairing.server;
    if (sv && !this.stopped && (await this.tryUrl(sv.url, sv.token, 'server'))) return;
    this.scheduleRetry();
  }

  private tryUrl(url: string, token: string, source: 'desktop' | 'server', swap = false): Promise<boolean> {
    return new Promise((resolve) => {
      let opened = false;
      const ws = this.socketFactory(url, [PROTOCOL, `token.${token}`]);
      const giveUp = setTimeout(() => ws.close(), 4000);
      ws.onopen = () => {
        opened = true;
        clearTimeout(giveUp);
        const old = this.ws;
        this.ws = ws;
        if (swap && old) old.close();
        this.retry = 0;
        this.setSource(source);
        this.onState('online');
        resolve(true);
      };
      ws.onmessage = (m) => this.onFrame(String(m.data));
      ws.onerror = () => {};
      ws.onclose = () => {
        clearTimeout(giveUp);
        if (!opened) return resolve(false);
        if (this.ws !== ws) return; // replaced by a better connection
        this.ws = null;
        this.setSource(null);
        this.fail(new Error('offline'));
        this.onState('offline');
        this.scheduleRetry();
      };
    });
  }

  private setSource(s: 'desktop' | 'server' | null): void {
    if (this.reprobe) { clearInterval(this.reprobe); this.reprobe = null; }
    this.source = s;
    this.onSource(s);
    // On the server, look again for the laptop now and then and move back to it.
    if (s === 'server') {
      this.reprobe = setInterval(() => void this.probeDesktop(), 60000);
    }
  }

  private async probeDesktop(): Promise<void> {
    for (const host of this.pairing.hosts) {
      if (this.stopped || this.source !== 'server') return;
      if (await this.tryUrl(`wss://${host}:${this.pairing.port}`, this.pairing.token, 'desktop', true)) return;
    }
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.onState('offline');
    const delay = Math.min(30000, 1000 * 2 ** this.retry++);
    setTimeout(() => !this.stopped && void this.connectAny(), delay);
  }

  private onFrame(text: string): void {
    let f: any;
    try { f = JSON.parse(text); } catch { return; }
    if (typeof f.event === 'string') {
      this.listeners.forEach((l) => l(f.event, f.data));
      return;
    }
    const p = this.pending.get(f.id);
    if (!p) return;
    this.pending.delete(f.id);
    clearTimeout(p.timer);
    if (f.error) p.reject(new Error(f.error.message ?? f.error.code ?? 'error'));
    else p.resolve(f.result);
  }

  private fail(err: Error): void {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }
}
