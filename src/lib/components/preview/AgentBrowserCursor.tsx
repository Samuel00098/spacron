import { useEffect, useRef, useState } from 'react';
import { getElectronBridge } from '$lib/platform/bridge';
import './AgentBrowserCursor.css';

interface AgentPointerEvent {
  tabId: string;
  x: number;
  y: number;
  action: 'move' | 'click' | 'type';
}

function BrowserPointerIcon() {
  return (
    <svg width="17" height="19" viewBox="0 0 22 24" fill="none">
      <path d="M2 2L19 14L11 15L7 22Z" fill="#6d4ce8" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function AgentBrowserCursor({ tabId }: { tabId: string }) {
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [visible, setVisible] = useState(false);
  const [typing, setTyping] = useState(false);
  const rippleId = useRef(0);

  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge) return;

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = bridge.listen('browser:agent-pointer', (raw) => {
      const event = raw as AgentPointerEvent | null;
      if (event?.tabId !== tabId || !Number.isFinite(event.x) || !Number.isFinite(event.y)) return;

      const position = { x: event.x, y: event.y };
      setPointer(position);
      setVisible(true);
      setTyping(event.action === 'type');
      if (event.action === 'click') setRipple({ ...position, id: ++rippleId.current });
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => setVisible(false), 2400);
    });
    const unsubscribeControl = bridge.listen('browser:agent-control', (raw) => {
      const event = raw as { tabId: string; ownerAgent: unknown } | null;
      if (event?.tabId !== tabId || event.ownerAgent) return;
      clearTimeout(idleTimer);
      setVisible(false);
      setRipple(null);
    });

    return () => {
      unsubscribe();
      unsubscribeControl();
      clearTimeout(idleTimer);
    };
  }, [tabId]);

  return (
    <div className="agent-browser-cursor-layer" aria-hidden="true">
      {ripple && (
        <span
          key={ripple.id}
          className="agent-browser-cursor-ripple"
          style={{ left: ripple.x, top: ripple.y }}
          onAnimationEnd={() => setRipple((current) => current?.id === ripple.id ? null : current)}
        />
      )}
      {pointer && (
        <span
          className="agent-browser-cursor"
          data-visible={visible}
          style={{ transform: `translate(${pointer.x - 2}px, ${pointer.y - 2}px)` }}
        >
          <BrowserPointerIcon />
          {typing && <span className="agent-browser-cursor-typing">Typing…</span>}
        </span>
      )}
    </div>
  );
}
