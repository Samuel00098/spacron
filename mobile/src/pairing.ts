/** What the desktop shows as a QR code (Settings → Phone). */
export interface PairingPayload {
  v: 1;
  hosts: string[];
  port: number;
  fingerprint: string;
  token: string;
  deviceId: string;
  name: string;
}

export function parsePairing(text: string): PairingPayload | null {
  try {
    const p = JSON.parse(text) as Partial<PairingPayload>;
    if (p.v !== 1 || !Array.isArray(p.hosts) || p.hosts.length === 0) return null;
    if (!p.hosts.every((h) => typeof h === 'string' && h.length < 256)) return null;
    if (typeof p.port !== 'number' || typeof p.token !== 'string' || !p.token) return null;
    if (typeof p.fingerprint !== 'string' || typeof p.deviceId !== 'string') return null;
    return { v: 1, hosts: p.hosts, port: p.port, fingerprint: p.fingerprint, token: p.token, deviceId: p.deviceId, name: String(p.name ?? 'This phone') };
  } catch {
    return null;
  }
}
