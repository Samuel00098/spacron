import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { invoke } from '@tauri-apps/api/core';
import { isElectronRuntime } from '$lib/platform/bridge';
import './ChatSettingsPane.css';
import './AutomationSettingsSection.css';
import './SettingsDetailRows.css';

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

function when(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString() : 'never';
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="settings-card"><h3>{title}</h3><div className="settings-card-body">{children}</div></section>;
}
function Row({ title, detail, children }: { title: string; detail?: string; children?: React.ReactNode }) {
  return <div className="settings-control-row">
    <div className="settings-control-copy"><span>{title}</span>{detail && <small>{detail}</small>}</div>
    {children && <div className="settings-control">{children}</div>}
  </div>;
}
function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" className={`settings-toggle${checked ? ' active' : ''}`} disabled={disabled}
    onClick={() => onChange(!checked)} aria-label={label} aria-pressed={checked}><span /></button>;
}

const ALERT_ROWS = [
  { key: 'finished', title: 'Finished', detail: 'An agent completed its turn.' },
  { key: 'needs_input', title: 'Needs input', detail: 'An agent is waiting on you.' },
  { key: 'failed', title: 'Failed', detail: 'An agent could not complete.' },
] as const;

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

  if (!isElectronRuntime()) return <p className="settings-detail-empty">Phone link is only available in the desktop app.</p>;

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
  const revoke = (id: string) => run(async () => { await invoke('phone_link_revoke', { deviceId: id }); });
  const setAlerts = (id: string, alerts: Partial<AlertPrefs>) => run(async () => {
    await invoke('phone_link_set_alerts', { deviceId: id, alerts });
  });

  const enabled = status?.enabled ?? false;
  const listening = enabled && !!status?.listening;
  const err = error ?? status?.error;

  return (
    <div className="automation-settings">
      <Section title="Phone link">
        <Row title="Allow phones to connect"
          detail="Opens an encrypted connection on your home network (or Tailscale) so the Spacron phone app can see your agents. Off by default. Each phone gets its own key that you can revoke.">
          <Toggle label="Allow phones to connect" checked={enabled} disabled={busy || !status} onChange={(v) => void toggle(v)} />
        </Row>
        {enabled && (
          <Row title="Status"
            detail={status!.hosts.length > 0 ? `Reachable at ${status!.hosts.join(', ')}` : undefined}>
            <span className="automation-settings-value">{listening ? `Listening on port ${status!.port}` : 'Not listening'}</span>
          </Row>
        )}
        {err && <Row title="Problem"><span className="settings-detail-status is-error">{err}</span></Row>}
      </Section>

      {listening && (
        <Section title="Pair a phone">
          <Row title="Phone name" detail="Shown in the list below. The code is a one-time key for that phone only; treat it like a password.">
            <div className="settings-detail-control">
              <input className="settings-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Phone name" />
              <div className="settings-detail-actions">
                <button type="button" className="settings-primary" disabled={busy || !name.trim()} onClick={() => void pair()}>Show pairing code</button>
              </div>
            </div>
          </Row>
          {qr && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 20px 18px' }}>
              <img src={qr} alt="Pairing QR code" width={220} height={220} style={{ background: '#fff', borderRadius: 10, padding: 6 }} />
            </div>
          )}
        </Section>
      )}

      <Section title="Paired phones">
        {status && status.devices.length === 0 && <div className="settings-detail-empty" style={{ padding: '14px 20px' }}>No phones paired yet.</div>}
        {status?.devices.map((d) => (
          <div key={d.id}>
            <div className="automation-settings-item">
              <div className="automation-settings-item-copy">
                <strong>{d.name}{d.connected ? ' · connected' : ''}</strong>
                <small>Last seen {when(d.lastSeen)} · {d.pushRegistered ? 'alerts ready' : 'alerts not set up on the phone yet'}</small>
              </div>
              <div className="automation-settings-item-actions">
                <button type="button" className="settings-secondary danger" disabled={busy} onClick={() => void revoke(d.id)}>Revoke</button>
              </div>
            </div>
            {ALERT_ROWS.map((a) => (
              <Row key={a.key} title={a.title} detail={a.detail}>
                <Toggle label={`${a.title} alerts for ${d.name}`} checked={d.alerts[a.key]} disabled={busy}
                  onChange={(v) => void setAlerts(d.id, { [a.key]: v })} />
              </Row>
            ))}
            <Row title="Quiet hours" detail="No alerts between these times.">
              <div className="settings-detail-actions" style={{ alignItems: 'center' }}>
                {d.alerts.quietHours.enabled && (<>
                  <input type="time" className="settings-input" value={d.alerts.quietHours.start} disabled={busy} aria-label="Quiet hours start"
                    onChange={(e) => e.target.value && void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, start: e.target.value } })} />
                  <span className="automation-settings-value">to</span>
                  <input type="time" className="settings-input" value={d.alerts.quietHours.end} disabled={busy} aria-label="Quiet hours end"
                    onChange={(e) => e.target.value && void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, end: e.target.value } })} />
                </>)}
                <Toggle label={`Quiet hours for ${d.name}`} checked={d.alerts.quietHours.enabled} disabled={busy}
                  onChange={(v) => void setAlerts(d.id, { quietHours: { ...d.alerts.quietHours, enabled: v } })} />
              </div>
            </Row>
          </div>
        ))}
      </Section>
    </div>
  );
}
