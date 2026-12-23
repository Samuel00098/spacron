import { describe, expect, it } from 'vitest';
import { SnowPile } from './snowPile';

const WIDTH = 600;
const DEPTH = 30;
const settle = (pile: SnowPile, seconds: number) => { for (let t = 0; t < seconds; t += 0.05) pile.step(0.05); };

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
    expect(landings).toBeGreaterThan(100);
    expect(landings).toBeLessThan(200);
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
