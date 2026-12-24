/** Geometry of the machine map. Pure, so it can be tested without a screen. */

export const CARD = { width: 176, height: 60 };
const GAP = 32;

export interface Point {
  x: number;
  y: number;
}

export interface MapLayout {
  /** Card centres, in the order given; the first is this computer. */
  points: Point[];
  width: number;
  height: number;
}

/**
 * Cards evenly around an ellipse, this computer at the top. On an ellipse no
 * three centres are in line, so a line between two cards cannot run through the
 * middle of a third. The map grows taller to keep cards apart, and wider than
 * asked only when two cards on the same row would not fit.
 */
export function layoutMap(count: number, width: number): MapLayout {
  if (count < 1) return { points: [], width, height: 0 };
  // The closest two on one row: at the bottom for an odd count, else either end.
  const step = count < 3 ? 1 : Math.sin((count % 2 ? Math.PI : 2 * Math.PI) / count);
  const w = Math.max(width, Math.ceil((CARD.width + GAP + 1) / step) + CARD.width + GAP);
  const rx = (w - CARD.width) / 2 - GAP / 2;
  const place = (ry: number): Point[] =>
    Array.from({ length: count }, (_, i) => {
      const angle = (2 * Math.PI * i) / count - Math.PI / 2;
      return { x: w / 2 + rx * Math.cos(angle), y: ry * Math.sin(angle) };
    });
  let ry = count === 1 ? 0 : CARD.height;
  while (ry < 5000 && overlaps(place(ry))) ry += 12;
  const top = ry + CARD.height / 2 + GAP / 2;
  const points = place(ry).map((p) => ({ x: p.x, y: p.y + top }));
  const height = Math.max(...points.map((p) => p.y)) + CARD.height / 2 + GAP / 2;
  return { points, width: w, height };
}

function overlaps(points: Point[]): boolean {
  return points.some((a, i) =>
    points.slice(i + 1).some((b) => Math.abs(a.x - b.x) < CARD.width + GAP && Math.abs(a.y - b.y) < CARD.height + GAP * 2),
  );
}

/** Where the line from the centre of `card` towards `to` leaves the card. */
export function cardEdge(card: Point, to: Point, margin = 4): Point {
  const dx = to.x - card.x;
  const dy = to.y - card.y;
  if (!dx && !dy) return card;
  const scale = Math.min(
    dx ? (CARD.width / 2 + margin) / Math.abs(dx) : Infinity,
    dy ? (CARD.height / 2 + margin) / Math.abs(dy) : Infinity,
  );
  return { x: card.x + dx * scale, y: card.y + dy * scale };
}

/**
 * A curve from one card to another. It always bends to its own left, so links
 * both ways between two cards, and the straight route line, stay apart.
 */
export function linkPath(from: Point, to: Point): string {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const bend = Math.min(36, length / 4);
  const middle = {
    x: (from.x + to.x) / 2 + ((to.y - from.y) / length) * bend,
    y: (from.y + to.y) / 2 - ((to.x - from.x) / length) * bend,
  };
  const start = cardEdge(from, middle);
  const end = cardEdge(to, middle, 7);
  const n = (v: number) => Math.round(v * 10) / 10;
  return `M ${n(start.x)} ${n(start.y)} Q ${n(middle.x)} ${n(middle.y)} ${n(end.x)} ${n(end.y)}`;
}

/** The card under a point, if any. */
export function cardAt(points: Point[], at: Point): number {
  return points.findIndex((p) => Math.abs(p.x - at.x) <= CARD.width / 2 && Math.abs(p.y - at.y) <= CARD.height / 2);
}
