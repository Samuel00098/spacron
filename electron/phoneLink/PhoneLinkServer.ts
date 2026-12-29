/**
 * Phone link gateway: a small TLS WebSocket server the (future) phone app
 * connects to. Off until the user turns it on in Settings > Phone.
 *
 * Security model
 *  - Each phone gets its own random token. Only the SHA-256 of it is stored, so
 *    a copy of the state file cannot be replayed. The phone sends the token as
 *    the `token.<TOKEN>` WebSocket subprotocol (never in the URL, so it never
 *    reaches a log).
 *  - The TLS certificate is self-signed and generated on first use. The QR code
 *    carries its SHA-256 fingerprint, and the phone pins it.
 *  - Only explicitly allowlisted methods are answered. This is
 *    not a generic invoke bridge.
 */
import { BrowserMirror, type MirrorSource } from './BrowserMirror';
import { DEFAULT_ALERT_PREFS, isExpoPushToken, sanitizePrefs, sendExpoPush, shouldAlert, type AlertKind, type AlertPrefs } from './pushAlerts';
import { createHash, randomBytes, randomUUID, timingSafeEqual, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';

export const PHONE_LINK_PROTOCOL = 'spacron.v1';
export const DEFAULT_PHONE_LINK_PORT = 47821;

/** Methods forwarded to the renderer, which owns agents, threads and the inbox. */
export const RENDERER_METHODS = new Set([
  'agents.status', 'agents.icons', 'projects.file', 'bots.files', 'tasks.github', 'tasks.github.detail', 'tasks.github.action', 'tasks.agents', 'tasks.sendToAgent', 'tasks.list', 'usage.limits', 'automations.runs',
  'projects.list', 'projects.icon.get', 'projects.icon.set', 'projects.reorder',
  'bots.list', 'bots.hide', 'bots.avatar.get', 'bots.avatar.set', 'bots.edit.get', 'bots.edit.models', 'bots.edit.save',
  'bots.groups.list', 'bots.groups.save', 'bots.groups.delete', 'bots.groups.clear', 'bots.groups.send',
  'bots.chat.history', 'bots.chat.new', 'bots.chat.send', 'bots.chat.stop', 'bots.chat.queue.remove', 'chats.list', 'chats.history', 'chats.media',
  'chats.create', 'chats.agents', 'chats.models', 'chats.models.add', 'chats.models.remove', 'chats.configure', 'chats.terminal', 'chats.answer', 'chats.send', 'chats.revise', 'chats.rewind', 'chats.compact', 'chats.reopen', 'chats.stop', 'chats.queue.remove',
  'chats.subagent.detail', 'chats.subagent.cancel', 'chats.subagent.reply',
  'chats.update', 'chats.details', 'chats.workspace', 'chats.merge', 'chats.menu', 'chats.export', 'chats.task', 'away.summary',
  'chats.delete', 'bots.chat.delete', 'terminals.list', 'terminals.agents',
  'terminals.launch', 'terminals.read', 'terminals.input',
  'arena.list', 'arena.models', 'arena.start', 'arena.rank', 'arena.judge.preview', 'arena.judge', 'arena.delete', 'arena.files',
  'desktop.prefs.get', 'desktop.prefs.set',
]);
const SLOW_METHODS = new Set(['projects.file', 'bots.files', 'tasks.github', 'tasks.github.detail', 'tasks.github.action', 'tasks.sendToAgent', 'chats.media', 'chats.models', 'chats.models.add', 'chats.models.remove', 'chats.configure', 'chats.terminal', 'chats.details', 'chats.workspace', 'chats.merge', 'chats.menu', 'chats.export', 'chats.task', 'chats.answer', 'chats.send', 'chats.revise', 'chats.rewind', 'chats.compact', 'chats.reopen', 'chats.subagent.detail', 'chats.subagent.cancel', 'chats.subagent.reply', 'bots.chat.history', 'bots.chat.new', 'bots.chat.send', 'bots.groups.list', 'bots.groups.save', 'bots.groups.delete', 'bots.groups.clear', 'bots.groups.send', 'bots.edit.models', 'bots.chat.delete', 'terminals.launch', 'arena.list', 'arena.models', 'arena.start', 'arena.rank', 'arena.judge.preview', 'arena.judge', 'arena.delete', 'arena.files']);
/** Answered in main, scoped to the calling phone. */
const DEVICE_METHODS = new Set(['push.register', 'alerts.listen', 'settings.get', 'settings.set']);

const REQUEST_TIMEOUT_MS = 10_000;
type ConnectionState = {
  mirror?: BrowserMirror;
  terminalId:number|null;
  upload?: {bot:boolean; chat:string; token:string; data:string};
};
const MAX_FRAME_BYTES = 256 * 1024;
const MAX_AUTH_FAILURES = 10;
const AUTH_WINDOW_MS = 60_000;
const MAX_QUEUED_ALERTS = 20;
const ALERT_QUEUE_TTL_MS = 30 * 60_000;

interface QueuedAlert {
  id: string;
  kind: AlertKind;
  title: string;
  body: string;
  at: number;
}

export interface PhoneDevice {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastSeen: number | null;
  /** Expo push token, registered by the phone after pairing. */
  pushToken?: string | null;
  /** Whether the phone opted in to live WebSocket / push alerts. */
  alertsEnabled?: boolean;
  alerts?: AlertPrefs;
}

export interface PublicPhoneDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number | null;
  connected: boolean;
  pushRegistered: boolean;
  alerts: AlertPrefs;
}

interface PersistedState {
  enabled: boolean;
  port: number;
  devices: PhoneDevice[];
}

export interface PairingPayload {
  v: 1;
  /** Candidate hosts, most likely first. */
  hosts: string[];
  port: number;
  /** SHA-256 of the TLS certificate (colon-separated hex). */
  fingerprint: string;
  token: string;
  deviceId: string;
  name: string;
}

export interface PhoneLinkStatus {
  enabled: boolean;
  listening: boolean;
  port: number;
  hosts: string[];
  fingerprint: string | null;
  error: string | null;
  devices: PublicPhoneDevice[];
}

export interface PhoneLinkOptions {
  browser?: () => MirrorSource | null;
  dataDir: string;
  /** Ask the renderer to answer an allowlisted request. */
  askRenderer: (reqId: string, method: string, params: unknown) => void;
  /** Optional at-rest protection for the private key (Electron safeStorage). */
  protect?: { encrypt: (plain: string) => Buffer; decrypt: (data: Buffer) => string } | null;
  generateCert?: () => Promise<{ cert: string; key: string }>;
  /** Test hook: replaces the Expo sender. */
  sendPush?: (tokens: string[], title: string, body: string) => Promise<boolean>;
  hostname?: () => string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

/** Extract `token.<TOKEN>` from a Sec-WebSocket-Protocol header. */
export function tokenFromProtocolHeader(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  for (const part of raw.split(',')) {
    const p = part.trim();
    if (p.startsWith('token.') && p.length > 6) return p.slice(6);
  }
  return null;
}

export function lanHosts(extra?: string): string[] {
  const lan: string[] = [];
  const tailscale: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.family !== 'IPv4' || nic.internal) continue;
      const [a, b] = nic.address.split('.').map(Number);
      // 100.64.0.0/10 is Tailscale's CGNAT range.
      if (a === 100 && b >= 64 && b <= 127) tailscale.push(nic.address);
      else lan.push(nic.address);
    }
  }
  // Tailscale first: it keeps working when the phone leaves the home Wi-Fi or the router misbehaves.
  return [...tailscale, ...lan, ...(extra ? [extra] : [])];
}

async function defaultGenerateCert(name: string): Promise<{ cert: string; key: string }> {
  const { generate } = await import('selfsigned');
  const notAfterDate = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  const pems = await generate([{ name: 'commonName', value: name }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notAfterDate,
  } as never);
  return { cert: pems.cert, key: pems.private };
}

export class PhoneLinkServer {
  private state: PersistedState = { enabled: false, port: DEFAULT_PHONE_LINK_PORT, devices: [] };
  private server: https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private cert: string | null = null;
  private key: string | null = null;
  private fingerprint: string | null = null;
  private error: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly online = new Map<string, Set<WebSocket>>();
  private readonly failures = new Map<string, { count: number; since: number }>();
  private readonly queuedAlerts = new Map<string, QueuedAlert[]>();

  constructor(private readonly opts: PhoneLinkOptions) {
    this.load();
  }

  // ── persistence ──────────────────────────────────────────────────────────
  private get stateFile(): string { return path.join(this.opts.dataDir, 'state.json'); }
  private get certFile(): string { return path.join(this.opts.dataDir, 'cert.pem'); }
  private get keyFile(): string { return path.join(this.opts.dataDir, 'key.bin'); }

  private load(): void {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Partial<PersistedState>;
      this.state = {
        enabled: parsed.enabled === true,
        port: Number.isInteger(parsed.port) && parsed.port! > 0 && parsed.port! < 65536 ? parsed.port! : DEFAULT_PHONE_LINK_PORT,
        devices: Array.isArray(parsed.devices)
          ? parsed.devices.filter((d) => d && typeof d.id === 'string' && typeof d.tokenHash === 'string')
          : [],
      };
    } catch { /* first run */ }
  }

  private save(): void {
    fs.mkdirSync(this.opts.dataDir, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2), { mode: 0o600 });
  }

  private async ensureCert(): Promise<void> {
    if (this.cert && this.key) return;
    try {
      const cert = fs.readFileSync(this.certFile, 'utf8');
      const raw = fs.readFileSync(this.keyFile);
      const key = this.opts.protect ? this.opts.protect.decrypt(raw) : raw.toString('utf8');
      this.cert = cert;
      this.key = key;
    } catch {
      const name = this.opts.hostname?.() ?? os.hostname();
      const made = await (this.opts.generateCert ?? (() => defaultGenerateCert(name)))();
      fs.mkdirSync(this.opts.dataDir, { recursive: true });
      fs.writeFileSync(this.certFile, made.cert, { mode: 0o600 });
      fs.writeFileSync(
        this.keyFile,
        this.opts.protect ? this.opts.protect.encrypt(made.key) : Buffer.from(made.key, 'utf8'),
        { mode: 0o600 },
      );
      this.cert = made.cert;
      this.key = made.key;
    }
    this.fingerprint = new X509Certificate(this.cert!).fingerprint256;
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  /** Start on app launch when the user left it on. */
  async resume(): Promise<void> {
    if (this.state.enabled) await this.start();
  }

  async setEnabled(enabled: boolean): Promise<PhoneLinkStatus> {
    this.state.enabled = enabled;
    this.save();
    if (enabled) await this.start();
    else await this.stop();
    return this.status();
  }

  async setPort(port: number): Promise<PhoneLinkStatus> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port must be between 1024 and 65535.');
    this.state.port = port;
    this.save();
    if (this.server) {
      await this.stop();
      await this.start();
    }
    return this.status();
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.error = null;
    try {
      await this.ensureCert();
      const server = https.createServer({ key: this.key!, cert: this.cert!, minVersion: 'TLSv1.2' }, (_req, res) => {
        res.writeHead(404).end();
      });
      const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_FRAME_BYTES,
        handleProtocols: (protocols) => (protocols.has(PHONE_LINK_PROTOCOL) ? PHONE_LINK_PROTOCOL : false),
      });
      server.on('upgrade', (req, socket, head) => {
        const device = this.authenticate(req);
        if (!device) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, device));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.state.port, '0.0.0.0', () => {
          server.off('error', reject);
          resolve();
        });
      });
      server.on('error', (e) => { this.error = (e as Error).message; });
      this.server = server;
      this.wss = wss;
    } catch (e) {
      this.error = (e as Error).message;
      this.server = null;
      this.wss = null;
    }
  }

  async stop(): Promise<void> {
    for (const set of this.online.values()) for (const ws of set) ws.close(1001, 'Phone link turned off');
    this.online.clear();
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Phone link stopped'));
      this.pending.delete(id);
    }
    const server = this.server;
    this.wss?.close();
    this.server = null;
    this.wss = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ── pairing and devices ──────────────────────────────────────────────────
  async createPairing(name: string): Promise<PairingPayload> {
    await this.ensureCert();
    const token = randomBytes(32).toString('base64url');
    const device: PhoneDevice = {
      id: randomUUID(),
      name: name.trim().slice(0, 60) || 'Phone',
      tokenHash: hashToken(token),
      createdAt: Date.now(),
      lastSeen: null,
    };
    this.state.devices.push(device);
    this.save();
    return {
      v: 1,
      hosts: lanHosts(),
      port: this.state.port,
      fingerprint: this.fingerprint!,
      token,
      deviceId: device.id,
      name: device.name,
    };
  }

  revoke(deviceId: string): PhoneLinkStatus {
    this.state.devices = this.state.devices.filter((d) => d.id !== deviceId);
    this.save();
    for (const ws of this.online.get(deviceId) ?? []) ws.close(4401, 'Revoked');
    this.online.delete(deviceId);
    this.queuedAlerts.delete(deviceId);
    return this.status();
  }

  status(): PhoneLinkStatus {
    return {
      enabled: this.state.enabled,
      listening: this.server !== null,
      port: this.state.port,
      hosts: lanHosts(),
      fingerprint: this.fingerprint,
      error: this.error,
      devices: this.state.devices.map((d) => ({
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
        lastSeen: d.lastSeen,
        connected: (this.online.get(d.id)?.size ?? 0) > 0,
        pushRegistered: Boolean(d.pushToken) || d.alertsEnabled === true,
        alerts: d.alerts ?? DEFAULT_ALERT_PREFS,
      })),
    };
  }

  // ── connections ──────────────────────────────────────────────────────────
  private authenticate(req: IncomingMessage): PhoneDevice | null {
    const ip = req.socket.remoteAddress ?? 'unknown';
    const now = Date.now();
    const f = this.failures.get(ip);
    if (f && now - f.since < AUTH_WINDOW_MS && f.count >= MAX_AUTH_FAILURES) return null;

    const token = tokenFromProtocolHeader(req.headers['sec-websocket-protocol']);
    let found: PhoneDevice | null = null;
    if (token) {
      const hash = hashToken(token);
      // Compare against every device so timing doesn't reveal which matched.
      for (const d of this.state.devices) {
        if (safeEqualHex(hash, d.tokenHash)) found = d;
      }
    }
    if (!found) {
      if (!f || now - f.since >= AUTH_WINDOW_MS) this.failures.set(ip, { count: 1, since: now });
      else f.count += 1;
      return null;
    }
    this.failures.delete(ip);
    return found;
  }

  private accept(ws: WebSocket, device: PhoneDevice): void {
    const control = { terminalId: null as number | null };
    const set = this.online.get(device.id) ?? new Set<WebSocket>();
    set.add(ws);
    this.online.set(device.id, set);
    device.lastSeen = Date.now();
    this.save();

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      void this.handleFrame(ws, data.toString('utf8'), device, control);
    });
    ws.on('close', () => {
      set.delete(ws);
      if (set.size === 0) this.online.delete(device.id);
    });
    ws.on('error', () => { /* close follows */ });
    this.send(ws, { event: 'hello', data: { protocol: PHONE_LINK_PROTOCOL, device: device.name } });
    this.flushQueuedAlerts(ws, device);
  }

  private enqueueAlert(deviceId: string, alert: QueuedAlert): void {
    const cutoff = alert.at - ALERT_QUEUE_TTL_MS;
    const list = (this.queuedAlerts.get(deviceId) ?? []).filter((entry) => entry.at >= cutoff);
    list.push(alert);
    if (list.length > MAX_QUEUED_ALERTS) list.splice(0, list.length - MAX_QUEUED_ALERTS);
    this.queuedAlerts.set(deviceId, list);
  }

  private flushQueuedAlerts(ws: WebSocket, device: PhoneDevice): void {
    if (device.alertsEnabled === false) {
      this.queuedAlerts.delete(device.id);
      return;
    }
    const list = this.queuedAlerts.get(device.id);
    if (!list?.length) return;
    this.queuedAlerts.delete(device.id);
    const cutoff = Date.now() - ALERT_QUEUE_TTL_MS;
    for (const alert of list) {
      if (alert.at >= cutoff) this.send(ws, { event: 'alert', data: alert });
    }
  }

  private send(ws: WebSocket, frame: unknown): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  }

  private async handleFrame(ws: WebSocket, text: string, device: PhoneDevice, control: ConnectionState): Promise<void> {
    let id: unknown = null;
    try {
      const frame = JSON.parse(text) as { id?: unknown; method?: unknown; params?: unknown };
      id = frame.id ?? null;
      if (typeof frame.method !== 'string') throw new PhoneLinkError('bad_request', 'Missing method.');
      const result = await this.dispatch(frame.method, frame.params, device, control);
      this.send(ws, { id, result });
    } catch (e) {
      const err = e instanceof PhoneLinkError ? e : new PhoneLinkError('internal', (e as Error).message);
      this.send(ws, { id, error: { code: err.code, message: err.message } });
    }
  }

  /** Exposed for tests: route one allowlisted request. */
  async dispatch(method: string, params: unknown, device?: PhoneDevice, control?: ConnectionState): Promise<unknown> {
    if (method === 'ping') return { pong: Date.now() };
    // One bounded, ordered transfer per paired socket. Never accept a path from a phone.
    if (method === 'browser.frame' || method === 'browser.control' || method === 'browser.input') {
      if (!device || !control) throw new PhoneLinkError('forbidden', 'Pair with the desktop first.');
      const browser = this.opts.browser?.();
      if (!browser) throw new PhoneLinkError('unavailable', 'Desktop browser unavailable.');
      control.mirror ??= new BrowserMirror();
      return control.mirror.request(browser, method, params);
    }
    const chunkRequest = method === 'chats.fileChunk' || method === 'bots.chat.fileChunk';
    if (chunkRequest || method === 'chats.send' || method === 'chats.answer' || method === 'bots.chat.send') {
      const bot = method.startsWith('bots.');
      const p = (params ?? {}) as Record<string,unknown>;
      if (chunkRequest) {
        const {id,offset,chunk} = p;
        if (!device || !control || typeof id !== 'string' || typeof chunk !== 'string' ||
            !chunk.length || chunk.length>180000 || chunk.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) {
          throw new PhoneLinkError('bad_request','Invalid file chunk.');
        }
        if (offset===0) control.upload={bot,chat:id,token:randomUUID(),data:''};
        const u = control.upload;
        if (!u || u.bot!==bot || u.chat!==id || (offset!==0 && u.token!==p.token) || u.data.length!==offset ||
            u.data.endsWith('=') || u.data.length+chunk.length>6990508) {
          throw new PhoneLinkError('bad_request','File transfer interrupted or too large. Try again.');
        }
        u.data+=chunk;
        return u.token;
      }
      if (p.upload!==undefined) {
        const meta = p.upload as {name?:unknown; length?:unknown; token?:unknown}|null;
        const u = control?.upload;
        if (!device || !control || !u || u.bot!==bot || !meta || meta.token!==u.token || p.id!==u.chat ||
            meta.length!==u.data.length || typeof meta.name!=='string' || Buffer.byteLength(u.data,'base64')>5*1024*1024) {
          throw new PhoneLinkError('bad_request','Incomplete file transfer. Try again.');
        }
        delete control.upload;
        params = {...p,upload:{name:meta.name,data:u.data}};
      }
    }
    if (method === 'terminals.control' || method === 'terminals.input') {
      const { id } = (params ?? {}) as { id?: unknown };
      if (!device || !control) throw new PhoneLinkError('bad_request', 'No paired connection.');
      if (method === 'terminals.control') {
        if (id !== null && (typeof id !== 'number' || !Number.isSafeInteger(id))) {
          throw new PhoneLinkError('bad_request', 'Select a terminal.');
        }
        control.terminalId = id;
        return { controlling: id !== null };
      }
      if (control.terminalId === null || id !== control.terminalId) {
        throw new PhoneLinkError('forbidden', 'Take control of this terminal first.');
      }
    }
    if (DEVICE_METHODS.has(method)) {
      if (!device) throw new PhoneLinkError('bad_request', 'No device context.');
      return this.deviceMethod(method, params, device);
    }
    if (!RENDERER_METHODS.has(method)) throw new PhoneLinkError('unknown_method', `Unknown method: ${method}`);
    const reqId = randomUUID();
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new PhoneLinkError('timeout', 'Spacron did not answer in time.'));
      }, method === 'arena.judge' ? 165_000 : SLOW_METHODS.has(method) ? 60_000 : REQUEST_TIMEOUT_MS);
      this.pending.set(reqId, { resolve, reject, timer });
      this.opts.askRenderer(reqId, method, params ?? null);
    });
  }

  private deviceMethod(method: string, params: unknown, device: PhoneDevice): unknown {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    if (method === 'alerts.listen') {
      if (p.enabled === true && device.alertsEnabled === undefined) {
        device.alertsEnabled = true;
        this.save();
      }
      return { ok: true, alertsEnabled: device.alertsEnabled !== false };
    }
    if (method === 'push.register') {
      if (p.token === null) {
        device.pushToken = null;
        device.alertsEnabled = p.enabled === true;
      } else if (isExpoPushToken(p.token)) {
        device.pushToken = p.token;
        device.alertsEnabled = p.enabled !== false;
      } else {
        throw new PhoneLinkError('bad_request', 'Not an Expo push token.');
      }
      if (!device.alertsEnabled) this.queuedAlerts.delete(device.id);
      this.save();
      const registered = Boolean(device.pushToken) || device.alertsEnabled === true;
      const mode = device.pushToken ? 'push' : device.alertsEnabled ? 'direct' : 'off';
      return { registered, mode };
    }
    if (method === 'settings.set') {
      device.alerts = sanitizePrefs(p.alerts ?? p, device.alerts ?? DEFAULT_ALERT_PREFS);
      this.save();
    }
    return { alerts: device.alerts ?? DEFAULT_ALERT_PREFS };
  }

  /** Update one phone's alert preferences from the desktop Settings screen. */
  setAlerts(deviceId: string, alerts: unknown): PhoneLinkStatus {
    const d = this.state.devices.find((x) => x.id === deviceId);
    if (d) { d.alerts = sanitizePrefs(alerts, d.alerts ?? DEFAULT_ALERT_PREFS); this.save(); }
    return this.status();
  }

  /** Push a short status alert to every phone that wants it. Returns how many were sent. */
  async notify(kind: AlertKind, title: string, body: string, now: Date = new Date()): Promise<number> {
    const eligible = this.state.devices.filter(
      (d) => d.alertsEnabled !== false && shouldAlert(d.alerts ?? DEFAULT_ALERT_PREFS, kind, now),
    );
    const pushDevices: PhoneDevice[] = [];
    const directDevices: PhoneDevice[] = [];
    const alert: QueuedAlert = {
      id: randomUUID(),
      kind,
      title: title.slice(0, 80),
      body: body.slice(0, 160),
      at: now.getTime(),
    };
    for (const d of eligible) {
      if (d.pushToken) pushDevices.push(d);
      else if (d.alertsEnabled === true) directDevices.push(d);
    }

    let pushSent = 0;
    if (pushDevices.length > 0) {
      const tokens = pushDevices.map((d) => d.pushToken!);
      const ok = await (this.opts.sendPush ?? sendExpoPush)(tokens, title, body);
      if (ok) {
        pushSent = tokens.length;
      } else {
        // Fall back to direct WebSocket delivery (or offline queue) when Expo Push cannot be reached.
        directDevices.push(...pushDevices);
      }
    }

    let directSent = 0;
    for (const d of directDevices) {
      const sockets = this.online.get(d.id);
      let delivered = false;
      if (sockets?.size) {
        for (const ws of sockets) {
          if (ws.readyState === WebSocket.OPEN) {
            this.send(ws, { event: 'alert', data: alert });
            delivered = true;
          }
        }
      }
      if (delivered) {
        directSent += 1;
      } else {
        this.enqueueAlert(d.id, alert);
      }
    }
    return pushSent + directSent;
  }

  /** The renderer's answer to a forwarded request. */
  reply(reqId: string, result: unknown, error?: string | null): void {
    const p = this.pending.get(reqId);
    if (!p) return;
    this.pending.delete(reqId);
    clearTimeout(p.timer);
    if (error) p.reject(new PhoneLinkError('failed', error));
    else p.resolve(result);
  }

  /** Push a live event to every connected phone. */
  broadcast(event: string, data: unknown): void {
    const frame = JSON.stringify({ event, data });
    for (const set of this.online.values()) {
      for (const ws of set) if (ws.readyState === WebSocket.OPEN) ws.send(frame);
    }
  }
}

export class PhoneLinkError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
