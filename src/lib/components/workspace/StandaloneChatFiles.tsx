import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { FileEntry } from '$lib/types/explorer';
import ChatFileGlyph from './ChatFileGlyph';
import { ChatFileViewerResizeHandle } from './chatFileViewerResize';

export default function StandaloneChatFiles({ root, title = 'Chat files', prepare, hidden, resizing = false, onResizeStart, onResizeReset, onResizeStep, onOpenFile, onClose }: {
  root: string;
  title?: string;
  prepare?: () => Promise<void>;
  hidden: boolean;
  resizing?: boolean;
  onResizeStart?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeReset?: () => void;
  onResizeStep?: (delta: number, containerWidth?: number, currentWidth?: number) => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}) {
  const [folders, setFolders] = useState<FileEntry[]>([]);
  const [listing, setListing] = useState<{ entries: FileEntry[] } | { error: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const folder = folders.at(-1);
  const folderPath = folder?.path ?? root;

  useEffect(() => { if (!hidden) panel.current?.focus(); }, [hidden]);
  useEffect(() => {
    let cancelled = false;
    setListing(null);
    void (async () => {
      try {
        await prepare?.();
        const entries = await invoke<FileEntry[]>('fs_read_dir', { path: folderPath });
        if (!cancelled) setListing({ entries: entries.filter((entry) => entry.name !== '.spacron') });
      } catch (error) {
        if (!cancelled) setListing({ error: String(error) });
      }
    })();
    return () => { cancelled = true; };
  }, [folderPath, prepare, revision]);

  return (
    <aside
      className={`chat-file-viewer${resizing ? ' is-resizing' : ''}`}
      aria-label={title}
      ref={panel}
      tabIndex={-1}
      style={hidden ? { display: 'none' } : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      {onResizeStart && (
        <ChatFileViewerResizeHandle
          onResizeStart={onResizeStart}
          onResizeReset={onResizeReset}
          onResizeStep={onResizeStep}
        />
      )}
      <header className="chat-file-viewer-header">
        <ChatFileGlyph />
        <div className="chat-file-viewer-title">
          <strong>{title}</strong>
          {folder && <span title={folderPath}>{folders.map((entry) => entry.name).join(' / ')}</span>}
        </div>
        <div className="chat-file-viewer-actions">
          <button type="button" onClick={() => setRevision((current) => current + 1)} title="Refresh files" aria-label="Refresh files">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>
          </button>
          <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close chat files">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
      </header>
      <div className="chat-file-viewer-body standalone-chat-file-list">
        {folder && <button type="button" onClick={() => setFolders((current) => current.slice(0, -1))}>← Parent folder</button>}
        {!listing ? <p role="status">Loading files…</p>
          : 'error' in listing ? <p role="alert">Could not list files. {listing.error}</p>
          : !listing.entries.length ? <p>This folder is empty.</p>
          : listing.entries.map((entry) => (
            <button
              type="button"
              key={entry.path}
              title={entry.name}
              onClick={() => entry.is_dir ? setFolders((current) => [...current, entry]) : onOpenFile(entry.path)}
            >
              <span aria-hidden="true">{entry.is_dir ? '▸' : <ChatFileGlyph />}</span>
              <span>{entry.name}</span>
            </button>
          ))}
      </div>
    </aside>
  );
}
