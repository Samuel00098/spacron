import { describe, expect, it } from 'vitest';
import { SnowPile, WindowSnow } from './snowPile';

const WIDTH = 600;
const DEPTH = 30;
const settle = (pile: SnowPile, seconds: number) => { for (let t = 0; t < seconds; t += 0.05) pile.step(0.05); };

describe('WindowSnow', () => {
  it('advances once per frame even when several panels draw', () => {
    const snow = new WindowSnow();
    snow.advance(0, WIDTH);
    snow.pile.land(300);
    snow.advance(50, WIDTH);
    const height = snow.pile.heightAt(300);
    expect(height).toBeGreaterThan(0);
    snow.advance(50, WIDTH);
    expect(snow.pile.heightAt(300)).toBe(height);
    snow.advance(100, WIDTH);
    expect(snow.pile.heightAt(300)).toBeGreaterThan(height);
  });

  it('aligns the drift across a moving divider and unequal panel heights', () => {
    const snow = new WindowSnow();
    snow.advance(0, WIDTH);
    snow.pile.land(300);
    snow.advance(50, WIDTH);
    const profile = (left: number, height: number) => {
      const points: number[][] = [];
      const ctx = {
        createLinearGradient: () => ({ addColorStop() {} }),
        beginPath() {}, moveTo() {}, closePath() {}, fill() {},
        lineTo(x: number, y: number) { points.push([x + left, height - y]); },
      } as unknown as CanvasRenderingContext2D;
      snow.pile.draw(ctx, height, '255,255,255', 0.32, left);
      return points;
    };
    const full = profile(0, 800);
    expect(full[50][1]).toBeGreaterThan(0);
    for (const left of [300, 314.5]) {
      const right = profile(left, 550);
      expect(right).toEqual(full);
    }
  });
});

describe('SnowPile', () => {
  it('builds up where a flake lands', () => {
    const pile = new SnowPile();
    pile.resize(WIDTH, DEPTH, 1);
    pile.land(300);
    settle(pile, 5);
    expect(pile.heightAt(300)).toBeGreaterThan(0);
    expect(pile.heightAt(0)).toBe(0);
  });

  it('melts away when full, then piles up again', () => {
    const pile = new SnowPile();
    pile.resize(WIDTH, DEPTH, 1);
    let landings = 0;
    while (!pile.melting && landings < 1000) {
      pile.land((landings * 97) % WIDTH);
      pile.step(1);
      landings += 1;
      expect(pile.heightAt(300)).toBeLessThanOrEqual(DEPTH * 1.5);
    }
    expect(landings).toBeGreaterThan(60);
    expect(landings).toBeLessThan(120);
    settle(pile, 6);
    expect(pile.melting).toBe(false);
    expect(pile.heightAt(300)).toBe(0);
    pile.land(300);
    settle(pile, 5);
    expect(pile.heightAt(300)).toBeGreaterThan(0);
  });

  it('keeps its snow when the panel is resized', () => {
    const pile = new SnowPile();
    pile.resize(WIDTH, DEPTH, 1);
    for (let x = 0; x < WIDTH; x += 20) pile.land(x);
    settle(pile, 5);
    const before = pile.heightAt(300);
    pile.resize(WIDTH * 2, DEPTH, 1);
    expect(pile.heightAt(WIDTH)).toBeCloseTo(before, 0);
  });
});
