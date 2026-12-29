import { useEffect, useMemo, useRef, useState } from 'react';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import type { SceneChangeHandler } from './ExcalidrawCanvas';
import {
  EXCALIDRAW_BUNDLE_ORIGIN,
  isBundleToHostMessage,
  type ExcalidrawScenePayload,
  type HostToBundleMessage,
} from './excalidrawBundleProtocol';

const BOOT_TIMEOUT_MS = 6_000;

function createSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export type ExcalidrawRemoteCanvasProps = {
  bundleUrl: string;
  version: string;
  initialScene: ExcalidrawScenePayload;
  theme: 'light' | 'dark';
  onChange: SceneChangeHandler;
  onFallback: (reason: string) => void;
};

/**
 * Mounts a verified, self-updating Excalidraw bundle served over the isolated
 * `spacron-excalidraw://` origin and bridges scene/theme/link events over
 * `postMessage`. If the bundle fails to boot or throws, `onFallback` fires
 * once so the room drops seamlessly back to the built-in Excalidraw chunk.
 */
export default function ExcalidrawRemoteCanvas({
  bundleUrl,
  version,
  initialScene,
  theme,
  onChange,
  onFallback,
}: ExcalidrawRemoteCanvasProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const initialSceneRef = useRef(initialScene);
  const themeRef = useRef(theme);
  const onChangeRef = useRef(onChange);
  const onFallbackRef = useRef(onFallback);
  const readyRef = useRef(false);
  const failedRef = useRef(false);
  const [ready, setReady] = useState(false);

  themeRef.current = theme;
  onChangeRef.current = onChange;
  onFallbackRef.current = onFallback;

  const token = useMemo(() => createSessionToken(), []);
  const iframeSrc = useMemo(() => {
    const sep = bundleUrl.includes('?') ? '&' : '?';
    return `${bundleUrl}${sep}token=${encodeURIComponent(token)}`;
  }, [bundleUrl, token]);

  useEffect(() => {
    const failOnce = (reason: string) => {
      if (failedRef.current) return;
      failedRef.current = true;
      onFallbackRef.current(reason);
    };

    const postToIframe = (message: HostToBundleMessage) => {
      const target = iframeRef.current?.contentWindow;
      if (!target) return;
      target.postMessage(message, EXCALIDRAW_BUNDLE_ORIGIN);
    };

    const timeoutId = window.setTimeout(() => {
      if (!readyRef.current) {
        failOnce(`Excalidraw ${version} bundle timed out before becoming ready`);
      }
    }, BOOT_TIMEOUT_MS);

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== EXCALIDRAW_BUNDLE_ORIGIN) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (!isBundleToHostMessage(event.data, token)) return;

      switch (event.data.type) {
        case 'boot':
          postToIframe({
            source: 'spacron-excalidraw-host',
            token,
            type: 'init',
            initialScene: initialSceneRef.current,
            theme: themeRef.current,
          });
          break;
        case 'ready':
          window.clearTimeout(timeoutId);
          readyRef.current = true;
          setReady(true);
          break;
        case 'change':
          onChangeRef.current({
            elements: event.data.elements,
            files: event.data.files,
            canvasBackground: event.data.canvasBackground,
          });
          break;
        case 'openLink':
          if (/^https?:\/\//i.test(event.data.url)) {
            void openUrlInPreviewPanel(event.data.url);
          }
          break;
        case 'error':
          window.clearTimeout(timeoutId);
          failOnce(event.data.message || `Excalidraw ${version} bundle errored`);
          break;
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.clearTimeout(timeoutId);
      window.removeEventListener('message', onMessage);
    };
  }, [token, version]);

  useEffect(() => {
    if (!readyRef.current) return;
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: 'spacron-excalidraw-host',
        token,
        type: 'setTheme',
        theme,
      } satisfies HostToBundleMessage,
      EXCALIDRAW_BUNDLE_ORIGIN,
    );
  }, [theme, token]);

  return (
    <div className="excalidraw-room-remote-host">
      {!ready && (
        <div className="excalidraw-room-loading excalidraw-room-loading-overlay" role="status" aria-live="polite">
          <span className="excalidraw-room-spinner" aria-hidden="true" />
          <span>Loading Excalidraw {version}…</span>
        </div>
      )}
      <iframe
        ref={iframeRef}
        className="excalidraw-room-frame"
        src={iframeSrc}
        sandbox="allow-scripts allow-same-origin allow-downloads"
        allow="clipboard-read; clipboard-write"
        title={`Excalidraw ${version}`}
        onError={() => {
          if (failedRef.current) return;
          failedRef.current = true;
          onFallbackRef.current(`Failed to load Excalidraw ${version} frame`);
        }}
      />
    </div>
  );
}
