/**
 * Preview the usage card before downloading or copying it as a PNG.
 *
 * The preview is not decoration. This card is the one thing in the app a user
 * might post publicly, and it carries their project names and spend, so it has
 * to be *seen* before it lands on the clipboard. A button that silently copied
 * an image would be asking them to paste something they had never looked at.
 *
 * Card composition and drawing live in `services/share-usage-card.ts`.
 */

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import { copyPngToClipboard } from '$lib/utils/clipboard';
import {
  CARD_WIDTH,
  shareCardDataUrl,
  shareCardPngBytes,
  type ShareCardData,
} from '$lib/services/share-usage-card';
import './ShareUsageButton.css';

const ICON_SHARE =
  'M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M16 6l-4-4-4 4 M12 2v14';

type CopyState = 'idle' | 'copied';

export default function ShareUsageButton({ data }: { data: ShareCardData }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{ url: string; data: ShareCardData } | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  function togglePreview() {
    if (open) {
      setOpen(false);
      return;
    }
    setPreview(null);
    setCopyState('idle');
    setError(null);
    try {
      setPreview({ url: shareCardDataUrl(data), data });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setOpen(true);
  }

  // Escape and outside-pointerdown, the same contract as UsagePanel. The
  // toggle carries `data-share-toggle` so the outside handler can skip it —
  // without that the two handlers cancel into a no-op and the popover never
  // opens.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-share-toggle]')) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  useEffect(() => {
    if (copyState === 'idle') return;
    const timer = setTimeout(() => setCopyState('idle'), 2200);
    return () => clearTimeout(timer);
  }, [copyState]);

  async function copy() {
    if (!preview) return;
    try {
      await copyPngToClipboard(await shareCardPngBytes(preview.data));
      setCopyState('copied');
      setError(null);
    } catch (e) {
      setCopyState('idle');
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function download() {
    if (!preview || downloading) return;
    setDownloading(true);
    try {
      const path = await invoke<string>('download_usage_card', {
        pngBase64: preview.url.slice(preview.url.indexOf(',') + 1),
      });
      showToast(`Usage card downloaded to ${path}`, 'success', 8000);
    } catch (e) {
      showToast(`Could not download usage card. ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="share-usage">
      <button
        type="button"
        className="stats-icon-btn"
        data-share-toggle
        onClick={togglePreview}
        title="Share usage card"
        aria-label="Share usage card"
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden="true">
          <path
            d={ICON_SHARE}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div className="share-usage-pop" ref={popoverRef} role="dialog" aria-label="Usage card">
          <h4 className="share-usage-title">Share usage</h4>
          {preview && (
            <img
              className="share-usage-preview"
              src={preview.url}
              alt="Usage summary card"
              width={CARD_WIDTH}
            />
          )}

          {preview && (
            <div className="share-usage-foot">
              <button type="button" className="stats-action-btn" onClick={() => void copy()}>
                {copyState === 'copied' ? 'Copied' : 'Copy PNG'}
              </button>
              <button type="button" className="share-usage-download" onClick={() => void download()} disabled={downloading}>
                {downloading ? 'Saving…' : 'Download PNG'}
              </button>
            </div>
          )}
          {error && <p className="stats-error-note share-usage-error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
