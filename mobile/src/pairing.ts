/** What the desktop shows as a QR code (Settings → Phone). */
export interface PairingPayload {
  v: 1;
  hosts: string[];
  port: number;
  fingerprint: string;
  token: string;
  deviceId: string;
  name: string;
  /** Remote spacron-server this phone may fall back to when the laptop is off. */
  server?: { url: string; token: string };
}

export function parsePairing(text: string): PairingPayload | null {
  try {
    const p = JSON.parse(text) as Partial<PairingPayload>;
    if (p.v !== 1 || !Array.isArray(p.hosts) || p.hosts.length === 0) return null;
    if (!p.hosts.every((h) => typeof h === 'string' && h.length < 256)) return null;
    if (typeof p.port !== 'number' || typeof p.token !== 'string' || !p.token) return null;
    if (typeof p.fingerprint !== 'string' || typeof p.deviceId !== 'string') return null;
    const out: PairingPayload = { v: 1, hosts: p.hosts, port: p.port, fingerprint: p.fingerprint, token: p.token, deviceId: p.deviceId, name: String(p.name ?? 'This phone') };
    const sv = p.server;
    // Only an encrypted socket: the token would otherwise cross the internet in clear.
    if (sv && typeof sv.url === 'string' && validServerUrl(sv.url) && sv.url.length < 512 && typeof sv.token === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(sv.token)) {
      out.server = { url: sv.url, token: sv.token };
    }
    return out;
  } catch {
    return null;
  }
}

/** Plain ws:// is fine only on a private network (LAN, Tailscale, loopback); public hosts must use wss://. */
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.ts.net')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

function validServerUrl(url: string): boolean {
  const m = /^(wss?):\/\/(\[[0-9a-f:]+\]|[^\s/:?#]+)(?::\d+)?(?:[/?#]\S*)?$/i.exec(url);
  return !!m && (m[1].toLowerCase() === 'wss' || isPrivateHost(m[2]));
}
