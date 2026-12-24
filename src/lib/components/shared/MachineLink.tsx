import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import {
  endServerLink,
  loadMachineLinks,
  loadServerLinks,
  machineLinks,
  serverLinks,
  setMachineLink,
  setServerLink,
  type LinkAccess,
} from '$lib/services/machine-links';
import { machineStatuses, type MachineStatus } from '$lib/services/remote-machines';
import { remoteConnections, type RemoteConnection } from '$lib/stores/remoteWorkspace';
import './MachineLink.css';

type Note = { text: string; error: boolean } | null;

/** Runs a change and keeps what to tell the user about it. */
function useChange() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  async function run(change: () => Promise<string | null | void>) {
    setBusy(true);
    setNote(null);
    try {
      const text = await change();
      if (text) setNote({ text, error: false });
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  }
  return { busy, note, run };
}

function NoteLine({ note }: { note: Note }) {
  if (!note) return null;
  return (
    <span className={`machine-link-note${note.error ? ' is-error' : ''}`} role={note.error ? 'alert' : 'status'}>
      {note.text}
    </span>
  );
}

function AccessRow({ who, target, access, hint, change }: {
  who: string;
  target: string;
  access: LinkAccess | undefined;
  hint?: string | null;
  change: (access: LinkAccess | null) => Promise<string | null>;
}) {
  const { busy, note, run } = useChange();
  return (
    <div className="machine-link">
      <label>
        Agents on {who} can{' '}
        <select
          value={access ?? 'off'}
          disabled={busy}
          onChange={(e) => {
            const value = e.target.value;
            void run(() => change(value === 'off' ? null : (value as LinkAccess)));
          }}
        >
          <option value="off">not use {target}</option>
          <option value="ask">use it, asking me first</option>
          <option value="read">only look at it</option>
          <option value="full">use it without asking</option>
        </select>
      </label>
      {busy && <span role="status">Saving…</span>}
      {hint && !note && <span className="machine-link-note">{hint}</span>}
      <NoteLine note={note} />
    </div>
  );
}

/** Whether agents on this computer may use agents on one saved server. */
export function LinkFromHere({ conn, target = 'this server' }: { conn: RemoteConnection; target?: string }) {
  const link = useStore(machineLinks)[conn.id];
  const moved = link && link.url !== conn.url;
  return (
    <AccessRow
      who="this computer"
      target={target}
      access={link?.access}
      hint={moved ? 'The link still uses the old address. Turn it off and on again to move it.' : null}
      change={(access) => setMachineLink(conn, !!link, access)}
    />
  );
}

/** Whether agents on one saved server may use agents on another. */
export function LinkFromServer({ source, conn, target = 'this server' }: { source: RemoteConnection; conn: RemoteConnection; target?: string }) {
  const statuses = useStore(machineStatuses);
  const links = useStore(serverLinks)[conn.id];
  const sourceId = machineIdOf(source, statuses);
  const targetId = machineIdOf(conn, statuses);
  if (!sourceId || !targetId || !links) return null;
  const link = links.find((l) => l.sourceId === sourceId);
  return (
    <AccessRow
      who={source.name}
      target={target}
      access={link?.access}
      hint={link?.access === 'ask' ? 'You are asked in Spacron on this computer, so keep it open.' : null}
      change={(access) => setServerLink(source, conn, link, access, targetId)}
    />
  );
}

/** The machine a saved connection last led to, unless its address changed since. */
export function machineIdOf(conn: RemoteConnection, statuses: Record<string, MachineStatus>): string | null {
  const status = statuses[conn.id];
  return status?.url === conn.url ? status.machine?.id ?? null : null;
}

/** Saved servers without second addresses for the same machine. */
export function distinctServers(connections: RemoteConnection[], statuses: Record<string, MachineStatus>): RemoteConnection[] {
  const seen = new Set<string>();
  return connections.filter((conn) => {
    const id = machineIdOf(conn, statuses);
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Everything that may use one saved server: this computer, other saved servers, other machines. */
export default function MachineLink({ conn }: { conn: RemoteConnection }) {
  const statuses = useStore(machineStatuses);
  const connections = useStore(remoteConnections);
  const links = useStore(serverLinks)[conn.id];
  const removal = useChange();
  const { id, url } = conn;
  const online = statuses[id]?.state === 'online';

  useEffect(() => {
    void (async () => {
      try {
        await loadMachineLinks();
      } catch (e) {
        console.error('[machine-links] Failed to load links:', e);
      }
      // A server too old for links has none to show.
      if (online) await loadServerLinks({ id, url }).catch(() => {});
    })();
  }, [id, url, online]);

  const own = machineIdOf(conn, statuses);
  const others = distinctServers(connections, statuses).filter((c) => {
    const machine = machineIdOf(c, statuses);
    return c.id !== id && machine && machine !== own;
  });
  const saved = new Set(others.map((c) => machineIdOf(c, statuses)));
  const strangers = (links ?? []).filter((l) => !saved.has(l.sourceId));

  return (
    <>
      <LinkFromHere conn={conn} />
      {online && others.map((source) => <LinkFromServer key={source.id} source={source} conn={conn} />)}
      {online && strangers.map((link) => (
        <div className="machine-link" key={link.id}>
          <span>{link.sourceName} is also linked to this server.</span>
          <button type="button" disabled={removal.busy} onClick={() => void removal.run(() => endServerLink(conn, link))}>
            Remove<span className="machine-link-sr"> the link from {link.sourceName}</span>
          </button>
        </div>
      ))}
      <NoteLine note={removal.note} />
    </>
  );
}
