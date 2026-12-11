import { describe, expect, it } from 'vitest';
import { GatewayClient } from './client';
import { parsePairing } from './pairing';

describe('parsePairing', () => {
  it('accepts a desktop payload and rejects junk', () => {
    const ok = JSON.stringify({ v: 1, hosts: ['192.168.1.5'], port: 47800, fingerprint: 'AA', token: 't', deviceId: 'd', name: 'P' });
    expect(parsePairing(ok)?.port).toBe(47800);
    expect(parsePairing('nope')).toBeNull();
    expect(parsePairing(JSON.stringify({ v: 2 }))).toBeNull();
  });

  it('keeps a wss server entry and drops plaintext or malformed ones', () => {
    const base = { v: 1, hosts: ['h'], port: 1, fingerprint: 'AA', token: 't', deviceId: 'd', name: 'P' };
    const token = 'a'.repeat(64);
    expect(parsePairing(JSON.stringify({ ...base, server: { url: 'wss://box.example.com:9000/phone', token } }))?.server?.url).toBe('wss://box.example.com:9000/phone');
    expect(parsePairing(JSON.stringify({ ...base, server: { url: 'ws://box.example.com/phone', token } }))?.server).toBeUndefined();
    expect(parsePairing(JSON.stringify({ ...base, server: { url: 'ws://100.101.1.2:9000/phone', token } }))?.server?.url).toBe('ws://100.101.1.2:9000/phone');
    expect(parsePairing(JSON.stringify({ ...base, server: { url: 'ws://8.8.8.8/phone', token } }))?.server).toBeUndefined();
    expect(parsePairing(JSON.stringify({ ...base, server: { url: 'wss://box.example.com/phone', token: 'short' } }))?.server).toBeUndefined();
  });
});

describe('GatewayClient', () => {
  it('routes replies and errors by id and sends the token subprotocol', async () => {
    const sent: string[] = [];
    let protocols: string[] = [];
    const fake: any = { readyState: 1, send: (s: string) => { sent.push(s); const { id, method } = JSON.parse(s); setTimeout(() => fake.onmessage({ data: JSON.stringify(method === 'bad' ? { id, error: { code: 'x', message: 'no' } } : { id, result: { ok: 1 } }) }), 0); }, close() {} };
    const c = new GatewayClient({ v: 1, hosts: ['h'], port: 1, fingerprint: 'f', token: 'TOK', deviceId: 'd', name: 'n' }, (_u, p) => { protocols = p; setTimeout(() => fake.onopen(), 0); return fake; });
    c.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(protocols).toEqual(['spacron.v1', 'token.TOK']);
    expect(await c.call('tasks.list')).toEqual({ ok: 1 });
    await expect(c.call('bad')).rejects.toThrow('no');
    c.stop();
  });

  it('falls back to the server when no desktop host answers', async () => {
    const urls: string[] = [];
    const token = 'b'.repeat(64);
    const fake: any = { readyState: 1, send() {}, close() {} };
    const c = new GatewayClient(
      { v: 1, hosts: ['h'], port: 1, fingerprint: 'f', token: 'TOK', deviceId: 'd', name: 'n', server: { url: 'wss://box.example.com/phone', token } },
      (u, p) => {
        urls.push(u);
        if (u.startsWith('wss://box')) { expect(p).toEqual(['spacron.v1', `token.${token}`]); setTimeout(() => fake.onopen(), 0); return fake; }
        const dead: any = { readyState: 0, send() {}, close() {} };
        setTimeout(() => dead.onclose?.({}), 0);
        return dead;
      });
    const seen: unknown[] = [];
    c.onSource = (v) => seen.push(v);
    c.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(urls[0]).toBe('wss://h:1');
    expect(urls).toContain('wss://box.example.com/phone');
    expect(c.source).toBe('server');
    expect(seen).toContain('server');
    c.stop();
  });
});
