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

export interface LinkMapProps {
  /** When set, the parent controls whether the map is open (e.g. from a section header toggle). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional quick action shown on the empty-state ghost server card. */
  onAddRemote?: () => void;
  /** Local Tailscale IPv4 address if detected, shown subtly on the local node. */
  localTailscaleIp?: string | null;
}

function DesktopIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}

function ServerIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="4" width="20" height="7" rx="2" />
      <rect x="2" y="13" width="20" height="7" rx="2" />
      <line x1="6" y1="7.5" x2="6.01" y2="7.5" />
      <line x1="6" y1="16.5" x2="6.01" y2="16.5" />
    </svg>
  );
}

/**
 * The saved machines as a picture: dashed lines are this computer's own
 * connections, arrows are links between agents. Dragging one machine to another
 * opens the same control as the list below it, which is what keyboards and
 * screen readers use and which loads the links shown here.
 */
export default function LinkMap({ open: controlledOpen, onOpenChange, onAddRemote, localTailscaleIp }: LinkMapProps = {}) {
  const connections = useStore(remoteConnections);
  const statuses = useStore(machineStatuses);
  const localInfo = useStore(localMachine);
  const own = useStore(machineLinks);
  const between = useStore(serverLinks);
  const active = useStore(activeConnection);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
    if (!next) setPicked(null);
  };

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
    if (isControlled) return null;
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
  const localSub = localTailscaleIp ? `Local · ${localTailscaleIp}` : 'Local';

  return (
    <div className={`link-map${isControlled ? ' is-embedded' : ''}`}>
      <div className="link-map-head">
        <div className="link-map-head-copy">
          <div className="link-map-title-row">
            <span className="link-map-title">Machine map</span>
            {servers.length > 0 && (
              <div className="link-map-legend" aria-hidden="true">
                <span className="link-map-legend-item">
                  <i className="link-map-swatch is-route" />
                  Connection
                </span>
                <span className="link-map-legend-item">
                  <i className="link-map-swatch is-link" />
                  Agent link
                </span>
              </div>
            )}
          </div>
          <span className="link-map-hint">
            {servers.length === 0
              ? 'Add a remote server to get started linking machines.'
              : 'Drag one machine to another to let its agents use that machine. Click an arrow to change it.'}
          </span>
        </div>
        {!isControlled && (
          <button type="button" className="settings-secondary link-map-hide-btn" aria-expanded onClick={() => setOpen(false)}>
            Hide map
          </button>
        )}
      </div>

      {servers.length === 0 ? (
        <div className="link-map-box link-map-empty-stage">
          <div className="link-map-empty-row">
            <div data-machine={HERE} className="link-map-card is-online is-local is-static" style={{ width: 224, height: CARD.height }}>
              <div className="link-map-card-icon is-local">
                <DesktopIcon />
              </div>
              <div className="link-map-card-copy">
                <div className="link-map-card-name">
                  <span className="link-map-dot is-online" />
                  <strong title={hereLabel}>{hereLabel}</strong>
                </div>
                <small>{localSub}</small>
              </div>
            </div>

            <div className="link-map-empty-bridge" aria-hidden="true">
              <svg width="86" height="28" viewBox="0 0 86 28" fill="none">
                <path className="link-map-empty-line" d="M 4 14 H 74" />
                <path className="link-map-empty-arrow" d="M 70 9 L 80 14 L 70 19" />
              </svg>
            </div>

            {onAddRemote ? (
              <button type="button" className="link-map-ghost" onClick={onAddRemote}>
                <span className="link-map-ghost-plus" aria-hidden="true">+</span>
                <span className="link-map-ghost-copy">
                  <strong>Add remote server</strong>
                  <small>Connect over Tailscale or VPS</small>
                </span>
              </button>
            ) : (
              <div className="link-map-ghost is-inert" aria-hidden="true">
                <span className="link-map-ghost-plus">+</span>
                <span className="link-map-ghost-copy">
                  <strong>Remote server</strong>
                  <small>Appears here once saved</small>
                </span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          ref={box}
          className={`link-map-box${drag?.moved ? ' is-dragging' : ''}`}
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
              <marker id="link-map-arrow" viewBox="0 0 10 10" refX="7.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto">
                <path d="M 1 1.5 L 9 5 L 1 8.5 z" />
              </marker>
              <marker id="link-map-arrow-drag" viewBox="0 0 10 10" refX="7.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto">
                <path d="M 1 1.5 L 9 5 L 1 8.5 z" />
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
                <g key={`${l.from} ${l.to}`} data-link={`${l.from} ${l.to}`} className={`link-map-link is-${l.access}${on ? ' is-picked' : ''}`} onClick={() => setPicked(l)}>
                  <title>{`Agents on ${nameOf(l.from)} can use ${nameOf(l.to)}: ${ACCESS[l.access]}`}</title>
                  <path className="link-map-hit" d={d} />
                  <path className="link-map-line" d={d} markerEnd="url(#link-map-arrow)" />
                </g>
              );
            })}
            {drag?.moved && (
              <line className="link-map-drag" x1={layout.points[drag.from].x} y1={layout.points[drag.from].y} x2={drag.at.x} y2={drag.at.y} markerEnd="url(#link-map-arrow-drag)" />
            )}
          </svg>
          {ids.map((id, i) => {
            const isLocal = id === HERE;
            const isActiveEnv = isLocal ? !active : active?.id === id;
            const state = isLocal ? 'online' : statuses[id]?.state ?? 'checking';
            const statusText = isLocal
              ? localSub
              : state === 'online'
                ? 'Online'
                : state === 'checking'
                  ? 'Checking…'
                  : state === 'unauthorized'
                    ? 'Token not accepted'
                    : 'Offline';
            return (
              <div
                key={id}
                data-machine={id}
                className={`link-map-card is-${state}${isLocal ? ' is-local' : ''}${isActiveEnv ? ' is-active-env' : ''}${drag?.moved && drag.from === i ? ' is-source' : ''}${drag && over === i && i !== drag.from ? ' is-over' : ''}`}
                style={{ left: layout.points[i].x - CARD.width / 2, top: layout.points[i].y - CARD.height / 2, width: CARD.width, height: CARD.height }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  box.current?.setPointerCapture?.(e.pointerId);
                  setDrag({ from: i, at: at(e), moved: false });
                }}
              >
                <div className={`link-map-card-icon${isActiveEnv ? ' is-local' : ''}`}>
                  {isLocal ? <DesktopIcon /> : <ServerIcon />}
                </div>
                <div className="link-map-card-copy">
                  <div className="link-map-card-name">
                    <span className={`link-map-dot is-${state}`} />
                    <strong title={nameOf(id)}>{nameOf(id)}</strong>
                  </div>
                  <small>{statusText}</small>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pickedLink && (
        <div key={`${pickedLink.from} ${pickedLink.to}`} className="link-map-inspector">
          <div className="link-map-inspector-head">
            <span className="link-map-inspector-pair">
              <strong>{nameOf(pickedLink.from)}</strong>
              <span className="link-map-inspector-arrow" aria-hidden="true">→</span>
              <strong>{nameOf(pickedLink.to)}</strong>
            </span>
            <button
              type="button"
              className="link-map-inspector-close"
              aria-label="Close link editor"
              onClick={() => setPicked(null)}
            >
              ×
            </button>
          </div>
          {pairControl(pickedLink)}
        </div>
      )}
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
