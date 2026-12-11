import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { invoke } from '@tauri-apps/api/core';
import { isElectronRuntime } from '$lib/platform/bridge';

interface AlertPrefs {
  finished: boolean; needs_input: boolean; failed: boolean;
  quietHours: { enabled: boolean; start: string; end: string };
}
interface PhoneDevice {
  id: string; name: string; createdAt: number; lastSeen: number | null; connected: boolean;
  pushRegistered: boolean; alerts: AlertPrefs;
}
interface PhoneLinkStatus {
  enabled: boolean;
  listening: boolean;
  port: number;
  hosts: string[];
  fingerprint: string | null;
  error: string | null;
  devices: PhoneDevice[];
}

const card: React.CSSProperties = { border: '1px solid var(--border, #333)', borderRadius: 8, padding: 14, marginBottom: 14 };
const muted: React.CSSProperties = { opacity: 0.7, fontSize: 12 };

function when(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString() : 'never';
}

export default function PhoneLinkSettings() {
  const [status, setStatus] = useState<PhoneLinkStatus | null>(null);
  const [name, setName] = useState('My phone');
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setStatus(await invoke<PhoneLinkStatus>('phone_link_status')); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 4000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!isElectronRuntime()) return <p style={muted}>Phone link is only available in the desktop app.</p>;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const toggle = (enabled: boolean) => run(async () => {
    setStatus(await invoke<PhoneLinkStatus>('phone_link_set_enabled', { enabled }));
    if (!enabled) setQr(null);
  });

  const pair = () => run(async () => {
    const payload = await invoke('phone_link_pair', { name });
    setQr(await QRCode.toDataURL(JSON.stringify(payload), { width: 260, margin: 1 }));
  });

  const revoke = (id: string) => run(async () => {
    await invoke('phone_link_revoke', { deviceId: id });
  });

  const setAlerts = (id: string, alerts: Partial<AlertPrefs>) => run(async () => {
    await invoke('phone_link_set_alerts', { deviceId: id, alerts });
  });

  return (
    <div>
      <div style={card}>
        <label style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input type="checkbox" checked={status?.enabled ?? false} disabled={busy || !status}
            onChange={(e) => void toggle(e.target.checked)} />
          <strong>Allow phones to connect</strong>
        </label>
        <p style={muted}>
          Opens an encrypted connection on your home network (or Tailscale) so the Spacron phone app can see your agents.
          Off by default. Each phone gets its own key that you can revoke below.
        </p>
        {status?.enabled && (
          <p style={muted}>
            {status.listening ? `Listening on port ${status.port}` : 'Not listening'}
            {status.hosts.length > 0 && ` · ${status.hosts.join(', ')}`}
          </p>
        )}
        {(error || status?.error) && <p style={{ color: '#e5484d', fontSize: 12 }}>{error ?? status?.error}</p>}
      </div>

      {status?.enabled && status.listening && (
        <div style={card}>
          <strong>Pair a phone</strong>
          <p style={muted}>Give the phone a name, then scan the code from the Spacron phone app. The code is a one-time key for that phone only; treat it like a password.</p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            <button type="button" disabled={busy} onClick={() => void pair()}>Show pairing code</button>
          </div>
          {qr && <img src={qr} alt="Pairing QR code" width={260} height={260} style={{ background: '#fff', borderRadius: 6 }} />}
        </div>
      )}

      <div style={card}>
        <strong>Paired phones</strong>
        {status && status.devices.length === 0 && <p style={muted}>No phones paired yet.</p>}
        {status?.devices.map((d) => (
          <div key={d.id} style={{ padding: '8px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div>{d.name}{d.connected ? ' · connected' : ''}</div>
                <div style={muted}>Last seen {when(d.lastSeen)} · {d.pushRegistered ? 'alerts ready' : 'alerts not set up on the phone yet'}</div>
              </div>
              <button type="button" disabled={busy} onClick={() => void revoke(d.id)}>Revoke</button>
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 6, alignItems: 'center' }}>
              {(['finished', 'needs_input', 'failed'] as const).map((k) => (
                <label key={k} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={d.alerts[k]} disabled={busy}
                    onChange={(e) => void setAlerts(d.id, { [k]: e.target.checked })} />
                  {k === 'finished' ? 'Finished' : k === 'needs_input' ? 'Needs input' : 'Failed'}
                </label>
              ))}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={d.alerts.quietHours.enabled} disabled={busy}
                  onChange={(e) => void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, enabled: e.target.checked } })} />
                Quiet hours
              </label>
              {d.alerts.quietHours.enabled && (
                <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="time" value={d.alerts.quietHours.start} disabled={busy}
                    onChange={(e) => e.target.value && void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, start: e.target.value } })} />
                  to
                  <input type="time" value={d.alerts.quietHours.end} disabled={busy}
                    onChange={(e) => e.target.value && void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, end: e.target.value } })} />
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
