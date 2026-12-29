import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { BrowserMirror, type MirrorSource } from './BrowserMirror';
import { PhoneLinkServer, PHONE_LINK_PROTOCOL } from './PhoneLinkServer';

const dirs: string[] = [];
const servers: PhoneLinkServer[] = [];

async function make(port: number, sendPush?: (t: string[], title: string, body: string) => Promise<boolean>, browser?: () => MirrorSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonelink-'));
  dirs.push(dir);
  const ref: { s?: PhoneLinkServer } = {};
  const s = new PhoneLinkServer({
    dataDir: dir,
    browser,
    sendPush,
    askRenderer: (reqId, method, params) => {
      if (method === 'tasks.list') setTimeout(() => ref.s!.reply(reqId, { tasks: [] }), 5);
      if (method === 'agents.status') setTimeout(() => ref.s!.reply(reqId, { agents: [{ name: 'bot' }] }), 5);
      if (method === 'projects.list') setTimeout(() => ref.s!.reply(reqId, { projects: [{ id: 'p1', name: 'Project' }] }), 5);
      if (method === 'chats.list') setTimeout(() => ref.s!.reply(reqId, { chats: [{ id: 'c1' }] }), 5);
      if (method === 'chats.history') setTimeout(() => ref.s!.reply(reqId, { messages: [] }), 5);
      if (method === 'bots.list') setTimeout(() => ref.s!.reply(reqId, { bots: [{ id: 'b1', name: 'Bot' }] }), 5);
      if (method === 'projects.icon.get' || method === 'projects.icon.set'
          || method === 'bots.avatar.get' || method === 'bots.avatar.set'
          || ['projects.file', 'tasks.github', 'tasks.github.detail', 'tasks.github.action', 'tasks.agents', 'tasks.sendToAgent', 'agents.icons', 'chats.media', 'chats.create', 'chats.agents', 'chats.models', 'chats.models.add', 'chats.models.remove', 'chats.configure', 'chats.answer', 'chats.send', 'chats.revise', 'chats.rewind', 'chats.compact', 'chats.reopen', 'chats.subagent.detail', 'chats.subagent.cancel', 'chats.subagent.reply', 'chats.stop', 'chats.queue.remove', 'chats.update', 'chats.details', 'chats.workspace', 'chats.merge', 'chats.menu', 'chats.export', 'chats.task', 'away.summary', 'chats.delete',
            'bots.chat.delete', 'bots.chat.queue.remove', 'terminals.list', 'terminals.agents', 'terminals.launch', 'terminals.read', 'terminals.input',
            'bots.chat.history', 'bots.chat.new', 'bots.chat.send', 'bots.chat.stop', 'bots.edit.get', 'bots.edit.models', 'bots.edit.save',
            'arena.list', 'arena.models', 'arena.start', 'arena.rank', 'arena.judge.preview', 'arena.judge', 'arena.delete', 'arena.files',
            'desktop.prefs.get', 'desktop.prefs.set'].includes(method)) {
        setTimeout(() => ref.s!.reply(reqId, { method, params }), 5);
      }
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
      checkServerIdentity: ((_h: string, cert: { fingerprint256?: string }) =>
        cert.fingerprint256 === fingerprint ? undefined : new Error('fingerprint mismatch')) as never,
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_q, res) => reject(new Error(`http ${res.statusCode}`)));
  });
}

function call(ws: WebSocket, method: string, params: unknown = {}): Promise<any> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) { ws.off('message', on); resolve(m); }
    };
    ws.on('message', on);
    ws.send(JSON.stringify({ id, method, params }));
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
    for (const frame of [
      {event:'desktop.changed', data:{scopes:['chats','catalog']}},
      {event:'chats.removed', data:{ids:['c1']}},
    ]) {
      const message = new Promise(resolve => ws.once('message', raw => resolve(JSON.parse(raw.toString()))));
      s.broadcast(frame.event, frame.data);
      expect(await message).toEqual(frame);
    }

    const closed = new Promise((r) => ws.once('close', r));
    s.revoke(pair.deviceId);
    await closed;
    await expect(connect(port, pair.token, pair.fingerprint)).rejects.toThrow();
  }, 30000);

  it('registers a push token, honors alert settings, and forwards D4 methods', async () => {
    const port = 47900 + Math.floor(Math.random() * 90);
    const sent: Array<{ tokens: string[]; title: string }> = [];
    const s = await make(port, async (tokens, title) => { sent.push({ tokens, title }); return true; });
    const pairing = await s.createPairing('Test phone');
    const ws = await connect(port, pairing.token, pairing.fingerprint);

    expect((await call(ws, 'push.register', { token: 'nope' })).error.code).toBe('bad_request');
    expect((await call(ws, 'push.register', { token: 'ExponentPushToken[abcdEFGH1234]' })).result.registered).toBe(true);
    expect((await call(ws, 'tasks.list')).result.tasks).toEqual([]);
    expect((await call(ws, 'projects.list')).result.projects).toEqual([{ id: 'p1', name: 'Project' }]);
    expect((await call(ws, 'bots.list')).result.bots).toEqual([{ id: 'b1', name: 'Bot' }]);
    for (const [method, params] of [
      ['projects.icon.get', { id: 'p1' }],
      ['projects.icon.set', { id: 'p1', icon: 'icon:code' }],
      ['bots.avatar.get', { id: 'b1' }],
      ['bots.avatar.set', { id: 'b1', icon: 'owl' }],
      ['chats.media', { id: 'c1', path: 'generations/cat.png' }],
      ['chats.create', { projectId: 'p1' }],
      ['chats.agents', { id: 'c1' }],
      ['chats.models', { id: 'c1', agent: 'claude' }],
      ['chats.models.add', { id: 'c1', agent: 'claude', model: 'claude-opus-4-7[1m]' }],
      ['chats.models.remove', { id: 'c1', agent: 'claude', model: 'claude-opus-4-7[1m]' }],
      ['chats.configure', { id: 'c1', agent: 'claude', model: 'sonnet' }],
      ['chats.rewind', { id: 'c1', messageId: 'm1', restoreFiles: true }],
      ['chats.compact', { id: 'c1', action: 'start' }],
      ['chats.reopen', { projectId: 'p1' }],
      ['chats.subagent.detail', { id: 'c1', subagentId: 'sub1' }],
      ['chats.subagent.cancel', { id: 'c1', subagentId: 'sub1' }],
      ['chats.subagent.reply', { id: 'c1', subagentId: 'sub1', answer: 'Yes' }],
      ['desktop.prefs.get', {}],
      ['desktop.prefs.set', { backgroundAutoCompact: true, agentAutoUpdateOnIdle: true }],
      ['agents.icons', {}],
      ['projects.file', {projectId:'p1', relative:'docs'}],
      ['tasks.github', {projectId:'p1', section:'actions'}],
      ['tasks.github.detail', {projectId:'p1', section:'prs', number:12}],
      ['tasks.github.action', {projectId:'p1', action:'rerun', runId:99}],
      ['tasks.agents', {}],
      ['tasks.sendToAgent', {projectId:'p1', agent:'claude', prompt:'Review PR #12'}],
      ['chats.answer', { id: 'c1', requestId: 7, answers: [{optionIds:['a'], other:''}] }],
      ['chats.send', { id: 'c1', text: 'Hello' }],
      ['chats.revise', { id: 'c1', messageId: 'm1', text: 'Edited' }],
      ['chats.queue.remove', { id: 'c1', queueId: 'q1' }],
      ['chats.update', { id: 'c1', action: 'settle' }],
      ['chats.details', { id: 'c1' }],
      ['chats.workspace', { id: 'c1', create: true }],
      ['chats.merge', { id: 'c1' }],
      ['chats.menu', { id: 'c1' }],
      ['chats.export', { id: 'c1', format: 'md' }],
      ['chats.task', { id: 'c1', taskId: 't1' }],
      ['away.summary', { awayMs: 600000 }],
      ['chats.delete', { id: 'c1' }],
      ['bots.chat.history', { id: 'bot1' }],
      ['bots.chat.queue.remove', { id: 'bot1', queueId: 'q2' }],
      ['bots.chat.new', { id: 'bot1' }],
      ['bots.chat.send', { id: 'bot1', text: 'Hello' }],
      ['bots.chat.delete', { id: 'bot1', conversation: 123 }],
      ['bots.edit.get', { id: 'bot1' }],
      ['bots.edit.models', { id: 'bot1', agent: 'codex' }],
      ['bots.edit.save', { id: 'bot1', name: 'Weekly digest', instructions: 'Summarize the week.', enabled: true }],
    ] as const) {
      expect((await call(ws, method, params)).result).toEqual({ method, params });
    }

    const first = {id:'c1',offset:0,chunk:'YWJj'};
    const token = (await call(ws,'chats.fileChunk',first)).result;
    expect(typeof token).toBe('string');
    expect((await call(ws,'chats.fileChunk',{...first,offset:8,token})).error.code).toBe('bad_request');
    expect((await call(ws,'chats.fileChunk',{...first,offset:4,token,chunk:'ZA=='})).result).toBe(token);
    const send = {id:'c1',text:'Read this',upload:{name:'notes.txt',length:8,token}};
    expect((await call(ws,'bots.chat.send',send)).error.code).toBe('bad_request');
    expect((await call(ws,'chats.send',{...send,id:'c2'})).error.code).toBe('bad_request');
    expect((await call(ws,'chats.send',send)).result.params.upload).toEqual({name:'notes.txt',data:'YWJjZA=='});
    expect((await call(ws,'chats.send',send)).error.code).toBe('bad_request');

    const botToken = (await call(ws,'bots.chat.fileChunk',first)).result;
    const botSend = {...send,photo:'/9j/AAAA',upload:{...send.upload,length:4,token:botToken}};
    expect((await call(ws,'chats.send',botSend)).error.code).toBe('bad_request');
    expect((await call(ws,'bots.chat.send',botSend)).result.params).toEqual({
      id:'c1',text:'Read this',photo:'/9j/AAAA',upload:{name:'notes.txt',data:'YWJj'},
    });

    expect((await call(ws, 'chats.list', { scope: 'standalone' })).result.chats).toEqual([{ id: 'c1' }]);
    expect((await call(ws, 'chats.history', { id: 'c1' })).result.messages).toEqual([]);

    expect(await s.notify('finished', 'Bot done', 'x')).toBe(1);
    const set = await call(ws, 'settings.set', { alerts: { finished: false, evil: true } });
    expect(set.result.alerts.finished).toBe(false);
    expect(set.result.alerts.evil).toBeUndefined();
    expect(await s.notify('finished', 'Bot done', 'x')).toBe(0);
    expect(await s.notify('failed', 'Bot failed', 'x')).toBe(1);
    expect(sent.map((x) => x.title)).toEqual(['Bot done', 'Bot failed']);
    expect(s.status().devices[0].pushRegistered).toBe(true);
    ws.close();
  });

  it('delivers live alerts over WebSocket when no Expo push token is configured', async () => {
    const port = 47990 + Math.floor(Math.random() * 10);
    const s = await make(port);
    const pairing = await s.createPairing('Direct phone');
    const ws = await connect(port, pairing.token, pairing.fingerprint);

    const events: any[] = [];
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.event === 'alert') events.push(frame.data);
    });

    expect(await s.notify('finished', 'Ignored before opt-in', 'body')).toBe(0);
    const reg = await call(ws, 'push.register', { token: null, enabled: true });
    expect(reg.result).toEqual({ registered: true, mode: 'direct' });
    expect(s.status().devices[0].pushRegistered).toBe(true);

    expect(await s.notify('finished', 'Chat done', 'Open Spacron')).toBe(1);
    await new Promise((r) => setTimeout(r, 25));
    expect(events).toMatchObject([{ kind: 'finished', title: 'Chat done', body: 'Open Spacron' }]);

    await call(ws, 'settings.set', { alerts: { finished: false } });
    expect(await s.notify('finished', 'Suppressed', 'body')).toBe(0);

    const off = await call(ws, 'push.register', { token: null, enabled: false });
    expect(off.result).toEqual({ registered: false, mode: 'off' });
    expect(await s.notify('failed', 'Paused', 'body')).toBe(0);
    ws.close();
  });

  it('keeps terminal input scoped to the socket and selected terminal', async () => {
    const port = 48000 + Math.floor(Math.random() * 90);
    const s = await make(port);
    const pair = await s.createPairing('Terminal test');
    const first = await connect(port, pair.token, pair.fingerprint);
    const second = await connect(port, pair.token, pair.fingerprint);
    expect((await call(first, 'terminals.list')).result.method).toBe('terminals.list');
    expect((await call(first, 'terminals.agents', { projectId: 'p1' })).result.method).toBe('terminals.agents');
    expect((await call(first, 'terminals.launch', { projectId: 'p1', command: 'codex' })).result.method).toBe('terminals.launch');
    const input = { id: 8, data: '\x03' };
    expect((await call(first, 'terminals.read', { id: 8 })).result.method).toBe('terminals.read');
    expect((await call(first, 'terminals.input', input)).error.code).toBe('forbidden');
    expect((await call(first, 'terminals.control', { id: 8 })).result.controlling).toBe(true);
    expect((await call(first, 'terminals.input', input)).result.params).toEqual(input);
    expect((await call(first, 'terminals.input', { ...input, id: 9 })).error.code).toBe('forbidden');
    expect((await call(second, 'terminals.input', input)).error.code).toBe('forbidden');
    expect((await call(first, 'terminals.control', { id: null })).result.controlling).toBe(false);
    expect((await call(first, 'terminals.input', input)).error.code).toBe('forbidden');
    first.close();
    second.close();
  });
});

it('binds browser control to a paired socket and a visible tab, drops stale input and skips unchanged frames', async () => {
  let url = 'https://example.org/page?private=abc';
  const events: unknown[] = [];
  const image = {
    isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }),
    resize: () => ({ toJPEG: () => Buffer.from('image') }),
  };
  const wc = {
    id: 8, getURL: () => url, capturePage: async () => image, isDestroyed: () => false,
    sendInputEvent: (event: unknown) => events.push(event),
  };
  const browser = {
    prepareMirrorViewport: () => {},
    getActiveTabId: () => 'a',
    listTabs: (options: { includeHidden?: boolean }) => [
      { id: 'a', title: 'Tab', url, ownerAgent: { name: 'Research bot', sessionId: 'internal' } }, ...(options?.includeHidden ? [{ id: 'private', url }] : []),
    ],
    getTabWebContents: () => wc,
  } as unknown as MirrorSource;
  const port = 48200 + Math.floor(Math.random() * 80);
  const server = await make(port, undefined, () => browser);
  await expect(server.dispatch('browser.frame', {})).rejects.toThrow('Pair');
  const pair = await server.createPairing('Mirror');
  const a = await connect(port, pair.token, pair.fingerprint);
  const b = await connect(port, pair.token, pair.fingerprint);
  const tap = { id: 'a', action: 'tap', x: .25, y: .5 };
  try {
    const list = browser.listTabs;
    let empty = true;
    browser.listTabs = options => empty ? [] : list(options);
    browser.createTab = () => {
      expect(empty).toBe(true);
      empty = false;
      return list()[0];
    };
    expect((await call(a, 'browser.frame')).result.id).toBeNull();
    const frame = (await call(a, 'browser.frame', { openIfEmpty: true })).result;
    expect(frame.tabs).toEqual([{ id: 'a', title: 'Tab', host: 'example.org', agent: 'Research bot' }]);
    expect(frame.jpeg).toBe(Buffer.from('image').toString('base64'));
    expect((await call(a, 'browser.input', tap)).error.message).toContain('Take control');
    expect((await call(a, 'browser.control', { id: 'a' })).result.controlling).toBe(true);
    expect((await call(b, 'browser.frame', { id: 'private' })).result.id).toBeNull();
    expect((await call(b, 'browser.input', tap)).error).toBeTruthy();
    expect((await call(a, 'browser.input', { ...tap, x: -1 })).error).toBeTruthy();
    expect((await call(a, 'browser.input', tap)).result.ok).toBe(true);
    expect(events[1]).toMatchObject({ type: 'mouseDown', x: 200, y: 300 });
    await new Promise(resolve => setTimeout(resolve, 170));
    const next = (await call(a, 'browser.frame', { hash: frame.hash })).result;
    expect(next.jpeg).toBeUndefined();
    expect(next.controlling).toBe(true);
    url = 'https://example.org/next';
    expect((await call(a, 'browser.input', tap)).error).toBeTruthy();
    expect(events).toHaveLength(3);
    expect((await call(a, 'browser.control', { id: null })).result.controlling).toBe(false);
    expect((await call(a, 'browser.execute')).error.code).toBe('unknown_method');
  } finally {
    a.close();
    b.close();
  }
});

it('shows each Project, Bot and Standard chat only its own browser', async () => {
  const all = [
    { id: 'p1', title: 'P1', url: 'https://one.test/', partition: 'persist:spacron-browser', projectId: 'one' },
    { id: 'p2', title: 'P2', url: 'https://two.test/', partition: 'persist:spacron-browser', projectId: 'two' },
    { id: 'bot', title: 'Bot', url: 'https://bot.test/', partition: 'spacron-bot-b1' },
    { id: 'chat', title: 'Chat', url: 'https://chat.test/', partition: 'spacron-chat-c-1' },
  ];
  const created: unknown[] = [];
  const source = {
    getActiveTabId: () => 'p1', listTabs: () => all,
    createTab: (options: unknown) => { created.push(options); return all[0]; },
    getTabWebContents: () => undefined,
  } as unknown as MirrorSource;
  const seen = async (scope?: object) => {
    // An id outside the scope returns the scoped list without capturing.
    const frame = await new BrowserMirror().request(source, 'browser.frame', { id: 'none', scope });
    return (frame as { tabs: { id: string }[] }).tabs.map(tab => tab.id);
  };
  expect(await seen()).toEqual(['p1', 'p2', 'bot', 'chat']);
  expect(await seen({ kind: 'project', id: 'two' })).toEqual(['p2']);
  expect(await seen({ kind: 'bot', id: 'b1' })).toEqual(['bot']);
  expect(await seen({ kind: 'chat', id: 'c:1' })).toEqual(['chat']);
  await expect(seen({ kind: 'other', id: 'x' })).rejects.toThrow('scope');
  await new BrowserMirror().request(source, 'browser.frame', { openIfEmpty: true, scope: { kind: 'chat', id: 'new' } })
    .catch(() => {});
  expect(created).toEqual([{ url: 'https://www.google.com/', activate: false, partition: 'spacron-chat-new' }]);
});

it('forwards arena methods, queues alerts while disconnected, and falls back when push fails', async () => {
  const port = 48300 + Math.floor(Math.random() * 80);
  let pushOk = false;
  const s = await make(port, async () => pushOk);
  const pair = await s.createPairing('Background phone');

  // 1. Register direct alerts, verify Arena methods forward cleanly.
  const ws1 = await connect(port, pair.token, pair.fingerprint);
  expect((await call(ws1, 'push.register', { token: null, enabled: true })).result).toEqual({ registered: true, mode: 'direct' });
  expect((await call(ws1, 'alerts.listen', { background: true })).result).toEqual({ ok: true, alertsEnabled: true });
  for (const [method, params] of [
    ['arena.list', {}],
    ['arena.models', { command: 'codex' }],
    ['arena.start', { task: 'Build a page', placement: 'empty', confirmed: true, agents: [] }],
    ['arena.delete', { runId: 'r1' }],
    ['arena.rank', { runId: 'r1', chatId: 'c1', place: 1 }],
    ['arena.judge.preview', { runId: 'r1' }],
    ['arena.judge', { runId: 'r1', evidence: 'reviewed' }],
    ['arena.files', { runId: 'r1', chatId: 'c1', relative: '' }],
  ] as const) {
    expect((await call(ws1, method, params)).result).toEqual({ method, params });
  }

  // 2. Disconnect (simulating brief network drop), fire alert, reconnect and confirm flush.
  const closed1 = new Promise((resolve) => ws1.once('close', resolve));
  ws1.close();
  await closed1;
  expect(await s.notify('finished', 'Agent Arena · Competitor 1 finished', 'Open Spacron to review.')).toBe(0);

  const received: any[] = [];
  const ws2 = await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}`, [PHONE_LINK_PROTOCOL, `token.${pair.token}`], {
      rejectUnauthorized: false,
      checkServerIdentity: ((_h: string, cert: { fingerprint256?: string }) =>
        cert.fingerprint256 === pair.fingerprint ? undefined : new Error('fingerprint mismatch')) as never,
    });
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.event === 'alert') received.push(frame.data);
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ kind: 'finished', title: 'Agent Arena · Competitor 1 finished' });
  expect(typeof received[0].id).toBe('string');

  // 3. When Expo Push fails, fall back to direct WebSocket delivery.
  expect((await call(ws2, 'push.register', { token: 'ExponentPushToken[fallback1234]', enabled: true })).result.mode).toBe('push');
  pushOk = false;
  expect(await s.notify('needs_input', 'Codex needs input', 'Allow command?')).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(received).toHaveLength(2);
  expect(received[1]).toMatchObject({ kind: 'needs_input', title: 'Codex needs input' });
  ws2.close();
}, 20000);
