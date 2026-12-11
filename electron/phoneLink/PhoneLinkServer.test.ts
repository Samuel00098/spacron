import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { PhoneLinkServer, PHONE_LINK_PROTOCOL } from './PhoneLinkServer';

const dirs: string[] = [];
const servers: PhoneLinkServer[] = [];

async function make(port: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonelink-'));
  dirs.push(dir);
  const ref: { s?: PhoneLinkServer } = {};
  const s = new PhoneLinkServer({
    dataDir: dir,
    askRenderer: (reqId, method) => {
      if (method === 'agents.status') setTimeout(() => ref.s!.reply(reqId, { agents: [{ name: 'bot' }] }), 5);
    },
  });
  ref.s = s;
  servers.push(s);
  await s.setPort(port);
  await s.setEnabled(true);
  return s;
}

function connect(port: number, token: string, fingerprint: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}`, [PHONE_LINK_PROTOCOL, `token.${token}`], {
      rejectUnauthorized: false,
      checkServerIdentity: (_h, cert) =>
        cert.fingerprint256 === fingerprint ? undefined : new Error('fingerprint mismatch'),
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_q, res) => reject(new Error(`http ${res.statusCode}`)));
  });
}

function call(ws: WebSocket, method: string): Promise<any> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) { ws.off('message', on); resolve(m); }
    };
    ws.on('message', on);
    ws.send(JSON.stringify({ id, method, params: {} }));
  });
}

afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('PhoneLinkServer', () => {
  it('pairs, answers ping and agents.status, rejects bad tokens, and revokes', async () => {
    const port = 47900 + Math.floor(Math.random() * 90);
    const s = await make(port);
    expect(s.status().listening).toBe(true);
    const pair = await s.createPairing('Test phone');

    await expect(connect(port, 'wrong-token', pair.fingerprint)).rejects.toThrow();

    const ws = await connect(port, pair.token, pair.fingerprint);
    expect((await call(ws, 'ping')).result.pong).toBeTypeOf('number');
    expect((await call(ws, 'agents.status')).result.agents[0].name).toBe('bot');
    expect((await call(ws, 'shell.exec')).error.code).toBe('unknown_method');

    const closed = new Promise((r) => ws.once('close', r));
    s.revoke(pair.deviceId);
    await closed;
    await expect(connect(port, pair.token, pair.fingerprint)).rejects.toThrow();
  }, 30000);
});
