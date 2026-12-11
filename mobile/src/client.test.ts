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
});
