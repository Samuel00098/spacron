import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';

import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import {
  usageState,
  toggleUsageDetails,
  startUsagePolling,
  providerHeadlines,
  hasNumbers,
  severityOf,
  usageFocus,
  closeUsagePanel,
  percentLeft,
  type ProviderUsage,
  type UsageWindow,
} from '$lib/stores/usage';
import { openSettings } from '$lib/stores/layout';
import './UsageCounter.css';

/** One ring with its gap, and what the footer's own buttons and padding take. */
const RING_WIDTH = 34;
const FOOTER_RESERVED = 92;

/** Claude and Codex call their five-hour window "Session"; say which one it is. */
const limitName = (window: UsageWindow) =>
  window.label === 'Session' && window.windowMinutes === 300 ? '5-hour' : window.label;

/**
 * The one or two limits a ring draws: the shortest window on the right half and
 * the tightest longer one on the left. An agent with a single length gets a
 * full ring. Hovering lists every limit, so nothing is lost here.
 */
export function ringWindows(windows: UsageWindow[]): UsageWindow[] {
  const sorted = [...windows].sort((a, b) =>
    (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity) || b.usedPercent - a.usedPercent);
  const short = sorted[0];
  if (!short) return [];
  const longer = sorted
    .filter((window) => window.windowMinutes !== short.windowMinutes)
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
  return longer ? [short, longer] : [short];
}

// Both halves start at the top, leaving a small gap where they meet.
const RIGHT_HALF = 'M20.6 3.2A15 15 0 0 1 20.6 32.8';
const LEFT_HALF = 'M15.4 3.2A15 15 0 0 0 15.4 32.8';
const FULL_RING = 'M18 3A15 15 0 0 1 18 33A15 15 0 0 1 18 3';

/** Why a ring is empty, in a few words; its panel has the full reason and fix. */
function idleReason({ status, note }: ProviderUsage): string {
  if ((status === 'unsupported' || status === 'ok') && note) return note;
  if (status === 'notConnected') return 'Not connected. Click to connect';
  if (status === 'signedOut') return 'Not signed in';
  if (status === 'expired') return 'Session expired';
  return 'Usage could not be read';
}

function UsageRing({ provider, windows, onPick }: { provider: ProviderUsage; windows: UsageWindow[]; onPick?: () => void }) {
  const focus = useStore(usageFocus);
  const [tip, setTip] = useState<{ left: number; bottom: number } | null>(null);
  const drawn = ringWindows(windows);
  const open = focus === provider.provider;
  const byLength = [...windows].sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));

  const show = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setTip({ left: Math.max(8, rect.left - 6), bottom: window.innerHeight - rect.top + 8 });
  };

  return (
    <>
      <button
        type="button"
        className="usage-ring"
        data-open={open ? 'true' : undefined}
        data-usage-ring={provider.provider}
        data-idle={drawn.length === 0 ? 'true' : undefined}
        aria-label={`${provider.name} usage: ${byLength.map((w) => `${limitName(w)} limit ${percentLeft(w)}% left`).join(', ') || idleReason(provider)}`}
        aria-expanded={open}
        onClick={() => { setTip(null); onPick?.(); toggleUsageDetails(provider.provider); }}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={() => setTip(null)}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget); }}
        onBlur={() => setTip(null)}
      >
        <svg className="usage-ring-arcs" viewBox="0 0 36 36" fill="none" aria-hidden="true">
          {drawn.length === 0 && <path className="usage-ring-track" d={FULL_RING} />}
          {drawn.map((window, index) => {
            const path = drawn.length === 1 ? FULL_RING : index === 0 ? RIGHT_HALF : LEFT_HALF;
            const amount = percentLeft(window);
            return (
              <g key={window.label} data-severity={severityOf(window.usedPercent)}>
                <path className="usage-ring-track" d={path} />
                {amount > 0 && <path className="usage-ring-fill" d={path} pathLength={100} strokeDasharray={`${amount} 200`} />}
              </g>
            );
          })}
        </svg>
        <span className="usage-ring-mark" aria-hidden="true">
          <AgentBrandMark command={provider.command} name={provider.name} />
        </span>
      </button>
      {tip && !open && createPortal(
        <div className="usage-tip" role="tooltip" style={tip}>
          <strong>{provider.name}</strong>
          {byLength.map((window) => (
            <span key={window.label} data-severity={severityOf(window.usedPercent)}>
              {limitName(window)} limit · {percentLeft(window)}% left
            </span>
          ))}
          {byLength.length === 0 && <span>{idleReason(provider)}</span>}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The agent usage readout in the left-sidebar footer: one ring per signed-in
 * agent, its brand mark inside, most-constrained first.
 *
 * The rings fill by what is left and drain as it is spent. Hovering names each
 * limit and its percentage; clicking opens that agent's own panel above it.
 * Installed agents with no reading yet (not connected, signed out, failed) come
 * last with an empty ring, so the reason and its fix stay one click away. "+N" holds the rings that do not fit.
 *
 * Its own component because it subscribes to a store that updates on a timer,
 * and folding that into a parent would re-render that parent every poll.
 */
export default function UsageCounter() {
  const { providers, loading } = useStore(usageState);
  const focus = useStore(usageFocus);
  const [tray, setTray] = useState<{ left: number; bottom: number } | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [slots, setSlots] = useState(4);

  // One owner for the schedule. Idempotent, so mounting twice is harmless.
  // Not gated on a workspace: usage belongs to the signed-in agent accounts,
  // not to a project, and it is worth seeing before one is open.
  useEffect(() => {
    startUsagePolling();
  }, []);

  const rings = useMemo(() => [
    ...providerHeadlines(providers),
    ...providers
      .filter((provider) => !hasNumbers(provider) && (provider.status !== 'unsupported' || !!provider.note))
      .map((provider) => ({ provider, windows: [] as UsageWindow[] })),
  ], [providers]);

  // The rail is resizable: show as many whole rings as the footer holds.
  useEffect(() => {
    const footer = dockRef.current?.parentElement;
    if (!footer) return;
    const update = () => {
      const width = footer.getBoundingClientRect().width;
      if (width > 0) setSlots(Math.max(1, Math.floor((width - FOOTER_RESERVED) / RING_WIDTH)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);

  // The "+N" button needs a slot of its own.
  const shown = rings.length > slots ? rings.slice(0, Math.max(1, slots - 1)) : rings;
  const hidden = rings.slice(shown.length);

  useEffect(() => {
    if (!tray) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event.type === 'pointerdown' && event.target instanceof Element && event.target.closest('.usage-tray, .usage-dock-all')) return;
      setTray(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('resize', close);
    };
  }, [tray]);

  function openTray(button: HTMLElement) {
    closeUsagePanel();
    const rect = button.getBoundingClientRect();
    setTray(tray ? null : { left: Math.max(8, rect.left - 6), bottom: window.innerHeight - rect.top + 8 });
  }

  return (
    <div
      ref={dockRef}
      className="usage-dock usage-dock-sidebar"
      role="group"
      aria-label="Agent usage"
      data-usage-toggle
      data-loading={loading ? 'true' : undefined}
    >
      {shown.map(({ provider, windows }) => (
        <UsageRing key={provider.provider} provider={provider} windows={windows} />
      ))}
      {hidden.length > 0 && (
        <button
          type="button"
          className="usage-dock-all"
          data-open={hidden.some(({ provider }) => provider.provider === focus) ? 'true' : undefined}
          aria-label={`${hidden.length} more agents`}
          aria-expanded={tray !== null}
          onClick={(event) => openTray(event.currentTarget)}
        >
          +{hidden.length}
        </button>
      )}
      {rings.length === 0 && (
        <button type="button" className="usage-dock-all" onClick={() => openSettings('stats')}>Usage</button>
      )}
      {tray && hidden.length > 0 && createPortal(
        <div className="usage-tray" role="group" aria-label="More agents" data-usage-toggle style={tray}>
          {hidden.map(({ provider, windows }) => (
            <UsageRing key={provider.provider} provider={provider} windows={windows} onPick={() => setTray(null)} />
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
