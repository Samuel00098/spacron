import { describe, expect, it } from 'vitest';
import { CARD, cardAt, cardEdge, layoutMap, linkPath } from './link-map';

describe('layoutMap', () => {
  it.each([320, 640, 900])('keeps every card inside and apart at %i wide', (width) => {
    for (let count = 1; count <= 14; count++) {
      const { points, width: w, height } = layoutMap(count, width);
      expect(points).toHaveLength(count);
      points.forEach((p, i) => {
        expect(p.x - CARD.width / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + CARD.width / 2).toBeLessThanOrEqual(w);
        expect(p.y - CARD.height / 2).toBeGreaterThanOrEqual(0);
        expect(p.y + CARD.height / 2).toBeLessThanOrEqual(height);
        for (const other of points.slice(i + 1)) {
          expect(Math.abs(p.x - other.x) >= CARD.width || Math.abs(p.y - other.y) >= CARD.height).toBe(true);
        }
      });
    }
  });

  it('puts this computer at the top', () => {
    const { points } = layoutMap(5, 640);
    expect(Math.min(...points.map((p) => p.y))).toBe(points[0].y);
  });
});

it('starts lines at the edge of a card and finds the card under a point', () => {
  const a = { x: 100, y: 100 };
  expect(cardEdge(a, { x: 500, y: 100 }, 0)).toEqual({ x: 100 + CARD.width / 2, y: 100 });
  expect(cardEdge(a, { x: 100, y: 0 }, 0)).toEqual({ x: 100, y: 100 - CARD.height / 2 });
  expect(cardEdge(a, a)).toEqual(a);
  const points = [a, { x: 400, y: 100 }];
  expect(cardAt(points, { x: 410, y: 90 })).toBe(1);
  expect(cardAt(points, { x: 250, y: 100 })).toBe(-1);
});

it('draws the two directions between a pair on different sides', () => {
  const a = { x: 100, y: 100 };
  const b = { x: 500, y: 100 };
  const bend = (path: string) => Number(path.split('Q ')[1].split(' ')[1]);
  expect(bend(linkPath(a, b))).toBeLessThan(100);
  expect(bend(linkPath(b, a))).toBeGreaterThan(100);
});
