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
    <svg width="27" height="29" viewBox="0 0 22 24" fill="none">
      <path d="M2 2L19 14L11 15L7 22Z" fill="#6d4ce8" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function AgentBrowserCursor({ tabId }: { tabId: string }) {
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [visible, setVisible] = useState(false);
  const [typing, setTyping] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const rippleId = useRef(0);

  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge) return;

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let addressTimer: ReturnType<typeof setTimeout> | undefined;
    let addressInterval: ReturnType<typeof setInterval> | undefined;
    const stopAddress = () => {
      clearInterval(addressInterval);
      clearTimeout(addressTimer);
    };
    const unsubscribe = bridge.listen('browser:agent-pointer', (raw) => {
      const event = raw as AgentPointerEvent | null;
      if (event?.tabId !== tabId || !Number.isFinite(event.x) || !Number.isFinite(event.y)) return;

      stopAddress();
      setAddress(null);
      const position = { x: event.x, y: event.y };
      setPointer(position);
      setVisible(true);
      setTyping(event.action === 'type');
      if (event.action === 'click') setRipple({ ...position, id: ++rippleId.current });
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => setVisible(false), 2400);
    });
    const unsubscribeAddress = bridge.listen('browser:agent-address', (raw) => {
      const event = raw as { tabId: string; text: string; duration: number } | null;
      if (event?.tabId !== tabId || typeof event.text !== 'string' || !(event.duration > 0)) return;
      stopAddress();
      const characters = Array.from(event.text);
      const start = performance.now();
      setAddress('');
      addressInterval = setInterval(() => {
        const progress = Math.min(1, (performance.now() - start) / event.duration);
        setAddress(characters.slice(0, Math.floor(characters.length * progress)).join(''));
        if (progress === 1) clearInterval(addressInterval);
      }, 25);
      addressTimer = setTimeout(() => {
        stopAddress();
        setAddress(null);
      }, event.duration + 420);
    });
    const unsubscribeControl = bridge.listen('browser:agent-control', (raw) => {
      const event = raw as { tabId: string; ownerAgent: unknown } | null;
      if (event?.tabId !== tabId || event.ownerAgent) return;
      stopAddress();
      clearTimeout(idleTimer);
      setAddress(null);
      setVisible(false);
      setRipple(null);
    });

    return () => {
      unsubscribe();
      unsubscribeAddress();
      unsubscribeControl();
      stopAddress();
      clearTimeout(idleTimer);
    };
  }, [tabId]);

  return (
    <div className="agent-browser-cursor-layer" aria-hidden="true">
      {address !== null && (
        <div className="agent-browser-address-layer">
          <div className="agent-browser-address">
            {address}<span className="agent-browser-address-caret" />
          </div>
          <span className="agent-browser-address-pointer"><BrowserPointerIcon /></span>
        </div>
      )}
      {ripple && (
        <span
          key={ripple.id}
          className="agent-browser-cursor-ripple"
          style={{ left: ripple.x, top: ripple.y }}
          onAnimationEnd={() => setRipple((current) => current?.id === ripple.id ? null : current)}
        />
      )}
      {pointer && address === null && (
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
