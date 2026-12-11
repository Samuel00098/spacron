import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { isElectronRuntime } from '$lib/platform/bridge';
import { useModalFocus } from '$lib/react/useModalFocus';
import '../shared/ConfirmDialog.css';
import './BrowserWindowView.css';

function BrowserWindowDialog({ url, onClose }: { url?: string; onClose: () => void }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const mounted = useRef(false);
  const [sharing, setSharing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const browserUrl = url && /^https?:\/\//i.test(url) ? url : 'https://www.youtube.com/';
  useModalFocus(backdrop, onClose);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stream.current?.getTracks().forEach(track => track.stop());
      stream.current = null;
    };
  }, []);

  async function shareWindow() {
    setError('');
    setChoosing(true);
    try {
      const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!mounted.current || !video.current) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
      video.current.srcObject = media;
      media.getVideoTracks()[0]?.addEventListener('ended', () => {
        stream.current = null;
        if (mounted.current) setSharing(false);
      }, { once: true });
      setSharing(true);
    } catch (err) {
      if (mounted.current && (!(err instanceof DOMException) || err.name !== 'NotAllowedError')) {
        setError('Could not share the window. Check that the browser window is open and screen capture is allowed.');
      }
    } finally {
      if (mounted.current) setChoosing(false);
    }
  }

  async function openBrowser() {
    try {
      await invoke('preview_open_in_browser', { url: browserUrl });
    } catch {
      if (mounted.current) setError('Could not open the system browser.');
    }
  }

  return createPortal(
    <div className="confirm-backdrop browser-window-backdrop" ref={backdrop}>
      <section className="confirm-modal browser-window-dialog" role="dialog" aria-modal="true" aria-label="Browser window">
        <div className="confirm-body">
          <h2 className="confirm-title">Browser window</h2>
          <p className="confirm-text">
            {sharing
              ? 'Use the original browser window to navigate and control playback. Audio plays there.'
              : 'Sign in in your system browser first, then choose its window to view here.'}
          </p>
          {error && <p role="alert">{error}</p>}
        </div>
        <video ref={video} className="browser-window-video" hidden={!sharing} autoPlay playsInline muted />
        <div className="confirm-actions">
          {!sharing && (
            <>
              <button type="button" className="settings-secondary" onClick={openBrowser}>Open in system browser</button>
              <button type="button" className="settings-secondary" onClick={shareWindow} disabled={choosing}>Choose window</button>
            </>
          )}
          <button type="button" className="settings-secondary" onClick={onClose}>
            {sharing ? 'Stop viewing' : 'Close'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

export default function BrowserWindowView({ url, className }: { url?: string; className: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!isElectronRuntime()) return null;
  return (
    <>
      <button type="button" className={className} title="View a signed-in browser window" aria-label="View a signed-in browser window" onClick={() => setOpen(true)}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M8 21h8m-4-4v4" />
        </svg>
      </button>
      {open && <BrowserWindowDialog url={url} onClose={close} />}
    </>
  );
}
