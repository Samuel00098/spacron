/** Where a sidebar row's details card goes: beside the sidebar, level with the row. */
export function hoverCardPlace(el: HTMLElement): { left: number; top?: number; bottom?: number } {
  const rect = el.getBoundingClientRect();
  const sidebarEl = el.closest('.left-sidebar, .left-utility-panel');
  const anchorRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
  const cardWidth = 320;
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;
  const left = anchorRight + 10 + cardWidth <= viewportW - 12
    ? anchorRight + 10
    : Math.max(12, rect.left - cardWidth - 10);
  // Grows away from the nearer screen edge, however many lines it has.
  return rect.top > viewportH / 2
    ? { left, bottom: Math.max(12, viewportH - rect.bottom) }
    : { left, top: Math.max(12, rect.top) };
}
