export function scrollPreviewTabs(node: HTMLElement) {
  function onWheel(event: WheelEvent) {
    if (!event.cancelable || event.ctrlKey || event.shiftKey || node.scrollWidth <= node.clientWidth) return;
    const mode = event.deltaMode;
    if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;

    // Horizontal gestures keep native momentum. A vertical mouse wheel moves
    // across tabs, with the browser enforcing the scroll boundaries.
    const scale = mode === WheelEvent.DOM_DELTA_LINE ? 8
      : mode === WheelEvent.DOM_DELTA_PAGE ? node.clientWidth
        : 0.5;
    event.preventDefault();
    node.scrollLeft += event.deltaY * scale;
  }

  node.addEventListener('wheel', onWheel, { passive: false });
  return { destroy: () => node.removeEventListener('wheel', onWheel) };
}
