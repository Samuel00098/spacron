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
    if (sv && typeof sv.url === 'string' && /^wss:\/\/[^\s]+$/.test(sv.url) && sv.url.length < 512 && typeof sv.token === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(sv.token)) {
      out.server = { url: sv.url, token: sv.token };
    }
    return out;
  } catch {
    return null;
  }
}
