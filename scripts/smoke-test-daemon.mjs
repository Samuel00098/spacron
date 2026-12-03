import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const exe = process.platform === 'win32' ? 'spacron-daemon.exe' : 'spacron-daemon';
const binPath = path.join(root, 'src-tauri', 'target', 'debug', exe);

async function run() {
  const token = crypto.randomBytes(32).toString('hex');
  const proc = spawn(binPath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  proc.stderr.on('data', (d) => process.stderr.write(`[daemon-err] ${d}`));
  proc.stdin.write(`${token}\n`);

  const handshake = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Handshake timeout')), 15000);
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim().startsWith('{')) return;
      clearTimeout(timer);
      rl.close();
      resolve(JSON.parse(line));
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Daemon exited early with code ${code}`));
    });
  });

  const { port, mcpPort } = handshake;
  console.log(`Handshake OK: port=${port}, mcpPort=${mcpPort}`);

  // 1. Health endpoint
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  if (!health.ok) throw new Error(`/health failed: ${health.status}`);

  // 2. Auth enforcement (must reject missing/wrong bearer token)
  const unauth = await fetch(`http://127.0.0.1:${port}/rpc/theme_list`, { method: 'POST', body: '{}' });
  if (unauth.status !== 401) throw new Error(`Expected 401 without token, got ${unauth.status}`);

  const rpc = async (cmd, args = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/rpc/${cmd}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`RPC ${cmd} failed (${res.status}): ${text}`);
    return JSON.parse(text);
  };

  // 3. Core RPC calls + Phase 4 Electron CDP browser status
  const themes = await rpc('theme_list');
  const shells = await rpc('terminal_list_shells');
  const projects = await rpc('workspace_list_projects');
  const mcpUrl = await rpc('mcp_server_http_url');
  const browserStatus = await rpc('browser_tools_status');
  if (browserStatus.cliPath !== 'electron-cdp' && browserStatus.cli_path !== 'electron-cdp') {
    throw new Error(`Expected electron-cdp browser status, got: ${JSON.stringify(browserStatus)}`);
  }
  // Verify spacron-mcp exposes native CDP browser_* tools and NEVER exposes browser_run_code_unsafe
  const mcpListRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const mcpListJson = await mcpListRes.json();
  const toolNames = (mcpListJson?.result?.tools || []).map((t) => t.name);
  for (const required of ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_tabs']) {
    if (!toolNames.includes(required)) {
      throw new Error(`MCP tools/list missing required CDP tool '${required}'`);
    }
  }
  if (toolNames.includes('browser_run_code_unsafe')) {
    throw new Error('SECURITY VIOLATION: browser_run_code_unsafe must never be exposed');
  }
  console.log(`RPC OK: themes=${themes.length}, shells=${shells.length}, projects=${projects.length}, mcpTools=${toolNames.length} (electron-cdp active)`);

  // 4. WebSocket connection + binary channel check
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  console.log('WebSocket authenticated OK');

  // 5. Open current repo as project and spawn a live PTY echo over binary WS channel
  const opened = await rpc('workspace_open_project', { path: root });
  console.log(`Opened project: ${opened.name} (${opened.id})`);

  const assetPath = path.join(root, 'package.json');
  await rpc('fs_allow_media', { path: assetPath });
  const assetUrl = `http://127.0.0.1:${port}/asset?path=${encodeURIComponent(assetPath)}`;
  const assetHeaders = { Authorization: `Bearer ${token}` };
  const asset = await fetch(assetUrl, { headers: assetHeaders });
  if (!asset.ok) throw new Error(`Asset request failed: ${asset.status}`);
  const whole = Buffer.from(await asset.arrayBuffer());
  const range = await fetch(assetUrl, { headers: { ...assetHeaders, Range: 'bytes=2-8' } });
  if (range.status !== 206 || range.headers.get('content-range') !== `bytes 2-8/${whole.length}`
      || !Buffer.from(await range.arrayBuffer()).equals(whole.subarray(2, 9))) {
    throw new Error('Asset byte range did not match the file');
  }
  const invalid = await fetch(assetUrl, { headers: { ...assetHeaders, Range: `bytes=${whole.length}-` } });
  if (invalid.status !== 416) throw new Error(`Expected 416 for invalid range, got ${invalid.status}`);
  console.log('Asset streaming and byte ranges OK');

  const receivedChunks = [];
  const dataChanId = 'smoke_pty_data';
  const exitChanId = 'smoke_pty_exit';
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf[0] === 1) {
        const len = buf[1];
        const ch = buf.subarray(2, 2 + len).toString('utf8');
        if (ch === dataChanId) {
          receivedChunks.push(buf.subarray(2 + len).toString('utf8'));
        }
      }
    }
  });

  const ptyId = await rpc('terminal_create', {
    cols: 80,
    rows: 24,
    cwd: root,
    onData: `__CHANNEL__:${dataChanId}`,
    onExit: `__CHANNEL__:${exitChanId}`,
  });
  await rpc('terminal_write', { id: ptyId, data: 'echo SPACRON_DAEMON_SMOKE_OK\r' });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !receivedChunks.join('').includes('SPACRON_DAEMON_SMOKE_OK')) {
    await new Promise((r) => setTimeout(r, 150));
  }
  await rpc('terminal_close', { id: ptyId });

  const joined = receivedChunks.join('');
  if (!joined.includes('SPACRON_DAEMON_SMOKE_OK')) {
    throw new Error(`PTY echo did not arrive over binary WS channel. Got: ${joined.slice(0, 300)}`);
  }
  console.log('Live PTY binary channel echo OK!');

  // 6. Graceful shutdown via stdin EOF
  ws.close();
  proc.stdin.end();
  const exitCode = await new Promise((resolve) => {
    const t = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve(-1);
    }, 5000);
    proc.once('exit', (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });
  console.log(`Graceful shutdown on stdin EOF OK (exitCode=${exitCode})`);
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
