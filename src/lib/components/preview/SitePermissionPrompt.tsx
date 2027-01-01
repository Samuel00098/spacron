import { useEffect, useRef } from 'react';
import {
  getElectronBridge,
  type SitePermission,
  type SitePermissionAnswer,
  type SitePermissionRequest,
} from '$lib/platform/bridge';
import './SitePermissionPrompt.css';

const LABELS: Record<SitePermission, string> = {
  notifications: 'Show notifications',
  microphone: 'Use your microphone',
  camera: 'Use your camera',
  location: 'Know your location',
  clipboard: 'See text and images you copy',
};

/** A page chooses when this appears, so a click already on its way must not count as a yes. */
const SETTLE_MS = 500;

export function SitePermissionPrompt({ request }: { request: SitePermissionRequest }) {
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = performance.now();
  }, []);
  const answer = (value: SitePermissionAnswer) => {
    if (value === 'allow' && performance.now() - shownAt.current < SETTLE_MS) return;
    void getElectronBridge()?.browser.answerPermission?.(request.id, value);
  };
  const title = `${request.origin.replace(/^https:\/\//, '')} wants to`;

  return (
    <div className="site-permission-prompt" role="dialog" aria-label={title}>
      <div className="site-permission-title">{title}</div>
      <ul>
        {request.kinds.map((kind) => <li key={kind}>{LABELS[kind]}</li>)}
      </ul>
      <div className="site-permission-actions">
        <button type="button" onClick={() => answer('block')}>Block</button>
        <button type="button" className="primary" onClick={() => answer('allow')}>Allow</button>
      </div>
      <button type="button" className="site-permission-close" aria-label="Not now" title="Not now" onClick={() => answer('dismiss')}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
