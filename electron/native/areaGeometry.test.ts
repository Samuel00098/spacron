import { describe, expect, it } from 'vitest';
import { cropRect } from './areaGeometry';

const view = { width: 1000, height: 500 };
const image = { width: 1500, height: 750 };

describe('cropRect', () => {
  it('scales the box to the picture', () => {
    expect(cropRect({ x: 100, y: 50, width: 200, height: 100 }, view, image)).toEqual({ x: 150, y: 75, width: 300, height: 150 });
  });
  it('keeps the box inside the picture', () => {
    expect(cropRect({ x: 900, y: -20, width: 300, height: 700 }, view, image)).toEqual({ x: 1350, y: 0, width: 150, height: 750 });
  });
  it('treats a click or no box as the whole screen', () => {
    expect(cropRect(null, view, image)).toBeNull();
    expect(cropRect({ x: 10, y: 10, width: 2, height: 80 }, view, image)).toBeNull();
  });
});
