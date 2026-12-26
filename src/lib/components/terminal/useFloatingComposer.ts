import { useLayoutEffect, useRef } from 'react';
import type { ThreadScope } from '$lib/react/useThreadScope';

/** Extend only the viewport, keeping the jump button and rail above the dock. */
export function useFloatingComposer(thread?: ThreadScope) {
  const dock = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = dock.current;
    const composer = el?.querySelector<HTMLElement>('.terminal-chat-composer');
    const viewport = el?.parentElement?.querySelector<HTMLElement>(':scope > .terminal-chat-transcript > .terminal-chat-scroll');
    if (!el || !composer || !viewport) return;
    const measure = () => {
      // Queues and approval cards above the composer need a clear background.
      const inset = composer.offsetTop;
      const overlap = inset <= 8 ? inset + composer.offsetHeight : 0;
      viewport.style.setProperty('--tc-overlap', overlap + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(composer);
    return () => {
      observer.disconnect();
      viewport.style.removeProperty('--tc-overlap');
    };
  }, [thread]);
  return dock;
}
