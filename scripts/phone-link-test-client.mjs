// Stand-in for the phone app. Paste the pairing JSON (shown by Settings > Phone) as the argument:
//   node scripts/phone-link-test-client.mjs '<pairing-json>'
import WebSocket from 'ws';

const p = JSON.parse(process.argv[2] ?? '{}');
if (!p.hosts?.length || !p.token || !p.fingerprint) {
  console.error('Usage: node scripts/phone-link-test-client.mjs \'<pairing json>\'');
  process.exit(1);
}
const ws = new WebSocket(`wss://${p.hosts[0]}:${p.port}`, ['spacron.v1', `token.${p.token}`], {
  rejectUnauthorized: false,
  checkServerIdentity: (_h, c) => (c.fingerprint256 === p.fingerprint ? undefined : new Error('fingerprint mismatch')),
});
let n = 0;
const send = (method) => ws.send(JSON.stringify({ id: String(++n), method, params: {} }));
ws.on('open', () => { console.log('connected'); send('ping'); send('agents.status'); });
ws.on('message', (m) => console.log(m.toString()));
ws.on('error', (e) => { console.error('error:', e.message); process.exit(1); });
setTimeout(() => process.exit(0), 20000);
