import { useStore } from '$lib/react/useStore';
import { openSettings } from '$lib/stores/layout';
import {
  activeConnection,
  connectionStatus,
  type ConnectionStatus,
} from '$lib/stores/remoteWorkspace';
import './RemoteStatus.css';

/**
 * Passive title-bar indicator for remote workspaces.
 *
 * Connection management lives in Settings -> Connections -> Environments &
 * access (`ConnectionsSettings.tsx`), so the title bar stays uncluttered in
 * Local mode. When connected (or connecting / reconnecting / in error) to a
 * remote machine, this renders a compact pill that opens that Settings tab.
 */

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  disconnected: 'Local',
  connecting: 'Connecting…',
  connected: '',
  reconnecting: 'Reconnecting…',
  error: 'Error',
};

export default function RemoteStatus() {
  const active = useStore(activeConnection);
  const status = useStore(connectionStatus);

  // Stay completely hidden in Local mode — environments are managed in Settings.
  if (!active && status === 'disconnected') return null;

  const chipLabel = active
    ? status === 'reconnecting'
      ? `${active.name} · reconnecting`
      : status === 'connecting'
        ? `${active.name} · connecting`
        : active.name
    : STATUS_LABEL[status] || 'Remote';

  return (
    <div className="remote-status">
      <button
        type="button"
        className={`rs-chip rs-chip-remote${status === 'connected' ? ' rs-chip-connected' : ''}`}
        onClick={() => openSettings('environments')}
        title="Manage environments & access in Settings"
        aria-label={`Remote environment: ${chipLabel}. Open Environments & access settings.`}
      >
        <span className="rs-chip-mode" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="2" y="4" width="20" height="7" rx="2" />
            <rect x="2" y="13" width="20" height="7" rx="2" />
            <line x1="6" y1="7.5" x2="6.01" y2="7.5" />
            <line x1="6" y1="16.5" x2="6.01" y2="16.5" />
          </svg>
        </span>
        <span className="rs-chip-label">{chipLabel}</span>
        <span className={`rs-dot rs-${status}`} />
      </button>
    </div>
  );
}
