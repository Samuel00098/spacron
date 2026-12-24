export interface Rect { x: number; y: number; width: number; height: number }

/** Smaller than this is a click, not a box, so the whole screen is meant. */
const MIN_SIDE = 6;

/**
 * Turn a box drawn on the overlay into pixels of the captured picture. The two
 * differ by the display's scale. Returns null when no real box was drawn.
 */
export function cropRect(box: Rect | null, view: { width: number; height: number }, image: { width: number; height: number }): Rect | null {
  if (!box || !view.width || !view.height || box.width < MIN_SIDE || box.height < MIN_SIDE) return null;
  const sx = image.width / view.width;
  const sy = image.height / view.height;
  const left = Math.min(image.width - 1, Math.max(0, Math.round(box.x * sx)));
  const top = Math.min(image.height - 1, Math.max(0, Math.round(box.y * sy)));
  const right = Math.min(image.width, Math.max(left + 1, Math.round((box.x + box.width) * sx)));
  const bottom = Math.min(image.height, Math.max(top + 1, Math.round((box.y + box.height) * sy)));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
