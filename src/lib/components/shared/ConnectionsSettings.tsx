import LinkMap from './LinkMap';
import MachineLink from './MachineLink';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { invoke } from '@tauri-apps/api/core';
import { isElectronRuntime } from '$lib/platform/bridge';
import { useStore } from '$lib/react/useStore';
import {
  activeServerPhoneUrl,
  createServerDevice,
  listServerDevices,
  revokeServerDevice,
  type ServerPhoneDevice,
} from '$lib/services/phone-server-link';
import {
  activeConnection,
  addRemoteConnection,
  connectRemote,
  connectionStatus,
  disconnectRemote,
  getRemoteToken,
  hostLabel,
  remoteConnections,
  removeRemoteConnection,
  setReconnectOnStartup,
  updateRemoteConnection,
  type ConnectionStatus,
} from '$lib/stores/remoteWorkspace';
import {
  describeMachine,
  loadLocalMachineInfo,
  localComputerLabel,
  localMachine,
  machineStatuses,
  sameMachineAs,
  watchMachines,
} from '$lib/services/remote-machines';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import RemoteFolderPicker from '$lib/components/layout/RemoteFolderPicker';
import RemoteSetupWizard from '$lib/components/layout/RemoteSetupWizard';
import { isTailscaleHost, PhoneTailscaleGuide, RemoteTailscaleGuide } from './TailscaleGuide';
import './ChatSettingsPane.css';
import './AutomationSettingsSection.css';
import './SettingsDetailRows.css';
import './PhoneLinkSettings.css';
import './ConnectionsSettings.css';

interface AlertPrefs {
  finished: boolean;
  needs_input: boolean;
  failed: boolean;
  quietHours: { enabled: boolean; start: string; end: string };
}

interface PhoneDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number | null;
  connected: boolean;
  pushRegistered: boolean;
  alerts: AlertPrefs;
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

type RemoteFormState = { id: string | null; name: string; url: string; linkUrl: string; token: string };
const EMPTY_REMOTE_FORM: RemoteFormState = { id: null, name: '', url: '', linkUrl: '', token: '' };

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  disconnected: 'Local',
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  error: 'Error',
};

const ALERT_ROWS = [
  { key: 'finished', title: 'Finished', detail: 'An agent completed its turn.' },
  { key: 'needs_input', title: 'Needs input', detail: 'An agent is waiting on you.' },
  { key: 'failed', title: 'Failed', detail: 'An agent could not complete.' },
] as const;

function settingsKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

function when(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString() : 'never';
}

function isTailscaleUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return isTailscaleHost(host) || host.endsWith('.ts.net');
  } catch {
    return false;
  }
}

function isPortInUseError(err: string | null | undefined): boolean {
  if (!err) return false;
  return /EADDRINUSE|address already in use/i.test(err);
}

function Section({
  title,
  headerAction,
  children,
}: {
  title: string;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="settings-card" data-settings-section={settingsKey(title)}>
      <div className="conn-section-head">
        <h3>{title}</h3>
        {headerAction && <div className="conn-section-head-action">{headerAction}</div>}
      </div>
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function Row({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="settings-control-row" data-settings-key={settingsKey(title)}>
      <div className="settings-control-copy">
        <span>{title}</span>
        {detail && <small>{detail}</small>}
      </div>
      {children && <div className="settings-control">{children}</div>}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`settings-toggle${checked ? ' active' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      aria-label={label}
      aria-pressed={checked}
    >
      <span />
    </button>
  );
}

export default function ConnectionsSettings() {
  // ── Environments (Local + Tailscale / Remote servers) ────────────────────
  const connections = useStore(remoteConnections);
  const active = useStore(activeConnection);
  const remoteStatus = useStore(connectionStatus);
  const machines = useStore(machineStatuses);
  const localInfo = useStore(localMachine);
  useEffect(() => watchMachines(), []);
  useEffect(() => {
    void loadLocalMachineInfo();
  }, []);

  const [remoteForm, setRemoteForm] = useState<RemoteFormState | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const vpsTriggerRef = useRef<HTMLButtonElement>(null);

  const remoteBusy = remoteStatus === 'connecting' || remoteStatus === 'reconnecting';

  // ── Sharing & access (Phone link over LAN / Tailscale) ───────────────────
  const electron = isElectronRuntime();
  const [phoneStatus, setPhoneStatus] = useState<PhoneLinkStatus | null>(null);
  const [phoneName, setPhoneName] = useState('My phone');
  const [qr, setQr] = useState<{ src: string; name: string } | null>(null);
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [serverDevices, setServerDevices] = useState<ServerPhoneDevice[]>([]);
  const [serverNote, setServerNote] = useState<string | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(true);
  const [expandedAlertsId, setExpandedAlertsId] = useState<string | null>(null);
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [copiedFingerprint, setCopiedFingerprint] = useState(false);

  const refreshPhone = useCallback(async () => {
    if (!electron) return;
    try {
      setPhoneStatus(await invoke<PhoneLinkStatus>('phone_link_status'));
    } catch (e) {
      setPhoneError(e instanceof Error ? e.message : String(e));
    }
  }, [electron]);

  useEffect(() => {
    if (!electron) return;
    listServerDevices().then(setServerDevices, () => setServerDevices([]));
  }, [electron, qr, active?.id, remoteStatus]);

  useEffect(() => {
    if (!electron) return;
    void refreshPhone();
    const timer = setInterval(() => void refreshPhone(), 4000);
    return () => clearInterval(timer);
  }, [electron, refreshPhone]);

  const runPhone = async (fn: () => Promise<unknown>) => {
    setPhoneBusy(true);
    setPhoneError(null);
    try {
      await fn();
      await refreshPhone();
    } catch (e) {
      setPhoneError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhoneBusy(false);
    }
  };

  const togglePhoneLink = (enabled: boolean) =>
    runPhone(async () => {
      setPhoneStatus(await invoke<PhoneLinkStatus>('phone_link_set_enabled', { enabled }));
      if (!enabled) setQr(null);
    });

  const retryPhoneLink = () => togglePhoneLink(true);

  const pairDevice = () =>
    runPhone(async () => {
      const label = phoneName.trim();
      const payload = await invoke<Record<string, unknown>>('phone_link_pair', { name: label });
      let server: { url: string; token: string } | null = null;
      try {
        server = await createServerDevice(label);
      } catch {
        /* remote box unreachable or without phone support */
      }
      if (server) payload.server = { url: server.url, token: server.token };
      setServerNote(
        server
          ? `Also paired with ${active?.name ?? 'your remote server'} (read-only while this computer is off).`
          : activeServerPhoneUrl()
            ? 'Could not reach the remote server, so this pairing works only while this computer is on.'
            : null,
      );
      const src = await QRCode.toDataURL(JSON.stringify(payload), { width: 240 });
      setQr({ src, name: label });
    });

  const revokeDevice = (id: string) =>
    runPhone(async () => {
      await invoke('phone_link_revoke', { deviceId: id });
      if (expandedAlertsId === id) setExpandedAlertsId(null);
    });

  const revokeServer = (id: string) =>
    runPhone(async () => {
      await revokeServerDevice(id);
      setServerDevices(await listServerDevices());
    });

  const revokeAllDevices = () =>
    runPhone(async () => {
      const localIds = phoneStatus?.devices.map((d) => d.id) ?? [];
      for (const id of localIds) {
        await invoke('phone_link_revoke', { deviceId: id });
      }
      for (const d of serverDevices) {
        await revokeServerDevice(d.id);
      }
      setServerDevices([]);
      setExpandedAlertsId(null);
      setConfirmRevokeAll(false);
    });

  const setDeviceAlerts = (id: string, alerts: Partial<AlertPrefs>) =>
    runPhone(async () => {
      await invoke('phone_link_set_alerts', { deviceId: id, alerts });
    });

  const submitRemoteForm = async (e: FormEvent) => {
    e.preventDefault();
    if (!remoteForm) return;
    const url = remoteForm.url.trim();
    const linkUrl = remoteForm.linkUrl.trim();
    const token = remoteForm.token.trim();
    if (!url || !token) return;
    try {
      if (remoteForm.id) {
        await updateRemoteConnection(remoteForm.id, { name: remoteForm.name, url, linkUrl, token });
      } else {
        await addRemoteConnection({
          name: remoteForm.name,
          url,
          ...(linkUrl ? { linkUrl } : {}),
          token,
        });
      }
      setRemoteForm(null);
    } catch (err) {
      const { showToast } = await import('$lib/stores/notification');
      showToast(`Couldn't save remote: ${(err as Error)?.message ?? String(err)}`, 'error', 5000);
    }
  };

  const copyFingerprint = async () => {
    if (!phoneStatus?.fingerprint) return;
    try {
      await copyTextToClipboard(phoneStatus.fingerprint);
      setCopiedFingerprint(true);
      window.setTimeout(() => setCopiedFingerprint(false), 2000);
    } catch {
      /* ignore clipboard error */
    }
  };

  const phoneEnabled = phoneStatus?.enabled ?? false;
  const phoneListening = phoneEnabled && !!phoneStatus?.listening;
  const phoneErr = phoneError ?? phoneStatus?.error;
  const portConflict = isPortInUseError(phoneErr);
  const localTailscaleIp = phoneStatus?.hosts.find(isTailscaleHost) ?? null;
  const localDevices = phoneStatus?.devices ?? [];
  const totalDevices = localDevices.length + serverDevices.length;

  return (
    <div className="automation-settings phone-settings conn-settings">
      {/* ── 1. Environments ──────────────────────────────────────────────── */}
      <Section
        title="Environments"
        headerAction={
          <div className="conn-head-buttons">
            <button
              type="button"
              className={`settings-secondary conn-map-btn${mapOpen ? ' is-open' : ''}`}
              aria-expanded={mapOpen}
              onClick={() => setMapOpen((v) => !v)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="5" r="2.5" />
                <circle cx="5" cy="19" r="2.5" />
                <circle cx="19" cy="19" r="2.5" />
                <path d="M10.8 7.2 6.2 16.8" />
                <path d="M13.2 7.2 17.8 16.8" />
                <path d="M7.5 19h9" />
              </svg>
              <span>{mapOpen ? 'Hide map' : 'Show map'}</span>
            </button>
            {!remoteForm && (
              <button
                type="button"
                className="settings-secondary"
                onClick={() => setRemoteForm({ ...EMPTY_REMOTE_FORM })}
              >
                + Add remote
              </button>
            )}
            <button
              type="button"
              className="settings-primary"
              ref={vpsTriggerRef}
              onClick={() => {
                setRemoteForm(null);
                setSetupOpen(true);
              }}
            >
              Set up a new VPS…
            </button>
          </div>
        }
      >
        <LinkMap
          open={mapOpen}
          onOpenChange={setMapOpen}
          onAddRemote={() => setRemoteForm({ ...EMPTY_REMOTE_FORM })}
          localTailscaleIp={localTailscaleIp}
        />
        {/* Local environment row */}
        <div
          className={`conn-row conn-env-row${!active ? ' is-active' : ''}`}
          data-settings-key="this-computer"
        >
          <div className="conn-env-icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          </div>
          <div className="conn-env-copy">
            <div className="conn-env-title">
              <span className={`conn-dot${!active ? ' is-connected' : ''}`} />
              <strong>{localComputerLabel(localInfo)}</strong>
              <span className="conn-pill">Local</span>
              {localTailscaleIp && <span className="conn-pill is-tailscale">Tailscale · {localTailscaleIp}</span>}
            </div>
            <small>Run terminals, files, and agents directly on this machine.</small>
          </div>
          <div className="conn-env-actions">
            {!active ? (
              <span className="conn-status-badge is-active">Active</span>
            ) : (
              <button
                type="button"
                className="settings-secondary"
                onClick={() => void disconnectRemote()}
              >
                Switch to Local
              </button>
            )}
          </div>
        </div>

        {/* Saved remote environments */}
        {connections.map((conn) => {
          const isActive = active?.id === conn.id;
          const tailscale = isTailscaleUrl(conn.url);
          const dotClass = isActive
            ? remoteStatus === 'connected'
              ? 'is-connected'
              : remoteStatus === 'connecting' || remoteStatus === 'reconnecting'
                ? 'is-busy'
                : remoteStatus === 'error'
                  ? 'is-error'
                  : ''
            : machines[conn.id]?.state === 'online'
              ? 'is-connected'
              : machines[conn.id]?.state === 'unauthorized'
                ? 'is-error'
                : '';
          const duplicateOf = sameMachineAs(conn.id, machines, connections);

          return (
            <div
              key={conn.id}
              className={`conn-row conn-env-row${isActive ? ' is-active' : ''}`}
            >
              <div className="conn-env-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="4" width="20" height="7" rx="2" />
                  <rect x="2" y="13" width="20" height="7" rx="2" />
                  <line x1="6" y1="7.5" x2="6.01" y2="7.5" />
                  <line x1="6" y1="16.5" x2="6.01" y2="16.5" />
                </svg>
              </div>
              <div className="conn-env-copy">
                <div className="conn-env-title">
                  <span className={`conn-dot ${dotClass}`} />
                  <strong>{conn.name}</strong>
                  {tailscale && <span className="conn-pill is-tailscale">Tailscale</span>}
                  {conn.reconnectOnStartup && <span className="conn-pill">Auto-reconnect</span>}
                </div>
                <small>
                  {hostLabel(conn.url)}
                  {conn.linkUrl ? ` · Server link: ${hostLabel(conn.linkUrl)}` : ''}
                </small>
                <small title={machines[conn.id]?.detail}>
                  {describeMachine(machines[conn.id])}
                  {duplicateOf && ` · Same machine as ${duplicateOf}`}
                </small>
                <MachineLink conn={conn} />
              </div>
              <div className="conn-env-actions">
                {isActive ? (
                  <>
                    <span className={`conn-status-badge is-${remoteStatus}`}>
                      {STATUS_LABEL[remoteStatus] || 'Active'}
                    </span>
                    <button
                      type="button"
                      className="settings-secondary"
                      onClick={() => {
                        setRemoteForm(null);
                        setFolderPickerOpen(true);
                      }}
                      disabled={remoteBusy}
                    >
                      Open folder…
                    </button>
                    <button
                      type="button"
                      className="settings-secondary"
                      onClick={() => void disconnectRemote()}
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="settings-secondary"
                    onClick={() => void connectRemote(conn.id)}
                    disabled={remoteBusy}
                  >
                    Connect
                  </button>
                )}

                <button
                  type="button"
                  className={`conn-icon-btn${conn.reconnectOnStartup ? ' is-on' : ''}`}
                  title={
                    conn.reconnectOnStartup
                      ? 'Reconnecting on startup so agents come back on their own'
                      : 'Reconnect on startup'
                  }
                  aria-label={`Reconnect ${conn.name} on startup`}
                  aria-pressed={!!conn.reconnectOnStartup}
                  onClick={() => setReconnectOnStartup(conn.id, !conn.reconnectOnStartup)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M13 2 4.5 13.5H12l-1 8.5 8.5-11.5H11z" />
                  </svg>
                </button>

                <button
                  type="button"
                  className="conn-icon-btn"
                  title={`Edit ${conn.name}`}
                  aria-label={`Edit ${conn.name}`}
                  onClick={async () => {
                    const token = await getRemoteToken(conn.id);
                    setRemoteForm({ id: conn.id, name: conn.name, url: conn.url, linkUrl: conn.linkUrl ?? '', token });
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z" />
                  </svg>
                </button>

                <button
                  type="button"
                  className={`conn-icon-btn is-danger${confirmRemoveId === conn.id ? ' is-armed' : ''}`}
                  title={
                    confirmRemoveId === conn.id
                      ? 'Click again to remove. This deletes the saved token too.'
                      : `Remove ${conn.name}`
                  }
                  aria-label={
                    confirmRemoveId === conn.id
                      ? `Confirm removing ${conn.name}`
                      : `Remove ${conn.name}`
                  }
                  onClick={() => {
                    if (confirmRemoveId !== conn.id) {
                      setConfirmRemoveId(conn.id);
                      window.setTimeout(() => {
                        setConfirmRemoveId((cur) => (cur === conn.id ? null : cur));
                      }, 4000);
                      return;
                    }
                    setConfirmRemoveId(null);
                    void removeRemoteConnection(conn.id);
                  }}
                >
                  {confirmRemoveId === conn.id ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 6h18" />
                      <path d="M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          );
        })}

        {connections.length === 0 && !remoteForm && (
          <div className="conn-row conn-empty-note">
            <span className="conn-empty-icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="4" width="20" height="7" rx="2" />
                <rect x="2" y="13" width="20" height="7" rx="2" />
                <line x1="6" y1="7.5" x2="6.01" y2="7.5" />
                <line x1="6" y1="16.5" x2="6.01" y2="16.5" />
              </svg>
            </span>
            <span>
              No remote servers saved yet. Connect a Linux, Mac, or Windows machine over Tailscale using{' '}
              <button
                type="button"
                className="conn-inline-action"
                onClick={() => {
                  setRemoteForm(null);
                  setSetupOpen(true);
                }}
              >
                Set up a new VPS…
              </button>{' '}
              or{' '}
              <button
                type="button"
                className="conn-inline-action"
                onClick={() => setRemoteForm({ ...EMPTY_REMOTE_FORM })}
              >
                + Add remote
              </button>
              .
            </span>
          </div>
        )}

        {/* Inline add / edit remote form */}
        {remoteForm && (
          <form className="conn-row conn-remote-form" onSubmit={submitRemoteForm}>
            <div className="conn-remote-form-head">
              <div className="conn-remote-form-title">
                {remoteForm.id ? 'Edit remote server' : 'Add a remote server'}
              </div>
              <span className="conn-remote-form-sub">
                Connect directly to a machine running <code>spacron-server</code> over Tailscale.
              </span>
            </div>

            <div className="conn-remote-form-grid">
              <label className="conn-field">
                <span>Name (optional)</span>
                <input
                  className="conn-input"
                  placeholder="My VPS"
                  value={remoteForm.name}
                  onChange={(e) => setRemoteForm({ ...remoteForm, name: e.target.value })}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="conn-field">
                <span>Server URL</span>
                <input
                  className="conn-input"
                  placeholder="ws://100.x.y.z:9000/pty or wss://host:9000/pty"
                  value={remoteForm.url}
                  onChange={(e) => setRemoteForm({ ...remoteForm, url: e.target.value })}
                  spellCheck={false}
                  autoComplete="off"
                  autoFocus
                />
              </label>
              <label className="conn-field conn-field-full">
                <span>Access token</span>
                <input
                  className="conn-input"
                  placeholder="Paste the token from spacron-server"
                  value={remoteForm.token}
                  onChange={(e) => setRemoteForm({ ...remoteForm, token: e.target.value })}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="conn-field conn-field-full">
                <span>Address for other servers (optional)</span>
                <input
                  className="conn-input"
                  placeholder="Tailscale or wss:// address (only needed if Server URL above is localhost/tunnel)"
                  value={remoteForm.linkUrl}
                  onChange={(e) => setRemoteForm({ ...remoteForm, linkUrl: e.target.value })}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            </div>

            <div className="conn-remote-form-foot">
              <RemoteTailscaleGuide />
              <div className="conn-remote-form-actions">
                <button
                  type="button"
                  className="settings-secondary"
                  onClick={() => setRemoteForm(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="settings-primary"
                  disabled={!remoteForm.url.trim() || !remoteForm.token.trim()}
                >
                  {remoteForm.id ? 'Save remote' : 'Add remote'}
                </button>
              </div>
            </div>
          </form>
        )}
      </Section>

      {/* ── 2. Sharing & access ──────────────────────────────────────────── */}
      <Section title="Sharing & access">
        {!electron ? (
          <div className="conn-row settings-detail-empty">
            Device sharing and phone access are only available in the desktop app.
          </div>
        ) : (
          <>
            <Row
              title="Allow phones to connect"
              detail="Opens an encrypted TLS connection on your local network and Tailscale so the Spacron phone app can reach your agents. Off by default."
            >
              <Toggle
                label="Allow phones to connect"
                checked={phoneEnabled}
                disabled={phoneBusy || !phoneStatus}
                onChange={(v) => void togglePhoneLink(v)}
              />
            </Row>

            {phoneEnabled && phoneStatus && (
              <Row
                title="Network & Tailscale"
                detail={
                  phoneStatus.hosts.length > 0
                    ? `Reachable at ${phoneStatus.hosts.join(', ')}`
                    : 'No network addresses detected yet.'
                }
              >
                <div className="conn-status-stack">
                  <span
                    className={`conn-status-badge ${
                      phoneListening ? 'is-connected' : portConflict ? 'is-connecting' : 'is-error'
                    }`}
                  >
                    {phoneListening
                      ? `Listening · port ${phoneStatus.port}`
                      : portConflict
                        ? `Port ${phoneStatus.port} in use`
                        : 'Not listening'}
                  </span>
                  <span className={`conn-pill${localTailscaleIp ? ' is-tailscale' : ''}`}>
                    {localTailscaleIp ? `Tailscale · ${localTailscaleIp}` : 'Tailscale off'}
                  </span>
                </div>
              </Row>
            )}

            {phoneErr && (
              <div className="conn-row conn-alert-row" role="alert">
                <div className={`conn-callout${portConflict ? ' is-warn' : ' is-error'}`}>
                  <div className="conn-callout-copy">
                    <strong>
                      {portConflict
                        ? `Port ${phoneStatus?.port ?? 47821} is already in use by another Spacron instance`
                        : 'Phone gateway could not start'}
                    </strong>
                    <small>
                      {portConflict
                        ? 'Your installed Spacron app is likely already running Phone link on this port. Close the other Spacron window to listen from this build, then click Retry.'
                        : phoneErr}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="settings-secondary"
                    disabled={phoneBusy}
                    onClick={() => void retryPhoneLink()}
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}

            {phoneEnabled && (
              <>
                <Row
                  title="Pair a phone"
                  detail={
                    phoneListening
                      ? 'Shown in the list below. Generates a one-time QR key for that phone only; treat it like a password.'
                      : portConflict
                        ? 'Unavailable while another Spacron instance holds the port. Close the other instance and retry above to generate a pairing code here.'
                        : 'Waiting for the local phone gateway to start listening.'
                  }
                >
                  <div className="phone-pair-control">
                    <input
                      className="settings-input"
                      value={phoneName}
                      maxLength={60}
                      disabled={phoneBusy || !phoneListening}
                      onChange={(e) => setPhoneName(e.target.value)}
                      aria-label="Phone name"
                    />
                    <button
                      type="button"
                      className="settings-primary"
                      disabled={phoneBusy || !phoneListening || !phoneName.trim()}
                      onClick={() => void pairDevice()}
                    >
                      Show pairing code
                    </button>
                  </div>
                </Row>

                {qr && (
                  <div className="conn-row conn-qr-row">
                    <div className="phone-qr conn-qr-card">
                      <img src={qr.src} alt="Pairing QR code" width={240} height={240} />
                      <small>
                        Scan this one-time code with the Spacron phone app to pair “{qr.name}”.
                      </small>
                      {serverNote && (
                        <small className="conn-qr-server-note" role="status">
                          {serverNote}
                        </small>
                      )}
                      <button
                        type="button"
                        className="settings-secondary"
                        onClick={() => setQr(null)}
                      >
                        Hide code
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {phoneListening && phoneStatus?.fingerprint && (
              <Row
                title="TLS certificate fingerprint"
                detail="Pinned automatically by your phone when you scan the pairing code."
              >
                <div className="conn-fingerprint">
                  <code>{phoneStatus.fingerprint.slice(0, 23)}…</code>
                  <button
                    type="button"
                    className="settings-secondary"
                    onClick={() => void copyFingerprint()}
                  >
                    {copiedFingerprint ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </Row>
            )}

            {phoneEnabled && phoneStatus && (
              <div className="conn-row conn-tailscale-fold">
                <details open={!localTailscaleIp}>
                  <summary>
                    {localTailscaleIp
                      ? `Tailscale setup steps (ready at ${localTailscaleIp})`
                      : 'Use Spacron away from home with Tailscale'}
                  </summary>
                  <PhoneTailscaleGuide hosts={phoneStatus.hosts} />
                </details>
              </div>
            )}
          </>
        )}
      </Section>

      {/* ── 3. Authorized devices ────────────────────────────────────────── */}
      {electron && (
        <section className="settings-card" data-settings-section="authorized-devices">
          <div className="conn-section-head">
            <button
              type="button"
              className="conn-fold-toggle"
              aria-expanded={devicesOpen}
              onClick={() => setDevicesOpen((v) => !v)}
            >
              <svg
                className={`conn-chevron${devicesOpen ? ' is-open' : ''}`}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
              <h3>Authorized devices</h3>
              <span className="conn-count-pill">
                {totalDevices} {totalDevices === 1 ? 'device' : 'devices'}
              </span>
            </button>

            {totalDevices > 1 && (
              <div className="conn-section-head-action">
                <button
                  type="button"
                  className="settings-secondary danger"
                  disabled={phoneBusy}
                  onClick={() => {
                    if (!confirmRevokeAll) {
                      setConfirmRevokeAll(true);
                      window.setTimeout(() => setConfirmRevokeAll(false), 4000);
                      return;
                    }
                    void revokeAllDevices();
                  }}
                >
                  {confirmRevokeAll ? 'Confirm revoke all' : 'Revoke all'}
                </button>
              </div>
            )}
          </div>

          {devicesOpen && (
            <div className="settings-card-body">
              {totalDevices === 0 ? (
                <div className="conn-row settings-detail-empty" role="status">
                  {phoneStatus
                    ? 'No devices authorized yet. Turn on “Allow phones to connect” above and scan a pairing code.'
                    : phoneError
                      ? 'Could not load authorized devices.'
                      : 'Loading authorized devices…'}
                </div>
              ) : (
                <>
                  {localDevices.map((d) => {
                    const alertsExpanded = expandedAlertsId === d.id;
                    return (
                      <div key={d.id} className="conn-row conn-device-item">
                        <div className="conn-device-head">
                          <div className="conn-device-copy">
                            <span className="conn-device-name">
                              <i className={`phone-device-dot${d.connected ? ' on' : ''}`} />
                              {d.name}
                              {d.connected && <span className="conn-pill is-tailscale">Connected</span>}
                            </span>
                            <small>
                              Last seen {when(d.lastSeen)} ·{' '}
                              {d.pushRegistered ? 'alerts ready' : 'alerts not set up on the phone yet'}
                            </small>
                          </div>
                          <div className="automation-settings-item-actions">
                            <button
                              type="button"
                              className="settings-secondary"
                              aria-expanded={alertsExpanded}
                              onClick={() => setExpandedAlertsId(alertsExpanded ? null : d.id)}
                            >
                              {alertsExpanded ? 'Hide alerts' : 'Alerts'}
                            </button>
                            <button
                              type="button"
                              className="settings-secondary danger"
                              disabled={phoneBusy}
                              onClick={() => void revokeDevice(d.id)}
                            >
                              Revoke
                            </button>
                          </div>
                        </div>

                        {alertsExpanded && (
                          <div className="conn-device-alerts">
                            {ALERT_ROWS.map((a) => (
                              <Row key={a.key} title={a.title} detail={a.detail}>
                                <Toggle
                                  label={`${a.title} alerts for ${d.name}`}
                                  checked={d.alerts[a.key]}
                                  disabled={phoneBusy}
                                  onChange={(v) => void setDeviceAlerts(d.id, { [a.key]: v })}
                                />
                              </Row>
                            ))}
                            <Row title="Quiet hours" detail="No alerts between these times.">
                              <div className="phone-quiet">
                                {d.alerts.quietHours.enabled && (
                                  <>
                                    <input
                                      type="time"
                                      className="settings-input"
                                      value={d.alerts.quietHours.start}
                                      disabled={phoneBusy}
                                      aria-label="Quiet hours start"
                                      onChange={(e) =>
                                        e.target.value &&
                                        void setDeviceAlerts(d.id, {
                                          quietHours: { ...d.alerts.quietHours, start: e.target.value },
                                        })
                                      }
                                    />
                                    <span className="automation-settings-value">to</span>
                                    <input
                                      type="time"
                                      className="settings-input"
                                      value={d.alerts.quietHours.end}
                                      disabled={phoneBusy}
                                      aria-label="Quiet hours end"
                                      onChange={(e) =>
                                        e.target.value &&
                                        void setDeviceAlerts(d.id, {
                                          quietHours: { ...d.alerts.quietHours, end: e.target.value },
                                        })
                                      }
                                    />
                                  </>
                                )}
                                <Toggle
                                  label={`Quiet hours for ${d.name}`}
                                  checked={d.alerts.quietHours.enabled}
                                  disabled={phoneBusy}
                                  onChange={(v) =>
                                    void setDeviceAlerts(d.id, {
                                      quietHours: { ...d.alerts.quietHours, enabled: v },
                                    })
                                  }
                                />
                              </div>
                            </Row>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {serverDevices.map((d) => (
                    <div key={`server-${d.id}`} className="conn-row conn-device-item">
                      <div className="conn-device-head">
                        <div className="conn-device-copy">
                          <span className="conn-device-name">
                            {d.name}
                            <span className="conn-pill">Remote · {active?.name ?? 'Server'}</span>
                          </span>
                          <small>
                            Read-only access through your remote server while this computer is off
                          </small>
                        </div>
                        <div className="automation-settings-item-actions">
                          <button
                            type="button"
                            className="settings-secondary danger"
                            disabled={phoneBusy}
                            onClick={() => void revokeServer(d.id)}
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </section>
      )}

      {folderPickerOpen && active && (
        <RemoteFolderPicker
          remoteName={active.name}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}

      <RemoteSetupWizard
        open={setupOpen}
        onClose={() => {
          setSetupOpen(false);
          vpsTriggerRef.current?.focus();
        }}
      />
    </div>
  );
}
