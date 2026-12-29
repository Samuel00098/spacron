import { ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Agent, request, type IncomingMessage } from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import WebSocket from 'ws';

// Desktop launchers may omit tools installed for the user (for example
// OpenCode's `~/.opencode/bin`, Claude's `~/.local/bin`, pnpm, mise, cargo,
// Go, or Homebrew). Keep the existing search order and append fallback
// directories for probes, logins, and spawned agent CLIs.
export function daemonEnvironment(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (platform !== 'linux' && platform !== 'darwin') return env;
  const dirs = new Set((env.PATH || '/usr/bin:/bin').split(':').filter(Boolean));
  if (env.HOME && path.posix.isAbsolute(env.HOME) && !env.HOME.includes(':')) {
    for (const suffix of [
      '.opencode/bin',
      '.local/bin',
      '.claude/local',
      '.antigravity/bin',
      '.npm-global/bin',
      '.local/share/pnpm',
      '.pnpm-global/bin',
      '.volta/bin',
      '.bun/bin',
      '.local/share/mise/shims',
      '.asdf/shims',
      '.fnm/current/bin',
      '.local/share/fnm/aliases/default/bin',
      '.cargo/bin',
      'go/bin',
    ]) {
      dirs.add(path.posix.join(env.HOME, suffix));
    }
  }
  if (platform === 'darwin') {
    dirs.add('/opt/homebrew/bin');
    dirs.add('/opt/homebrew/sbin');
  }
  if (platform === 'linux') {
    dirs.add('/home/linuxbrew/.linuxbrew/bin');
  }
  dirs.add('/usr/local/bin');
  if (platform === 'linux') dirs.add('/snap/bin');
  return { ...env, PATH: [...dirs].join(':') };
}

export interface DaemonHandshake {
  port: number;
  mcpPort: number | null;
  pid: number;
}

export type ShellRpcHandler = (params: Record<string, unknown>) => Promise<unknown> | unknown;

export interface DaemonEventCallbacks {
  onEvent: (event: string, payload: unknown) => void;
  onChannelJson: (channelId: string, payload: unknown) => void;
  onChannelBinary: (channelId: string, bytes: Uint8Array) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

export class DaemonRpcError extends Error {}

// Shared keep-alive agent: one-socket-per-RPC (`agent: false`) leaves thousands of
// TIME_WAIT sockets on Windows and eventually fails with `connect ENOBUFS`.
const daemonRpcAgent = new Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8 });

function postOnce(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<IncomingMessage> {
  // node:http with timeout: 0 instead of Undici fetch(), avoiding Undici's 300s
  // headers/body timeouts on long RPCs (like agent_update_install / acp_request).
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        agent: daemonRpcAgent,
        timeout: 0,
      },
      resolve,
    );
    req.once('error', (err: NodeJS.ErrnoException) => {
      // A pooled idle socket the daemon already closed fails before the request is
      // processed; retry once on a fresh socket (safe: the daemon never saw it).
      if (req.reusedSocket && (err.code === 'ECONNRESET' || err.code === 'EPIPE')) {
        postOnce(url, headers, body).then(resolve, reject);
        return;
      }
      reject(err);
    });
    req.end(body);
  });
}

async function postDaemonRpc(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; contentType: string; body: Buffer }> {
  const incoming = await postOnce(url, headers, body);
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const rawCt = incoming.headers['content-type'];
  const contentType = Array.isArray(rawCt) ? rawCt.join('; ') : rawCt || '';
  return {
    status: incoming.statusCode ?? 0,
    contentType,
    body: Buffer.concat(chunks),
  };
}

export class DaemonSupervisor {
  private proc: ChildProcess | null = null;
  private token: string = '';
  private port: number = 0;
  private mcpPort: number | null = null;
  private ws: WebSocket | null = null;
  private stopping = false;
  private shellHandlers = new Map<string, ShellRpcHandler>();
  private callbacks: DaemonEventCallbacks;

  constructor(callbacks: DaemonEventCallbacks) {
    this.callbacks = callbacks;
  }

  registerShellHandler(method: string, handler: ShellRpcHandler): void {
    this.shellHandlers.set(method, handler);
  }

  getPort(): number {
    return this.port;
  }

  getMcpPort(): number | null {
    return this.mcpPort;
  }

  getToken(): string {
    return this.token;
  }

  private resolveBinaryPath(isPackaged: boolean, resourcesPath: string, appRoot: string): string {
    const exe = process.platform === 'win32' ? 'spacron-daemon.exe' : 'spacron-daemon';
    const fromEnv = process.env.SPACRON_DAEMON_BIN?.trim();
    if (fromEnv && fs.existsSync(fromEnv)) {
      return fromEnv;
    }

    if (isPackaged) {
      const packaged = path.join(resourcesPath, 'bin', exe);
      if (fs.existsSync(packaged)) return packaged;
      const flat = path.join(resourcesPath, exe);
      if (fs.existsSync(flat)) return flat;
    }

    const candidates = [
      path.join(appRoot, 'src-tauri', 'target', 'debug', exe),
      path.join(appRoot, 'src-tauri', 'target', 'release', exe),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    throw new Error(
      `Could not find ${exe}. Build it with: cargo build --manifest-path src-tauri/Cargo.toml -p spacron-daemon --no-default-features`,
    );
  }

  async start(opts: { isPackaged: boolean; resourcesPath: string; appRoot: string }): Promise<DaemonHandshake> {
    this.stopping = false;
    this.token = crypto.randomBytes(32).toString('hex');
    const binPath = this.resolveBinaryPath(opts.isPackaged, opts.resourcesPath, opts.appRoot);

    const proc = spawn(binPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // Lets the daemon keep this app's own windows away from agents (a dev build is electron.exe).
      env: { ...daemonEnvironment(process.platform, process.env), SPACRON_HOST_EXE: process.execPath },
    });
    this.proc = proc;

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trimEnd();
      if (text) console.error(`[daemon] ${text}`);
    });

    proc.on('exit', (code, signal) => {
      this.proc = null;
      if (!this.stopping) {
        console.error(`[daemon] exited unexpectedly (code=${code}, signal=${signal})`);
        this.callbacks.onExit?.(code, signal);
      }
    });

    // Deliver the per-launch 256-bit secret over stdin line 1 (never CLI args).
    // Keep stdin open so EOF acts as a parent-death watchdog for the daemon.
    proc.stdin?.write(`${this.token}\n`);

    const handshake = await new Promise<DaemonHandshake>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for spacron-daemon handshake'));
      }, 20_000);

      const rl = readline.createInterface({ input: proc.stdout! });
      const onLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const parsed = JSON.parse(trimmed) as DaemonHandshake;
          if (typeof parsed.port === 'number' && parsed.port > 0) {
            clearTimeout(timer);
            rl.off('line', onLine);
            rl.close();
            resolve(parsed);
          }
        } catch {
          // Ignore non-JSON stdout noise
        }
      };

      rl.on('line', onLine);
      proc.once('error', (err) => {
        clearTimeout(timer);
        rl.close();
        reject(err);
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        rl.close();
        reject(new Error(`spacron-daemon exited during startup with code ${code}`));
      });
    });

    this.port = handshake.port;
    this.mcpPort = handshake.mcpPort ?? null;

    await this.connectWebSocket();
    return handshake;
  }

  private async connectWebSocket(): Promise<void> {
    if (this.stopping || !this.port) return;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/ws`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      ws.binaryType = 'nodebuffer';

      let settled = false;
      ws.once('open', () => {
        this.ws = ws;
        settled = true;
        resolve();
      });

      ws.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          if (buf.length < 2) return;
          const tag = buf[0];
          if (tag === 1) {
            const idLen = buf[1];
            if (buf.length < 2 + idLen) return;
            const channelId = buf.subarray(2, 2 + idLen).toString('utf8');
            const payload = new Uint8Array(buf.buffer, buf.byteOffset + 2 + idLen, buf.length - 2 - idLen);
            // Copy into an owned Uint8Array so IPC structured cloning never slices the shared pool buffer.
            this.callbacks.onChannelBinary(channelId, new Uint8Array(payload));
          }
          return;
        }

        const text = typeof data === 'string' ? data : data.toString('utf8');
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === 'event' && typeof msg.event === 'string') {
          this.callbacks.onEvent(msg.event, msg.payload);
        } else if (msg.type === 'channel_json' && typeof msg.channelId === 'string') {
          this.callbacks.onChannelJson(msg.channelId, msg.payload);
        } else if (msg.type === 'shell_rpc_req' && typeof msg.method === 'string') {
          void this.handleShellRpc(
            typeof msg.id === 'string' ? msg.id : '',
            msg.method,
            (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>,
          );
        }
      });

      ws.on('close', () => {
        if (this.ws === ws) this.ws = null;
        if (!this.stopping && this.proc) {
          setTimeout(() => {
            void this.connectWebSocket().catch(() => {});
          }, 500);
        }
      });
    });
  }

  private async handleShellRpc(id: string, method: string, params: Record<string, unknown>): Promise<void> {
    const handler = this.shellHandlers.get(method);
    const sendReply = (ok: boolean, payload: unknown) => {
      if (!id || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const frame = ok
        ? { type: 'shell_rpc_res', id, ok: true, result: payload ?? null }
        : { type: 'shell_rpc_res', id, ok: false, error: String(payload) };
      this.ws.send(JSON.stringify(frame));
    };

    if (!handler) {
      sendReply(false, `No Electron shell handler registered for '${method}'`);
      return;
    }

    try {
      const result = await handler(params);
      sendReply(true, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendReply(false, msg);
    }
  }

  async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<{ kind: 'json'; value: unknown } | { kind: 'binary'; bytes: Uint8Array }> {
    if (!this.port) {
      throw new Error('Spacron daemon is not running');
    }

    const url = `http://127.0.0.1:${this.port}/rpc/${encodeURIComponent(cmd)}`;
    const headers = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
    };
    const body = JSON.stringify(args ?? {});
    let res: { status: number; contentType: string; body: Buffer };
    try {
      res = await postDaemonRpc(url, headers, body);
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new DaemonRpcError(`Connection to the Spacron daemon failed during '${cmd}': ${detail}`, { cause: error });
    }

    if (res.status < 200 || res.status >= 300) {
      let message = `RPC '${cmd}' failed (${res.status})`;
      if (res.contentType.includes('application/json')) {
        try {
          const errBody = JSON.parse(res.body.toString('utf8')) as { error?: string };
          if (errBody?.error) message = errBody.error;
        } catch {
          // ignore
        }
      }
      throw new DaemonRpcError(message);
    }

    if (res.contentType.includes('application/octet-stream')) {
      return { kind: 'binary', bytes: new Uint8Array(res.body) };
    }

    try {
      const value = JSON.parse(res.body.toString('utf8'));
      return { kind: 'json', value };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new DaemonRpcError(`Invalid JSON response from Spacron daemon during '${cmd}': ${detail}`, { cause: error });
    }
  }

  async fetchAsset(filePath: string, range: string | null = null): Promise<Response> {
    if (!this.port) {
      return new Response('Daemon not running', { status: 503 });
    }
    return fetch(
      `http://127.0.0.1:${this.port}/asset?path=${encodeURIComponent(filePath)}`,
      {
        headers: { Authorization: `Bearer ${this.token}`, ...(range ? { Range: range } : {}) },
      },
    );
  }

  async stop(): Promise<void> {
    this.stopping = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;

    const proc = this.proc;
    if (!proc) return;

    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 3000);

      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });

      // Closing stdin signals graceful shutdown to spacron-daemon.
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    });
    this.proc = null;
  }
}
