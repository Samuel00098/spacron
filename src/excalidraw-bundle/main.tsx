import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import {
  isHostToBundleMessage,
  type BundleToHostMessage,
  type ExcalidrawScenePayload,
} from '../lib/components/sketch/excalidrawBundleProtocol';

declare const __EXCALIDRAW_VERSION__: string;

const DEFAULT_CANVAS_BACKGROUND = '#ffffff';
const BUNDLE_VERSION =
  typeof __EXCALIDRAW_VERSION__ === 'string' ? __EXCALIDRAW_VERSION__ : '0.0.0';

const params = new URLSearchParams(window.location.search);
const TOKEN = params.get('token') ?? '';

function postToHost(message: BundleToHostMessage): void {
  if (!window.parent || window.parent === window) return;
  window.parent.postMessage(message, '*');
}

function reportFatal(error: unknown): void {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown Excalidraw bundle error';
  postToHost({
    source: 'spacron-excalidraw',
    token: TOKEN,
    type: 'error',
    message,
  });
}

window.addEventListener('error', (event) => {
  reportFatal(event.error ?? event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  reportFatal(event.reason);
});

class BundleErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    reportFatal(error);
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

function StandaloneExcalidraw() {
  const [initialScene, setInitialScene] = useState<ExcalidrawScenePayload | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const readySentRef = useRef(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (!isHostToBundleMessage(event.data, TOKEN)) return;
      if (event.data.type === 'init') {
        setTheme(event.data.theme);
        setInitialScene(event.data.initialScene);
      } else if (event.data.type === 'setTheme') {
        setTheme(event.data.theme);
      }
    };
    window.addEventListener('message', onMessage);
    postToHost({
      source: 'spacron-excalidraw',
      token: TOKEN,
      type: 'boot',
      version: BUNDLE_VERSION,
    });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!initialScene || readySentRef.current) return;
    readySentRef.current = true;
    postToHost({
      source: 'spacron-excalidraw',
      token: TOKEN,
      type: 'ready',
      version: BUNDLE_VERSION,
    });
  }, [initialScene]);

  if (!initialScene) return null;

  return (
    <Excalidraw
      initialData={
        {
          elements: initialScene.elements,
          files: initialScene.files,
          appState: {
            viewBackgroundColor: initialScene.canvasBackground ?? DEFAULT_CANVAS_BACKGROUND,
          },
          scrollToContent: true,
        } as unknown as Parameters<typeof Excalidraw>[0]['initialData']
      }
      theme={theme}
      onLinkOpen={(element, event) => {
        const link = element.link ?? '';
        if (!/^https?:\/\//i.test(link) || link.startsWith(window.location.origin)) return;
        event.preventDefault();
        postToHost({
          source: 'spacron-excalidraw',
          token: TOKEN,
          type: 'openLink',
          url: link,
        });
      }}
      onChange={(elements, appState, files) => {
        const background = appState.viewBackgroundColor;
        postToHost({
          source: 'spacron-excalidraw',
          token: TOKEN,
          type: 'change',
          elements: elements.filter((element) => !element.isDeleted) as ExcalidrawScenePayload['elements'],
          files: files as ExcalidrawScenePayload['files'],
          canvasBackground: background && background !== DEFAULT_CANVAS_BACKGROUND ? background : undefined,
        });
      }}
      UIOptions={{
        canvasActions: {
          loadScene: false,
          saveToActiveFile: false,
        },
      }}
      handleKeyboardGlobally={false}
    />
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <BundleErrorBoundary>
      <StandaloneExcalidraw />
    </BundleErrorBoundary>,
  );
}
