import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { activeServerPhoneUrl, createServerDevice, listServerDevices, revokeServerDevice, setServerDeviceControl, type ServerPhoneDevice } from '$lib/services/phone-server-link';
import { invoke } from '@tauri-apps/api/core';
import { isElectronRuntime } from '$lib/platform/bridge';
import { PhoneTailscaleGuide } from './TailscaleGuide';
import './ChatSettingsPane.css';
import './AutomationSettingsSection.css';
import './SettingsDetailRows.css';
import './PhoneLinkSettings.css';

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
  const [qr, setQr] = useState<{ src: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverDevices, setServerDevices] = useState<ServerPhoneDevice[]>([]);
  const [serverNote, setServerNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setStatus(await invoke<PhoneLinkStatus>('phone_link_status')); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => { listServerDevices().then(setServerDevices, () => setServerDevices([])); }, [qr]);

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
    const phoneName = name.trim();
    const payload = await invoke<Record<string, unknown>>('phone_link_pair', { name: phoneName });
    // With a remote workspace active, also pair the phone with the box so it works while this laptop is off.
    let server: { url: string; token: string } | null = null;
    try { server = await createServerDevice(phoneName); } catch { /* box unreachable or without phone support: pair with the laptop only */ }
    if (server) payload.server = { url: server.url, token: server.token };
    setServerNote(server ? 'Also paired with your remote server. Turn on control below to run agents from this phone while your computer is off.'
      : activeServerPhoneUrl() ? 'Could not reach the remote server, so this pairing works only while your laptop is on.'
      : null);
    const src = await QRCode.toDataURL(JSON.stringify(payload), { width: 260 });
    setQr({ src, name: phoneName });
  });
  const revoke = (id: string) => run(async () => { await invoke('phone_link_revoke', { deviceId: id }); });
  const revokeServer = (id: string) => run(async () => { await revokeServerDevice(id); setServerDevices(await listServerDevices()); });
  const setControl = (id: string, control: boolean) => run(async () => {
    await setServerDeviceControl(id, control);
    setServerDevices(await listServerDevices());
  });
  const setAlerts = (id: string, alerts: Partial<AlertPrefs>) => run(async () => {
    await invoke('phone_link_set_alerts', { deviceId: id, alerts });
  });

  const enabled = status?.enabled ?? false;
  const listening = enabled && !!status?.listening;
  const err = error ?? status?.error;

  return (
    <div className="automation-settings phone-settings">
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
        <Section title="Use it away from home">
          <PhoneTailscaleGuide hosts={status!.hosts} />
        </Section>
      )}

      {listening && (
        <Section title="Pair a phone">
          <Row title="Phone name" detail="Shown in the list below. The code is a one-time key for that phone only; treat it like a password.">
            <div className="phone-pair-control">
              <input className="settings-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Phone name" />
              <button type="button" className="settings-primary" disabled={busy || !name.trim()} onClick={() => void pair()}>Show pairing code</button>
            </div>
          </Row>
          {qr && (
            <div className="phone-qr">
              <img src={qr.src} alt="Pairing QR code" width={260} height={260} />
              <small>Scan this one-time code with the Spacron phone app to pair “{qr.name}”.</small>
            </div>
          )}
        </Section>
      )}

      {(serverDevices.length > 0 || serverNote) && (
        <Section title="Remote server phones">
          {serverNote && <div className="settings-detail-empty phone-empty" role="status">{serverNote}</div>}
          {serverDevices.map((d) => (
            <div key={d.id} className="phone-device">
              <div className="phone-device-head">
                <div className="phone-device-copy">
                  <span className="phone-device-name">{d.name}</span>
                  <small>{d.control
                    ? 'Can message, stop and approve agents on your server while your computer is off. Works over Tailscale or an encrypted connection only.'
                    : 'Can read chats on your server while your computer is off. Messages wait until it is back.'}</small>
                </div>
                <div className="automation-settings-item-actions">
                  <Toggle label={`Let ${d.name} control agents on the server`} checked={d.control === true} disabled={busy}
                    onChange={(on) => void setControl(d.id, on)} />
                  <button type="button" className="settings-secondary danger" disabled={busy} onClick={() => void revokeServer(d.id)}>Revoke</button>
                </div>
              </div>
            </div>
          ))}
        </Section>
      )}

      <Section title="Paired phones">
        <div className="settings-detail-empty phone-empty" role="status" hidden={!!status?.devices.length}>
          {status ? 'No phones paired yet.' : error ? 'Could not load paired phones.' : 'Loading paired phones…'}
        </div>
        {status?.devices.map((d) => (
          <div key={d.id} className="phone-device">
            <div className="phone-device-head">
              <div className="phone-device-copy">
                <span className="phone-device-name"><i className={`phone-device-dot${d.connected ? ' on' : ''}`} />{d.name}{d.connected ? ' · connected' : ''}</span>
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
              <div className="phone-quiet">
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
