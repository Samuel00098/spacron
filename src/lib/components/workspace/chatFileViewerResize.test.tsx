// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChatFileViewerResizeHandle,
  MIN_CHAT_COLUMN_WIDTH,
  MIN_CHAT_FILE_VIEWER_WIDTH,
  clampChatFileViewerWidth,
  useChatFileViewerResize,
} from './chatFileViewerResize';

const TEST_KEY = 'spacron:test-chat-file-viewer-width';

function Harness({ containerWidth = 1000, viewerWidth = 460 }: { containerWidth?: number; viewerWidth?: number }) {
  const resize = useChatFileViewerResize(TEST_KEY);
  return (
    <div
      data-testid="container"
      className={resize.resizing ? 'is-resizing-chat-file' : ''}
      style={resize.styleVars}
      ref={(node) => {
        if (!node) return;
        node.getBoundingClientRect = () => ({
          width: containerWidth,
          height: 700,
          top: 0,
          left: 0,
          bottom: 700,
          right: containerWidth,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
      }}
    >
      <aside
        data-testid="viewer"
        ref={(node) => {
          if (!node) return;
          node.getBoundingClientRect = () => ({
            width: resize.width ?? viewerWidth,
            height: 700,
            top: 0,
            left: containerWidth - (resize.width ?? viewerWidth),
            bottom: 700,
            right: containerWidth,
            x: containerWidth - (resize.width ?? viewerWidth),
            y: 0,
            toJSON: () => ({}),
          });
        }}
      >
        <ChatFileViewerResizeHandle
          onResizeStart={resize.onResizeStart}
          onResizeReset={resize.onResizeReset}
          onResizeStep={resize.onResizeStep}
        />
      </aside>
    </div>
  );
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('chatFileViewerResize', () => {
  it('clamps widths between the viewer minimum and container minus chat minimum', () => {
    expect(clampChatFileViewerWidth(100, 1000)).toBe(MIN_CHAT_FILE_VIEWER_WIDTH);
    expect(clampChatFileViewerWidth(900, 1000)).toBe(1000 - MIN_CHAT_COLUMN_WIDTH);
    expect(clampChatFileViewerWidth(540, 1000)).toBe(540);
  });

  it('resizes via pointer drag, persists on release, and resets on double-click', () => {
    render(<Harness containerWidth={1000} viewerWidth={460} />);
    const container = screen.getByTestId('container');
    const handle = screen.getByRole('separator', { name: /resize file viewer/i });

    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toBe('');

    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 540 }));
    expect(container.className).toContain('is-resizing-chat-file');

    fireEvent(window, new MouseEvent('pointermove', { clientX: 440 }));
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toContain('560px');

    fireEvent(window, new MouseEvent('pointerup'));
    expect(container.className).not.toContain('is-resizing-chat-file');
    expect(localStorage.getItem(TEST_KEY)).toBe('560');

    fireEvent.doubleClick(handle);
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toBe('');
    expect(localStorage.getItem(TEST_KEY)).toBeNull();
  });

  it('supports keyboard ArrowLeft/ArrowRight and Home reset', () => {
    render(<Harness containerWidth={1000} viewerWidth={460} />);
    const container = screen.getByTestId('container');
    const handle = screen.getByRole('separator', { name: /resize file viewer/i });

    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toContain('484px');
    expect(localStorage.getItem(TEST_KEY)).toBe('484');

    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toContain('420px');
    expect(localStorage.getItem(TEST_KEY)).toBe('420');

    fireEvent.keyDown(handle, { key: 'Home' });
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toBe('');
    expect(localStorage.getItem(TEST_KEY)).toBeNull();
  });

  it('restores a previously saved width on mount', () => {
    localStorage.setItem(TEST_KEY, '610');
    render(<Harness containerWidth={1200} viewerWidth={460} />);
    const container = screen.getByTestId('container');
    expect(container.style.getPropertyValue('--chat-file-viewer-width')).toContain('610px');
  });
});
