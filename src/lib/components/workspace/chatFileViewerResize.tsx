import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

export const MIN_CHAT_FILE_VIEWER_WIDTH = 280;
export const MIN_CHAT_COLUMN_WIDTH = 280;
export const MAX_CHAT_FILE_VIEWER_FALLBACK_WIDTH = 1400;

export const STANDALONE_CHAT_FILE_VIEWER_WIDTH_KEY = 'spacron:standalone-chat-file-viewer-width';
export const BOT_CHAT_FILE_VIEWER_WIDTH_KEY = 'spacron:bot-chat-file-viewer-width';

export function clampChatFileViewerWidth(width: number, containerWidth?: number): number {
  const maxWidth =
    typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.max(MIN_CHAT_FILE_VIEWER_WIDTH, Math.floor(containerWidth - MIN_CHAT_COLUMN_WIDTH))
      : MAX_CHAT_FILE_VIEWER_FALLBACK_WIDTH;
  if (!Number.isFinite(width)) return MIN_CHAT_FILE_VIEWER_WIDTH;
  return Math.max(MIN_CHAT_FILE_VIEWER_WIDTH, Math.min(maxWidth, Math.round(width)));
}

function loadSavedWidth(storageKey: string): number | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return clampChatFileViewerWidth(parsed);
  } catch {
    return null;
  }
}

function saveWidth(storageKey: string, width: number | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (width === null) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, String(Math.round(width)));
    }
  } catch {
    // Ignore storage quota / privacy-mode errors.
  }
}

export interface ChatFileViewerResizeControls {
  width: number | null;
  resizing: boolean;
  styleVars: CSSProperties;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeReset: () => void;
  onResizeStep: (delta: number, containerWidth?: number, currentWidth?: number) => void;
}

export function useChatFileViewerResize(storageKey: string): ChatFileViewerResizeControls {
  const [width, setWidth] = useState<number | null>(() => loadSavedWidth(storageKey));
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startWidth: number;
    containerWidth?: number;
    lastWidth: number;
  } | null>(null);

  useEffect(() => {
    setWidth(loadSavedWidth(storageKey));
  }, [storageKey]);

  useEffect(() => {
    if (!resizing) return;
    const previousCursor = document.body.style.cursor;
    document.body.style.cursor = 'col-resize';

    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = drag.startX - event.clientX;
      const next = clampChatFileViewerWidth(drag.startWidth + delta, drag.containerWidth);
      drag.lastWidth = next;
      setWidth(next);
    };

    const onEnd = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag) {
        saveWidth(storageKey, drag.lastWidth);
      }
      setResizing(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      document.body.style.cursor = previousCursor;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }, [resizing, storageKey]);

  const onResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (typeof event.button === 'number' && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events or detached nodes may not support pointer capture.
      }
      const viewer = event.currentTarget.parentElement;
      const dock = viewer?.closest('.side-files-dock');
      const container = dock?.closest('.standalone-chat-layer, .bots-layer') ?? viewer?.parentElement;
      const measuredViewer = viewer?.getBoundingClientRect().width ?? 0;
      const measuredContainer = container?.getBoundingClientRect().width ?? 0;
      const startWidth = measuredViewer > 0 ? measuredViewer : (width ?? 480);
      const containerWidth = measuredContainer > 0 ? measuredContainer : undefined;
      dragRef.current = {
        startX: event.clientX,
        startWidth,
        containerWidth,
        lastWidth: clampChatFileViewerWidth(startWidth, containerWidth),
      };
      setResizing(true);
    },
    [width],
  );

  const onResizeReset = useCallback(() => {
    setWidth(null);
    saveWidth(storageKey, null);
  }, [storageKey]);

  const onResizeStep = useCallback(
    (delta: number, containerWidth?: number, currentWidth?: number) => {
      setWidth((prev) => {
        const base =
          typeof currentWidth === 'number' && Number.isFinite(currentWidth) && currentWidth > 0
            ? currentWidth
            : (prev ?? 480);
        const next = clampChatFileViewerWidth(base + delta, containerWidth);
        saveWidth(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const styleVars: CSSProperties =
    width === null
      ? {}
      : ({
          '--chat-file-viewer-width': `clamp(${MIN_CHAT_FILE_VIEWER_WIDTH}px, ${width}px, max(${MIN_CHAT_FILE_VIEWER_WIDTH}px, calc(100% - ${MIN_CHAT_COLUMN_WIDTH}px)))`,
          '--chat-file-viewer-px': `${width}px`,
        } as CSSProperties);

  return { width, resizing, styleVars, onResizeStart, onResizeReset, onResizeStep };
}

export function ChatFileViewerResizeHandle({
  onResizeStart,
  onResizeReset,
  onResizeStep,
}: {
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeReset?: () => void;
  onResizeStep?: (delta: number, containerWidth?: number, currentWidth?: number) => void;
}) {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (!onResizeStep) return;
      event.preventDefault();
      const step = event.shiftKey ? 64 : 24;
      const viewer = event.currentTarget.parentElement;
      const dock = viewer?.closest('.side-files-dock');
      const container = dock?.closest('.standalone-chat-layer, .bots-layer') ?? viewer?.parentElement;
      const viewerWidth = viewer?.getBoundingClientRect().width;
      const containerWidth = container?.getBoundingClientRect().width;
      onResizeStep(
        event.key === 'ArrowLeft' ? step : -step,
        containerWidth && containerWidth > 0 ? containerWidth : undefined,
        viewerWidth && viewerWidth > 0 ? viewerWidth : undefined,
      );
    } else if (event.key === 'Home' && onResizeReset) {
      event.preventDefault();
      onResizeReset();
    }
  };

  return (
    <div
      className="chat-file-viewer-resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize file viewer"
      title="Drag to resize · Double-click to reset"
      tabIndex={0}
      onPointerDown={onResizeStart}
      onDoubleClick={onResizeReset}
      onKeyDown={handleKeyDown}
    />
  );
}
