import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useStore } from '$lib/react/useStore';
import { CARD, cardAt, cardEdge, layoutMap, linkPath, type Point } from '$lib/services/link-map';
import { machineLinks, serverLinks, type LinkAccess } from '$lib/services/machine-links';
import { loadLocalMachineInfo, localComputerLabel, localMachine, machineStatuses } from '$lib/services/remote-machines';
import { activeConnection, remoteConnections } from '$lib/stores/remoteWorkspace';
import { distinctServers, LinkFromHere, LinkFromServer, machineIdOf } from './MachineLink';
import './LinkMap.css';

const HERE = 'here';
const ACCESS: Record<LinkAccess, string> = { ask: 'asks first', read: 'can only look', full: 'does not ask' };

interface Pair {
  from: string;
  to: string;
}

/**
 * The saved machines as a picture: dashed lines are this computer's own
 * connections, arrows are links between agents. Dragging one machine to another
 * opens the same control as the list below it, which is what keyboards and
 * screen readers use and which loads the links shown here.
 */
export default function LinkMap() {
  const connections = useStore(remoteConnections);
  const statuses = useStore(machineStatuses);
  const localInfo = useStore(localMachine);
  const own = useStore(machineLinks);
  const between = useStore(serverLinks);
  const active = useStore(activeConnection);
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(600);
  const [picked, setPicked] = useState<Pair | null>(null);
  const [drag, setDrag] = useState<{ from: number; at: Point; moved: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadLocalMachineInfo();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!open || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const servers = useMemo(() => distinctServers(connections, statuses), [connections, statuses]);
  const layout = useMemo(() => layoutMap(servers.length + 1, width), [servers.length, width]);

  if (!open) {
    return (
      <button type="button" className="settings-secondary link-map-toggle" aria-expanded={false} onClick={() => setOpen(true)}>
        Show map
      </button>
    );
  }

  const ids = [HERE, ...servers.map((s) => s.id)];
  const hereLabel = localComputerLabel(localInfo);
  const nameOf = (id: string) => (id === HERE ? hereLabel : servers.find((s) => s.id === id)?.name ?? 'Server');
  const links = servers.flatMap((target) => {
    const arrows = (between[target.id] ?? []).flatMap((link) => {
      const source = servers.find((s) => machineIdOf(s, statuses) === link.sourceId);
      return source ? [{ from: source.id, to: target.id, access: link.access }] : [];
    });
    // Saved twice, a server may be linked through its other address.
    const machine = machineIdOf(target, statuses);
    const mine = own[target.id] ?? connections
      .filter((c) => machine && machineIdOf(c, statuses) === machine)
      .map((c) => own[c.id])
      .find(Boolean);
    return mine ? [{ from: HERE, to: target.id, access: mine.access }, ...arrows] : arrows;
  });

  const at = (e: PointerEvent): Point => {
    const rect = box.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0) + (box.current?.scrollLeft ?? 0), y: e.clientY - (rect?.top ?? 0) };
  };
  const over = drag?.moved ? cardAt(layout.points, drag.at) : -1;

  function drop() {
    if (drag && over >= 0 && over !== drag.from) setPicked({ from: ids[drag.from], to: ids[over] });
    setDrag(null);
  }

  const pickedLink = picked && ids.includes(picked.from) && ids.includes(picked.to) ? picked : null;
  return (
    <div className="link-map">
      <div className="link-map-head">
        <span>
          {servers.length === 0
            ? 'Add a remote server to get started linking machines.'
            : 'Drag one machine to another to let its agents use that machine. Click an arrow to change it.'}
        </span>
        <button type="button" className="settings-secondary" aria-expanded onClick={() => { setOpen(false); setPicked(null); }}>
          Hide map
        </button>
      </div>
      <div
        ref={box}
        className="link-map-box"
        aria-hidden="true"
        onPointerMove={(e) => {
          if (!drag) return;
          const next = at(e);
          const start = layout.points[drag.from];
          setDrag({ ...drag, at: next, moved: drag.moved || Math.hypot(next.x - start.x, next.y - start.y) > CARD.height / 2 });
        }}
        onPointerUp={drop}
        onPointerCancel={() => setDrag(null)}
      >
        <svg width={layout.width} height={layout.height}>
          <defs>
            <marker id="link-map-arrow" viewBox="0 0 8 8" refX="6" refY="4" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto">
              <path d="M 0 0 L 8 4 L 0 8 z" />
            </marker>
          </defs>
          {servers.map((s, i) => {
            const from = cardEdge(layout.points[0], layout.points[i + 1], 0);
            const to = cardEdge(layout.points[i + 1], layout.points[0], 0);
            return <line key={s.id} className={`link-map-route${active?.id === s.id ? ' is-active' : ''}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
          })}
          {links.map((l) => {
            const d = linkPath(layout.points[ids.indexOf(l.from)], layout.points[ids.indexOf(l.to)]);
            const on = pickedLink?.from === l.from && pickedLink.to === l.to;
            return (
              <g key={`${l.from} ${l.to}`} data-link={`${l.from} ${l.to}`} className={`link-map-link${on ? ' is-picked' : ''}`} onClick={() => setPicked(l)}>
                <title>{`Agents on ${nameOf(l.from)} can use ${nameOf(l.to)}: ${ACCESS[l.access]}`}</title>
                <path className="link-map-hit" d={d} />
                <path className="link-map-line" d={d} markerEnd="url(#link-map-arrow)" />
              </g>
            );
          })}
          {drag?.moved && (
            <line className="link-map-drag" x1={layout.points[drag.from].x} y1={layout.points[drag.from].y} x2={drag.at.x} y2={drag.at.y} />
          )}
        </svg>
        {ids.map((id, i) => {
          const state = id === HERE ? 'online' : statuses[id]?.state ?? 'checking';
          return (
            <div
              key={id}
              data-machine={id}
              className={`link-map-card is-${state}${drag && over === i && i !== drag.from ? ' is-over' : ''}`}
              style={{ left: layout.points[i].x - CARD.width / 2, top: layout.points[i].y - CARD.height / 2, width: CARD.width, height: CARD.height }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                box.current?.setPointerCapture?.(e.pointerId);
                setDrag({ from: i, at: at(e), moved: false });
              }}
            >
              <strong>{nameOf(id)}</strong>
              <small>{id === HERE ? 'Local' : state === 'online' ? 'Online' : state === 'checking' ? 'Checking…' : state === 'unauthorized' ? 'Token not accepted' : 'Offline'}</small>
            </div>
          );
        })}
      </div>
      {pickedLink && <div key={`${pickedLink.from} ${pickedLink.to}`}>{pairControl(pickedLink)}</div>}
    </div>
  );

  function pairControl({ from, to }: Pair) {
    const source = servers.find((s) => s.id === from);
    const target = servers.find((s) => s.id === to);
    if (!target) return <p className="link-map-note" role="status">Other machines cannot use this computer. Links go from it to a server, or between servers.</p>;
    if (!source) return <LinkFromHere conn={target} target={target.name} />;
    const ready = machineIdOf(source, statuses) && machineIdOf(target, statuses) && between[target.id];
    if (!ready) return <p className="link-map-note" role="status">{source.name} and {target.name} must both be online and up to date to be linked.</p>;
    return <LinkFromServer source={source} conn={target} target={target.name} />;
  }
}
