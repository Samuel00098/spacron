import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { watchFile, unwatchFile, type Stats } from 'node:fs';
import { basename } from 'node:path';

// One loopback endpoint per opt-in session. External input can only wake the
// standing job. Never turn request bodies into owner messages or agent prompts.
export async function openBotHook(event: string) {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(event)) throw Error('Use a short event name without spaces.');
  const token = randomBytes(32).toString('hex');
  let pending = false;
  let next = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader('Connection', 'close');
    let code = 404;
    if (req.method === 'POST' && req.url === '/' + event && !req.headers.origin &&
        req.headers.authorization === 'Bearer ' + token) {
      if (pending || Date.now() < next) code = 429;
      else {
        pending = true;
        next = Date.now() + 60000;
        code = 202;
      }
    }
    res.writeHead(code).end();
  });
  server.maxConnections = 8;
  server.setTimeout(5000, socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Cannot bind webhook');
  return {
    url: 'http://127.0.0.1:' + address.port + '/' + event, token,
    take() { const result = pending; pending = false; return result; },
    close() { server.close(); server.closeAllConnections(); },
  };
}

export function watchBotFile(path: string) {
  let changed = false;
  let next = 0;
  const listener = (current: Stats, previous: Stats) => {
    if (current.isFile() && current.mtimeMs !== previous.mtimeMs) changed = true;
  };
  watchFile(path, { interval: 1500, persistent: false }, listener);
  return {
    url: basename(path), token: '',
    take() {
      if (!changed || Date.now() < next) return false;
      changed = false;
      next = Date.now() + 60000;
      return true;
    },
    close() { unwatchFile(path, listener); },
  };
}

const hooks = new Map<string, Awaited<ReturnType<typeof openBotHook>>>();
export async function botHookCommand(owner: number, cmd: string, args: Record<string, unknown>) {
  const key = owner + ':' + String(args.id);
  const hook = hooks.get(key);
  if (cmd === 'bot_hook_take') return hook?.take() ?? false;
  if (cmd === 'bot_hook_stop') {
    hook?.close();
    hooks.delete(key);
    return true;
  }
  if (cmd !== 'bot_hook_start' || hook || hooks.size >= 32) throw Error('Cannot start another webhook.');
  const created = typeof args.selectedFile === 'string'
    ? watchBotFile(args.selectedFile) : await openBotHook(String(args.event ?? ''));
  hooks.get(key)?.close();
  hooks.set(key, created);
  return { url: created.url, token: created.token };
}

export function closeBotHooks(owner: number) {
  for (const [key, hook] of hooks) if (key.startsWith(owner + ':')) {
    hook.close();
    hooks.delete(key);
  }
}
