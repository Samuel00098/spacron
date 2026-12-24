import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { loadMachineLinks, machineLinks, setMachineLink, type LinkAccess } from '$lib/services/machine-links';
import type { RemoteConnection } from '$lib/stores/remoteWorkspace';
import './MachineLink.css';

/** Whether agents on this computer may use agents on one saved server. */
export default function MachineLink({ conn }: { conn: RemoteConnection }) {
  const link = useStore(machineLinks)[conn.id];
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    loadMachineLinks().catch((e) => console.error('[machine-links] Failed to load links:', e));
  }, []);

  async function choose(value: string) {
    setBusy(true);
    setNote(null);
    try {
      const text = await setMachineLink(conn, !!link, value === 'off' ? null : (value as LinkAccess));
      if (text) setNote({ text, error: false });
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  }

  const moved = link && link.url !== conn.url;
  return (
    <div className="machine-link">
      <label>
        Agents on this computer can{' '}
        <select value={link?.access ?? 'off'} disabled={busy} onChange={(e) => void choose(e.target.value)}>
          <option value="off">not use this server</option>
          <option value="ask">use it, asking me first</option>
          <option value="read">only look at it</option>
          <option value="full">use it without asking</option>
        </select>
      </label>
      {busy && <span role="status">Saving…</span>}
      {moved && !note && (
        <span className="machine-link-note">The link still uses the old address. Turn it off and on again to move it.</span>
      )}
      {note && (
        <span className={`machine-link-note${note.error ? ' is-error' : ''}`} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </span>
      )}
    </div>
  );
}
