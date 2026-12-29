// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXCALIDRAW_BUNDLE_ORIGIN } from './excalidrawBundleProtocol';

const openUrlInPreviewPanel = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel }));

import ExcalidrawRemoteCanvas from './ExcalidrawRemoteCanvas';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function getTokenFromFrame(container: HTMLElement): { iframe: HTMLIFrameElement; token: string } {
  const iframe = container.querySelector('iframe') as HTMLIFrameElement;
  expect(iframe).toBeTruthy();
  const url = new URL(iframe.src);
  const token = url.searchParams.get('token') ?? '';
  expect(token.length).toBeGreaterThan(0);
  return { iframe, token };
}

describe('ExcalidrawRemoteCanvas', () => {
  it('completes the boot -> init -> ready handshake and forwards scene changes, theme updates, and links', () => {
    const onChange = vi.fn();
    const onFallback = vi.fn();

    const { container, rerender } = render(
      <ExcalidrawRemoteCanvas
        bundleUrl={`${EXCALIDRAW_BUNDLE_ORIGIN}/index.html?v=0.19.0`}
        version="0.19.0"
        initialScene={{ elements: [{ id: 'rect-1', type: 'rectangle', x: 10, y: 20 }], files: {}, canvasBackground: '#101010' }}
        theme="dark"
        onChange={onChange}
        onFallback={onFallback}
      />,
    );

    const { iframe, token } = getTokenFromFrame(container);
    const postMessage = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', { value: { postMessage }, configurable: true });

    // Bundle boots -> host sends init.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: EXCALIDRAW_BUNDLE_ORIGIN,
        source: iframe.contentWindow,
        data: { source: 'spacron-excalidraw', token, type: 'boot', version: '0.19.0' },
      }),
    );

    expect(postMessage).toHaveBeenCalledWith(
      {
        source: 'spacron-excalidraw-host',
        token,
        type: 'init',
        initialScene: { elements: [{ id: 'rect-1', type: 'rectangle', x: 10, y: 20 }], files: {}, canvasBackground: '#101010' },
        theme: 'dark',
      },
      EXCALIDRAW_BUNDLE_ORIGIN,
    );

    // Bundle signals ready -> theme changes flow through.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: EXCALIDRAW_BUNDLE_ORIGIN,
        source: iframe.contentWindow,
        data: { source: 'spacron-excalidraw', token, type: 'ready', version: '0.19.0' },
      }),
    );

    rerender(
      <ExcalidrawRemoteCanvas
        bundleUrl={`${EXCALIDRAW_BUNDLE_ORIGIN}/index.html?v=0.19.0`}
        version="0.19.0"
        initialScene={{ elements: [{ id: 'rect-1', type: 'rectangle', x: 10, y: 20 }], files: {}, canvasBackground: '#101010' }}
        theme="light"
        onChange={onChange}
        onFallback={onFallback}
      />,
    );

    expect(postMessage).toHaveBeenLastCalledWith(
      {
        source: 'spacron-excalidraw-host',
        token,
        type: 'setTheme',
        theme: 'light',
      },
      EXCALIDRAW_BUNDLE_ORIGIN,
    );

    // Change events reach host onChange; wrong-origin messages are ignored.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        source: iframe.contentWindow,
        data: { source: 'spacron-excalidraw', token, type: 'change', elements: [], files: {} },
      }),
    );
    expect(onChange).not.toHaveBeenCalled();

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: EXCALIDRAW_BUNDLE_ORIGIN,
        source: iframe.contentWindow,
        data: {
          source: 'spacron-excalidraw',
          token,
          type: 'change',
          elements: [{ id: 'a' }],
          files: {},
          canvasBackground: '#fafafa',
        },
      }),
    );
    expect(onChange).toHaveBeenCalledWith({
      elements: [{ id: 'a' }],
      files: {},
      canvasBackground: '#fafafa',
    });

    // External links open in Preview; non-http(s) links are ignored.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: EXCALIDRAW_BUNDLE_ORIGIN,
        source: iframe.contentWindow,
        data: { source: 'spacron-excalidraw', token, type: 'openLink', url: 'javascript:alert(1)' },
      }),
    );
    expect(openUrlInPreviewPanel).not.toHaveBeenCalled();

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: EXCALIDRAW_BUNDLE_ORIGIN,
        source: iframe.contentWindow,
        data: { source: 'spacron-excalidraw', token, type: 'openLink', url: 'https://excalidraw.com' },
      }),
    );
    expect(openUrlInPreviewPanel).toHaveBeenCalledWith('https://excalidraw.com');
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('triggers onFallback when the bundle reports an error or times out before ready', () => {
    vi.useFakeTimers();
    const onFallback = vi.fn();

    render(
      <ExcalidrawRemoteCanvas
        bundleUrl={`${EXCALIDRAW_BUNDLE_ORIGIN}/index.html?v=0.19.0`}
        version="0.19.0"
        initialScene={{ elements: [], files: {} }}
        theme="dark"
        onChange={vi.fn()}
        onFallback={onFallback}
      />,
    );

    vi.advanceTimersByTime(6_500);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback.mock.calls[0][0]).toMatch(/timed out/i);
  });
});
